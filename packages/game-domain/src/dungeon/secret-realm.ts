import type { RealmStage, RealmType } from '@daoyou/constants/realms';
import type { DungeonTemplate } from '../combat/dungeon.js';

/** 天灵秘境单场守卫；入场时按角色战力匹配并冻结。 */
export interface SecretRealmEncounter {
  realm: RealmType;
  stage: RealmStage;
  template: DungeonTemplate;
  attributeScale: number;
  seed: number;
  name: string;
}

/** 版本 3 起敌方由统一敌人生成器编译，旧版 2 的会话由迁移收尾。 */
export interface SecretRealmCombatProgress {
  version: 3;
  encounters: SecretRealmEncounter[];
  defeatedRounds: number[];
}
