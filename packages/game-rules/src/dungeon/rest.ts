import type { Consumable } from '@daoyou/game-domain/character';
import { isCharacterEdible } from '@daoyou/game-domain/consumables';

type DungeonFoodWindow = {
  mode: 'mystery' | 'exorcism' | 'secret_realm';
  status: string;
  activeBattleId?: string | null;
};

export function isDungeonFoodWindow(run: DungeonFoodWindow) {
  return (
    !run.activeBattleId &&
    (run.status === 'EXPLORING' ||
      run.status === (run.mode === 'mystery' ? 'LOOTING' : 'WAITING_BATTLE'))
  );
}

export function canUseDungeonFood(
  run: DungeonFoodWindow,
  item: Pick<Consumable, 'spec'>,
) {
  return isDungeonFoodWindow(run) && isCharacterEdible(item);
}
