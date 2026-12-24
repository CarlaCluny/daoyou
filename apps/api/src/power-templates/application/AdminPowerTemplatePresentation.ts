import { REALM_STAGE_VALUES, REALM_VALUES, type RealmStage, type RealmType } from '@daoyou/constants/realms';
import { type ElementType } from '@daoyou/constants/elements';

const THEMES = [
  ['青岚', '碧落', '流云', '灵霄'],
  ['紫霄', '玄霆', '苍穹', '太清'],
  ['金阙', '赤宸', '天璇', '瑶光'],
  ['玉宸', '灵枢', '玄微', '上清'],
  ['太虚', '寂照', '无相', '洞玄'],
  ['玄穹', '空明', '归墟', '太乙'],
  ['混元', '天衍', '乾元', '太初'],
  ['太上', '无极', '道衍', '鸿蒙'],
  ['九天', '劫曜', '寰宇', '万象'],
] as const;
const LORE = [
  '循经引灵，以意驭气。卷中玄诀层层相承，运转之时灵息绵延不绝。',
  '静观内景，抱元守一。经文循周天之理，将散逸灵机归于丹田。',
  '澄心明照，凝念归真。篇中法门讲究动静相济，神意与灵息相随。',
  '以身载道，以息养形。古卷所记行功之法刚柔并济，内外相合。',
  '万流归源，诸法归真。心法贯通诸般行气关窍，吐纳间自成周天。',
  '剑脊隐有细密灵纹，出鞘如长虹破云，收锋时光华尽敛。',
  '法衣纹路交错如云篆，灵息沿衣袂徐徐流转，动静之间自有古意。',
  '温润玉质深藏灵纹，佩之清光隐现，静坐时宛如山月照怀。',
] as const;
export function getAdminPowerProductPresentation(
  realm: RealmType,
  stage: RealmStage,
  element: ElementType,
  index: number,
) {
  const ri = REALM_VALUES.indexOf(realm),
    si = REALM_STAGE_VALUES.indexOf(stage);
  if (ri < 0 || si < 0 || index < 0 || index > 7 || !Number.isInteger(index))
    throw new Error('未知造物命名参数');
  const theme = THEMES[ri][si];
  const elemental =
    element === '雷'
      ? '雷'
      : element === '火'
        ? '炎'
        : element === '冰'
          ? '霜'
          : element === '风'
            ? '风'
            : '灵';
  const suffixes = [
    `御${elemental}真诀`,
    '养元经',
    '凝神录',
    '锻骨玄功',
    '归真心法',
    `惊${elemental}剑`,
    '护元法衣',
    '聚灵玉佩',
  ];
  return { name: theme + suffixes[index], description: LORE[index] };
}
