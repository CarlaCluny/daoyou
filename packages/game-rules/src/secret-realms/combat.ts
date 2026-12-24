import type { CombatV6TrainingPlayerInput } from '@daoyou/game-domain/combat';
import type {
  SecretRealmCombatProgress,
  SecretRealmEncounter,
} from '@daoyou/game-domain/dungeon';
import { beastDeathIds, settleBeastVitals } from '../beasts/progression.js';
import { automaticCommands } from '../combat/auto.js';
import {
  compileDungeonEncounter,
  DUNGEON_VERSIONS,
  dungeonBattleParty,
  DungeonHost,
} from '../combat/dungeon/host.js';

export const SECRET_REALM_ROUNDS = 3;
const GUARD_NAMES = ['天灵巡山卫', '天灵护阵卫', '天灵镇境灵君'] as const;
const ATTRIBUTE_SCALES = [
  0.03, 0.08, 0.16, 0.3, 0.5, 0.7, 1, 1.4, 2, 4, 8,
] as const;

function encounterSeed(value: string): number {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index++) {
    hash = Math.imul(hash ^ value.charCodeAt(index), 16777619);
  }
  return hash >>> 0;
}

/** 入场匹配与真实战斗共用同一份敌方编译结果。 */
export function compileSecretRealmEncounter(encounter: SecretRealmEncounter) {
  const enemies = compileDungeonEncounter(
    {
      realm: encounter.realm,
      stage: encounter.stage,
      template: encounter.template,
      tier: 'normal',
      enemyName: encounter.name,
    },
    encounter.seed,
  );
  return {
    ...enemies,
    units: enemies.units.map((unit) => {
      const attrs = { ...unit.attrs };
      for (const key of [
        'hp',
        'maxHp',
        'physicalAtk',
        'magicAtk',
        'physicalDef',
        'magicDef',
      ] as const) {
        const value = attrs[key];
        if (value === undefined) continue;
        attrs[key] = Math.max(1, Math.round(value * encounter.attributeScale));
      }
      return { ...unit, attrs };
    }),
  };
}

export function createSecretRealmHost(
  player: CombatV6TrainingPlayerInput,
  encounter: SecretRealmEncounter,
) {
  const party = dungeonBattleParty(player);
  const enemies = compileSecretRealmEncounter(encounter);
  return new DungeonHost({
    version: 'dungeon-v6-v2',
    playerId: party.playerId,
    input: {
      autoStrategy: party.autoStrategy,
      enemyPlans: enemies.plans,
      enemySources: enemies.sources,
      unitAppearances: { ...party.unitAppearances, ...enemies.appearances },
      seed: encounter.seed,
      versions: DUNGEON_VERSIONS,
      units: [...party.units, ...enemies.units],
      skills: [...party.skills, ...enemies.skills],
      statusDefs: [...party.statusDefs, ...enemies.statusDefs],
    },
  });
}

/** 以角色自身的自动策略推演整场战斗，回合数有上限。 */
export function simulateSecretRealmBattle(
  player: CombatV6TrainingPlayerInput,
  encounter: SecretRealmEncounter,
  maxRounds = 60,
) {
  const host = createSecretRealmHost(player, encounter);
  const { skills = [], statusDefs } = host.runtimeSnapshot().input;
  for (let step = 0; step < maxRounds && !host.finished; step++) {
    const commands = automaticCommands(
      host.state,
      host.playerId,
      skills,
      (id) => host.currentCommands(id),
      {
        statusDefs,
        strategies: { [host.playerId]: host.playerAutoStrategy },
      },
    );
    if (commands.length) host.submitGroup(commands);
    host.resolveRound();
  }
  return host;
}

/** 与服务端战后结算一致：人物与出战灵兽的气血法力带入下一关。 */
export function carrySecretRealmVitals(
  player: CombatV6TrainingPlayerInput,
  host: DungeonHost,
): CombatV6TrainingPlayerInput {
  const next = structuredClone(player);
  const state = host.state;
  const unit = state.units.find((entry) => entry.id === host.playerId)!;
  next.cultivator.condition!.resources.hp.current = Math.max(
    0,
    Math.floor(unit.attrs.hp),
  );
  next.cultivator.condition!.resources.mp.current = Math.max(
    0,
    Math.floor(unit.attrs.mp),
  );
  if (next.beasts) {
    const deaths = new Set(beastDeathIds(host.runtimeSnapshot().events));
    next.beasts = {
      ...next.beasts,
      beasts: next.beasts.beasts.map((beast) => {
        const fielded = state.units.find(
          (entry) => entry.id === `beast:${beast.id}`,
        );
        const died = deaths.has(beast.id);
        if (
          !fielded ||
          (!died && !fielded.marks.includes('battle:deployed'))
        )
          return beast;
        return settleBeastVitals(beast, {
          died,
          hp: fielded.attrs.hp,
          mp: fielded.attrs.mp,
        });
      }),
    };
  }
  return next;
}

/** Bounded seeded previews carry real character and beast losses across all three guards. */
export function matchSecretRealmEncounters(
  player: CombatV6TrainingPlayerInput,
  seed: string,
): SecretRealmCombatProgress {
  if (!player.cultivator.condition) throw new Error('角色战斗状态尚未初始化');
  let preview = structuredClone(player);
  const encounters: SecretRealmEncounter[] = [];
  for (let round = 0; round < SECRET_REALM_ROUNDS; round++) {
    const boss = round === SECRET_REALM_ROUNDS - 1;
    let best:
      | {
          encounter: SecretRealmEncounter;
          score: number;
          next: CombatV6TrainingPlayerInput;
        }
      | undefined;
    for (const attributeScale of ATTRIBUTE_SCALES) {
      const encounter: SecretRealmEncounter = {
        realm: player.cultivator.realm,
        stage: player.cultivator.realm_stage,
        template: boss ? 'boss' : 'normal',
        attributeScale,
        seed: encounterSeed(`${seed}:${round}`),
        name: GUARD_NAMES[round],
      };
      let worst: { hp: number; next: CombatV6TrainingPlayerInput } | undefined;
      let score = 0;
      let won = true;
      for (let sample = 0; sample < 2; sample++) {
        const sampled = {
          ...encounter,
          seed: (encounter.seed + sample) >>> 0,
        };
        const host = simulateSecretRealmBattle(preview, sampled);
        if (!host.finished || host.trace().outcome !== 'victory') {
          won = false;
          break;
        }
        const final = host.state.units.find(
          (unit) => unit.id === host.playerId,
        )!;
        const maxHp = final.attrs.maxHp;
        const entryHp = preview.cultivator.condition!.resources.hp.current;
        if (!worst || final.attrs.hp < worst.hp)
          worst = {
            hp: final.attrs.hp,
            next: carrySecretRealmVitals(preview, host),
          };
        score +=
          Math.abs(
            entryHp - final.attrs.hp - maxHp * (boss ? 0.3 : 0.12),
          ) +
          maxHp * 0.02 * Math.abs(host.state.round - (boss ? 7 : 4));
      }
      if (won && worst && (!best || score < best.score))
        best = { encounter, score, next: worst.next };
    }
    if (!best)
      throw new Error(
        '当前状态不足以稳妥挑战天灵秘境，请先恢复气血法力并检查宗门构筑、功法与道装。',
      );
    encounters.push(best.encounter);
    preview = best.next;
  }
  return { version: 3, encounters, defeatedRounds: [] };
}
