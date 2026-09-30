import type { CultivatorCombatInput } from '@shared/engine/battle-v5/adapters/CultivatorCombatAdapter';
import { getCultivatorDisplayAttributes } from '@shared/engine/battle-v5/adapters/CultivatorDisplayAdapter';
import { SeededBattleRandomSource } from '@shared/engine/battle-v5/core/BattleRandom';
import {
  AttributeType,
  ModifierType,
} from '@shared/engine/battle-v5/core/types';
import type { BattleUnitInitFragment } from '@shared/engine/battle-v5/setup/types';
import {
  EnemyGenerator,
  type EnemyGenerationInput,
} from '@shared/engine/enemyGenerator';
import { executePersistentWorldBattle } from './BattleStateCoordinator';

export interface SecretRealmEncounter {
  input: EnemyGenerationInput;
  attributeScale: number;
}
export interface SecretRealmCombatProgress {
  version: 1;
  encounters: SecretRealmEncounter[];
  defeatedRounds: number[];
}
const generator = new EnemyGenerator();
export function createSecretRealmEnemy(encounter: SecretRealmEncounter) {
  const enemy = generator.buildDraft(encounter.input).cultivator;
  return enemy;
}

export function secretRealmBattleFragment(
  encounter: SecretRealmEncounter,
): BattleUnitInitFragment {
  return {
    modifiers: [
      AttributeType.MAX_HP,
      AttributeType.ATK,
      AttributeType.MAGIC_ATK,
      AttributeType.DEF,
      AttributeType.MAGIC_DEF,
    ].map((attrType) => ({
      attrType,
      type: ModifierType.MULTIPLY,
      value: encounter.attributeScale,
    })),
  };
}

/** 使用真实装备/神通及连续战损预演；只持久化生成参数，不存战斗投影。 */
export function matchSecretRealmEncounters(
  player: CultivatorCombatInput,
  seed: string,
  now = new Date(),
): SecretRealmCombatProgress {
  let preview = player;
  const encounters: SecretRealmEncounter[] = [];
  const names = ['天灵巡山卫', '天灵护阵卫', '天灵镇境灵君'];
  for (let round = 0; round < 3; round++) {
    const maxHp = getCultivatorDisplayAttributes(preview).maxHp;
    const startHp = preview.condition?.resources?.hp.current ?? maxHp;
    const targetLoss = maxHp * (round === 2 ? 0.3 : 0.12);
    let best:
      | {
          encounter: SecretRealmEncounter;
          score: number;
          next: CultivatorCombatInput;
        }
      | undefined;
    for (const [difficulty, attributeScale] of [
      [5, 0.03],
      [5, 0.08],
      [5, 0.16],
      [5, 0.3],
      [10, 0.5],
      [20, 0.6],
      [25, 0.7],
      [30, 0.8],
      [50, 1],
      [75, 1.2],
      [95, 2],
      [95, 4],
      [95, 8],
    ]) {
      const encounter: SecretRealmEncounter = {
        input: {
          realm: player.realm,
          realmStage: player.realm_stage,
          race: '灵族',
          difficulty,
          variantSeed: `${seed}:${round}`,
          name: names[round],
          isBoss: round === 2,
        },
        attributeScale,
      };
      const enemy = createSecretRealmEnemy(encounter);
      const samples = [1, 2, 3].map((n) =>
        executePersistentWorldBattle({
          strategyId: 'persistent_world',
          player: preview,
          opponent: enemy,
          opponentFragment: secretRealmBattleFragment(encounter),
          now,
          randomSource: new SeededBattleRandomSource(`${seed}:${round}:${n}`),
        }),
      );
      const wins = samples.filter((s) => !s.didLose);
      if (wins.length !== samples.length) continue;
      const worst = wins.reduce((a, b) =>
        a.nextCondition.resources.hp.current <
        b.nextCondition.resources.hp.current
          ? a
          : b,
      );
      const remaining = worst.nextCondition.resources.hp.current;
      const meanTurns =
        samples.reduce(
          (sum, sample) => sum + sample.battleResult.outcome.turns,
          0,
        ) / samples.length;
      const score =
        Math.abs(startHp - remaining - targetLoss) +
        maxHp * 0.02 * Math.abs(meanTurns - (round === 2 ? 7 : 4));
      if (!best || score < best.score)
        best = {
          encounter,
          score,
          next: { ...preview, condition: worst.nextCondition },
        };
    }
    if (!best)
      throw new Error(
        '当前状态不足以稳妥挑战天灵秘境，请先恢复气血法力并检查功法装备。',
      );
    encounters.push(best.encounter);
    preview = best.next;
  }
  return { version: 1, encounters, defeatedRounds: [] };
}
