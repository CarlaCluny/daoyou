import { buildAdminPowerTemplateEquipment } from '@daoyou/game-rules/power-templates/build';
import { getRealmStageLevel } from '@daoyou/game-domain/progression';
import { compileDaoEquipmentSpecialLoadoutV1 } from '@daoyou/game-rules/equipment/projection';
import { type DaoEquipmentInstanceV1 } from '@daoyou/game-domain/equipment';
import { REALM_STAGE_VALUES, REALM_VALUES, type RealmStage, type RealmType } from '@daoyou/constants/realms';
import { type ElementType } from '@daoyou/constants/elements';

const THEMES = [
  '青岚',
  '紫霄',
  '金阙',
  '玉宸',
  '太虚',
  '玄穹',
  '混元',
  '太上',
  '九天',
];

/** A V6 equipment plan; it never writes retired creation_products. */
export function generateAdminPowerTemplateProducts(
  realm: RealmType,
  stage: RealmStage,
  element: ElementType = '雷',
): DaoEquipmentInstanceV1[] {
  const equipment = buildAdminPowerTemplateEquipment(realm, stage, element);
  const suffixes = {
    weapon: '惊雷剑',
    head: '护神冠',
    armor: '护元法衣',
    necklace: '聚灵玉坠',
    belt: '束灵腰带',
    footwear: '踏云履',
  };
  const theme =
    THEMES[REALM_VALUES.indexOf(realm)] +
    ['清', '玄', '灵', '真'][REALM_STAGE_VALUES.indexOf(stage)];
  for (const instance of Object.values(equipment)) {
    instance.name = theme + suffixes[instance.slot];
    instance.desc = '灵纹循周天之理交织，灵息绵延，动静之间自有古意。';
    instance.crafterName = '佚名';
  }
  const compiled = compileDaoEquipmentSpecialLoadoutV1(
    equipment,
    getRealmStageLevel(realm, stage),
  );
  if (!compiled.ok)
    throw new Error(
      compiled.diagnostics.map((entry) => entry.message).join('；'),
    );
  return Object.values(equipment);
}
