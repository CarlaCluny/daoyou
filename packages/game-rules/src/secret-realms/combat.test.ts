import { describe, expect, it } from 'vitest';
import { automaticCommands } from '../combat/auto.js';
import { DungeonHost } from '../combat/dungeon/host.js';
import { projectCharacterToCombatV6 } from '../combat/projection/project-character.js';
import { towerReferenceBuild } from '../tower/reference-fixtures.js';
import {
  carrySecretRealmVitals,
  compileSecretRealmEncounter,
  createSecretRealmHost,
  matchSecretRealmEncounters,
  simulateSecretRealmBattle,
} from './combat.js';

function readyPlayer(
  sect: Parameters<typeof towerReferenceBuild>[0],
  realm: Parameters<typeof towerReferenceBuild>[1],
) {
  const player = towerReferenceBuild(sect, realm, '中期');
  const projection = projectCharacterToCombatV6({
    ...player,
    side: 0,
    slot: 0,
    resourcePolicy: 'full',
  });
  if (!projection.ok) throw new Error('参考构筑无法投影');
  player.cultivator.condition!.resources.hp.current =
    projection.unit.attrs.maxHp!;
  player.cultivator.condition!.resources.mp.current =
    projection.unit.attrs.maxMp!;
  return player;
}

describe('天灵秘境匹配与连战', () => {
  it.each([
    ['lingxiao', '金丹'],
    ['jiujie', '元婴'],
  ] as const)(
    '%s·%s 匹配结果稳定，且按匹配顺序可连胜三关',
    (sect, realm) => {
      let player = readyPlayer(sect, realm);
      const before = structuredClone(player);
      const matched = matchSecretRealmEncounters(player, `t:${sect}`);
      expect(player).toEqual(before);
      expect(matchSecretRealmEncounters(player, `t:${sect}`)).toEqual(matched);
      expect(matched).toMatchObject({ version: 3, defeatedRounds: [] });
      expect(matched.encounters.map((entry) => entry.name)).toEqual([
        '天灵巡山卫',
        '天灵护阵卫',
        '天灵镇境灵君',
      ]);
      expect(matched.encounters.map((entry) => entry.template)).toEqual([
        'normal',
        'normal',
        'boss',
      ]);
      for (const encounter of matched.encounters) {
        const host = simulateSecretRealmBattle(player, encounter);
        expect(host.trace().outcome).toBe('victory');
        player = carrySecretRealmVitals(player, host);
        const final = host.state.units.find((u) => u.id === host.playerId)!;
        expect(player.cultivator.condition!.resources.hp.current).toBe(
          Math.floor(final.attrs.hp),
        );
      }
    },
    60_000,
  );

  it('倍率只改变敌方基础数值，不改变名称与人数', () => {
    const base = {
      realm: '金丹' as const,
      stage: '中期' as const,
      template: 'boss' as const,
      seed: 7,
      name: '天灵镇境灵君',
    };
    const normal = compileSecretRealmEncounter({ ...base, attributeScale: 1 });
    const strong = compileSecretRealmEncounter({ ...base, attributeScale: 2 });
    expect(strong.units).toHaveLength(1);
    expect(strong.units[0].name).toBe('天灵镇境灵君');
    expect(strong.units[0].attrs!.maxHp).toBe(normal.units[0].attrs!.maxHp! * 2);
    expect(strong.units[0].attrs!.speed).toBe(normal.units[0].attrs!.speed);
  });

  it('每回合存档恢复不改变结果', () => {
    const player = readyPlayer('youdu', '化神');
    const encounter = {
      realm: '化神' as const,
      stage: '中期' as const,
      template: 'normal' as const,
      attributeScale: 0.5,
      seed: 11,
      name: '天灵巡山卫',
    };
    const direct = simulateSecretRealmBattle(player, encounter);
    let host = createSecretRealmHost(player, encounter);
    for (let round = 0; round < 60 && !host.finished; round++) {
      const { input } = host.runtimeSnapshot();
      const current = host;
      const commands = automaticCommands(
        current.state,
        current.playerId,
        input.skills ?? [],
        (id) => current.currentCommands(id),
        {
          statusDefs: input.statusDefs,
          strategies: { [current.playerId]: current.playerAutoStrategy },
        },
      );
      if (commands.length) current.submitGroup(commands);
      current.resolveRound();
      const saved = current.runtimeSnapshot();
      host = new DungeonHost(saved, saved);
    }
    expect(host.trace()).toEqual(direct.trace());
  });
});
