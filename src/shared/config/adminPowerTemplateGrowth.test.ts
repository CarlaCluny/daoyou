import { describe, expect, it } from 'vitest';
import { buildAdminPowerTemplateGrowth, listAdminPowerTemplateGrowthCaps } from './adminPowerTemplateGrowth';
import { REALM_VALUES, REALM_STAGE_VALUES } from '@shared/types/constants';
import { getRealmStageAttributeBudget } from './realmProgression';
import { getNextMarrowWashBreakthroughLevel } from '@shared/lib/marrowWash';

describe('admin power template legal growth', () => {
  it('spends each of the 36 phase budgets once, without independently maxing six attributes', () => {
    for (const realm of REALM_VALUES) for (const stage of REALM_STAGE_VALUES) {
      const template = buildAdminPowerTemplateGrowth(realm, stage);
      const values = Object.values(template.attributes);
      expect(values.reduce((sum, value) => sum + value, 0)).toBe(getRealmStageAttributeBudget(realm, stage) + template.marrowWash.level);
      expect(Math.max(...values) - Math.min(...values)).toBeLessThanOrEqual(1);
      expect(template.cultivationProgress.cultivation_exp).toBe(template.cultivationProgress.exp_cap);
      expect(template.cultivationProgress.comprehension_insight).toBe(100);
      expect(template.marrowWash.level).toBeLessThan(getNextMarrowWashBreakthroughLevel(template.marrowWash));
    }
  });
  it('honors player-consumption caps rather than combat-effect saturation levels', () => {
    expect(listAdminPowerTemplateGrowthCaps().map((entry) => entry.bodyTrackCap)).toEqual([10, 15, 22, 30, 45, 45, 55, 55, 55]);
    expect(listAdminPowerTemplateGrowthCaps().map((entry) => entry.marrowWashLevelCap)).toEqual([10, 20, 35, 50, 70, 90, 120, 120, 120]);
    expect(listAdminPowerTemplateGrowthCaps().map((entry) => entry.marrowWashBreakthroughs)).toEqual([1, 2, 3, 5, 7, 9, 12, 12, 12]);
  });
  it('includes the attribute rewards actually earned by marrow-wash levels', () => {
    const first = buildAdminPowerTemplateGrowth('炼气', '初期');
    expect(first.attributeBudget).toBe(70);
    expect(first.marrowWashAttributePoints).toBe(10);
    const last = buildAdminPowerTemplateGrowth('渡劫', '圆满');
    expect(last.attributeBudget).toBe(1126);
    expect(last.marrowWashAttributePoints).toBe(120);
  });
  it('does not share mutable growth state across previews or players', () => {
    const first = buildAdminPowerTemplateGrowth('金丹', '初期');
    first.bodyCultivation.tracks.skin.level = 999;
    first.attributes.vitality = 999;
    const second = buildAdminPowerTemplateGrowth('金丹', '初期');
    expect(second.bodyCultivation.tracks.skin.level).toBe(22);
    expect(second.attributes.vitality).not.toBe(999);
  });
});
