import { createEmptySectCombatProgressV6, createFreshCombatV6MethodLevels } from '../sects/build-state.js';
import { COMBAT_V6_SECT_DEFINITIONS } from '@daoyou/game-content/sects';
import { compileCurrentSectCombatV6 } from '../sects/index.js';
import { compileDaoEquipmentSpecialLoadoutV1 } from '../equipment/compiler.js';
import { DAO_EQUIPMENT_SLOTS, OPEN_EQUIPMENT_LEVELS } from '@daoyou/game-domain/equipment';
import { compileCharacterManualsV1 } from '../manuals/compiler.js';
import { type CultivatorManualStateV1 } from '@daoyou/game-domain/manuals';
import { InventoryItemSchema } from '../inventory/index.js';
import { REALM_STAGE_VALUES, REALM_VALUES } from '@daoyou/constants/realms';
import { describe, expect, it } from 'vitest';
import { buildAdminPowerTemplateEquipment, buildAdminPowerTemplateManuals, buildAdminPowerTemplateSectProgress, planAdminPowerTemplateEquipment } from './adminPowerTemplateGrowthV6.js';
import { getRealmStageLevel } from '@daoyou/game-domain/progression';

const maxOpenLevel = Math.max(...OPEN_EQUIPMENT_LEVELS);
const emptyManuals = (): CultivatorManualStateV1 => ({
  version: 1,
  revision: 0,
  learned: [],
  build: { slots: [] },
});
describe('admin power templates use current V6 authorities', () => {
  it('all 36 realm plans compile, fit six inventory slots, and stop at published equipment tiers', () => {
    for (const realm of REALM_VALUES)
      for (const stage of REALM_STAGE_VALUES) {
        const equipment = buildAdminPowerTemplateEquipment(realm, stage);
        expect(Object.keys(equipment)).toEqual([...DAO_EQUIPMENT_SLOTS]);
        expect(
          compileDaoEquipmentSpecialLoadoutV1(
            equipment,
            getRealmStageLevel(realm, stage),
          ).ok,
        ).toBe(true);
        for (const item of Object.values(equipment)) {
          expect(item.equipmentLevel).toBeLessThanOrEqual(maxOpenLevel);
          expect(item.essenceIds).toHaveLength(2);
          expect(item.artId).toBeTruthy();
          expect(
            item.formationInscriptions.every(
              (entry) => entry && entry.level > 0,
            ),
          ).toBe(true);
          expect(item.name).not.toMatch(/满配|模板/);
          expect(
            InventoryItemSchema.safeParse({
              id: item.id,
              definitionId: 'equipment.v6',
              instanceData: item,
              quantity: 1,
              location: 'equipped',
              slotIndex: null,
              stackKey: null,
              revision: 0,
            }).success,
          ).toBe(true);
        }
      }
    expect(
      buildAdminPowerTemplateEquipment('炼气', '初期').weapon!.equipmentLevel,
    ).toBe(10);
    expect(
      buildAdminPowerTemplateEquipment('渡劫', '圆满').weapon!.equipmentLevel,
    ).toBe(maxOpenLevel);
  });
  it('preview is deterministic and independent of previously mutated results', () => {
    const first = buildAdminPowerTemplateEquipment('元婴', '中期');
    const reference = structuredClone(first);
    expect(buildAdminPowerTemplateEquipment('元婴', '中期')).toEqual(reference);
    first.weapon!.baseStats[0].value = 999999;
    expect(buildAdminPowerTemplateEquipment('元婴', '中期')).toEqual(reference);
  });
  it('retains existing manual choices, archives locked realm slots, and recovers them on upgrade', () => {
    const high = buildAdminPowerTemplateManuals(emptyManuals(), '元婴');
    expect(high.state.build.slots).toHaveLength(4);
    expect(
      compileCharacterManualsV1({ state: high.state, realm: '元婴' }).ok,
    ).toBe(true);
    const low = buildAdminPowerTemplateManuals(
      high.state,
      '炼气',
      high.reserve,
    );
    expect(low.state.build.slots).toHaveLength(1);
    expect(low.reserve).toHaveLength(3);
    expect(
      compileCharacterManualsV1({ state: low.state, realm: '炼气' }).ok,
    ).toBe(true);
    const recovered = buildAdminPowerTemplateManuals(
      low.state,
      '元婴',
      low.reserve,
    );
    expect(recovered.state.learned).toEqual(high.state.learned);
    expect(recovered.reserve).toEqual([]);
    expect(high.state.revision).toBe(1);
    expect(recovered.state.revision).toBe(3);
  });
  it('keeps all learned alternatives and respects the six-manual limit per realm', () => {
    const initial = emptyManuals();
    initial.learned = [
      { manualId: 'character_manual.changchun', level: 1, unlockedLevel: 5 },
      { manualId: 'character_manual.gengjin', level: 1, unlockedLevel: 5 },
    ];
    initial.build.slots = [{ slot: 1, manualId: 'character_manual.gengjin' }];
    const result = buildAdminPowerTemplateManuals(initial, '炼气');
    expect(result.state.learned).toHaveLength(2);
    expect(result.state.build.slots[0].manualId).toBe(
      'character_manual.gengjin',
    );
    expect(initial.learned[0].level).toBe(1);
    expect(
      compileCharacterManualsV1({ state: result.state, realm: '炼气' }).ok,
    ).toBe(true);
  });
  it('every sect and path remains legal at all 36 realm stages, including downgrades', () => {
    for (const definition of Object.values(COMBAT_V6_SECT_DEFINITIONS)) {
      const initial = createEmptySectCombatProgressV6(
        definition.id,
        definition.paths[1].id,
        createFreshCombatV6MethodLevels(definition.id),
      );
      const high = buildAdminPowerTemplateSectProgress(initial, '渡劫', '圆满');
      for (const realm of REALM_VALUES)
        for (const stage of REALM_STAGE_VALUES) {
          const result = buildAdminPowerTemplateSectProgress(
            high,
            realm,
            stage,
          );
          expect(result.activePathId).toBe(initial.activePathId);
          for (const path of definition.paths) {
            expect(
              compileCurrentSectCombatV6({
                progress: { ...result, activePathId: path.id },
                characterLevel: getRealmStageLevel(realm, stage),
              }).ok,
            ).toBe(true);
            expect(
              result.meridianLoadouts.find((entry) => entry.pathId === path.id)!
                .nodeIds,
            ).toHaveLength(result.meridianDepth);
          }
        }
    }
  });
  it('blocks an equipment swap when old possessions cannot fit and never mutates the inventory during preview', () => {
    const original = Object.values(
      buildAdminPowerTemplateEquipment('炼气', '初期'),
    ).map((item, index) =>
      InventoryItemSchema.parse({
        id: 'owned-' + index,
        definitionId: 'equipment.v6',
        instanceData: { ...item, id: 'owned-' + index },
        quantity: 1,
        location: 'equipped',
        slotIndex: null,
        stackKey: null,
        revision: 4,
      }),
    );
    const saved = structuredClone(original);
    const products = Object.values(
      buildAdminPowerTemplateEquipment('筑基', '初期'),
    );
    const full = planAdminPowerTemplateEquipment(
      original,
      Array.from({ length: 40 }, (_, index) => index),
      products,
    );
    expect(full.blockers).toHaveLength(1);
    expect(original).toEqual(saved);
    const enough = planAdminPowerTemplateEquipment(
      original,
      Array.from({ length: 34 }, (_, index) => index),
      products,
    );
    expect(enough.blockers).toEqual([]);
    expect(
      enough.after.filter((item) => item.location === 'equipped'),
    ).toHaveLength(6);
    expect(
      enough.after
        .filter((item) => item.location === 'bag')
        .map((item) => item.slotIndex),
    ).toEqual([34, 35, 36, 37, 38, 39]);
    expect(enough.after).toHaveLength(12);
  });
  it('reuses identical equipment regardless of JSON key order, original grant time, or full bag', () => {
    const products = Object.values(
      buildAdminPowerTemplateEquipment('金丹', '初期'),
    );
    const before = products.map((item, index) => {
      const facts = Object.fromEntries(
        Object.entries({
          ...item,
          id: 'owned-' + index,
          createdAt: '2026-09-01T00:00:00.000Z',
        }).reverse(),
      );
      return InventoryItemSchema.parse({
        id: 'owned-' + index,
        definitionId: 'equipment.v6',
        instanceData: facts,
        quantity: 1,
        location: index === 0 ? 'bag' : 'equipped',
        slotIndex: index === 0 ? 0 : null,
        stackKey: null,
        revision: 2,
      });
    });
    const result = planAdminPowerTemplateEquipment(
      before,
      Array.from({ length: 39 }, (_, index) => index + 1),
      products,
    );
    expect(result.blockers).toEqual([]);
    expect(result.generatedIds).toEqual([]);
    expect(result.after).toHaveLength(6);
    expect(result.after.every((item) => item.location === 'equipped')).toBe(
      true,
    );
    expect(before[0].location).toBe('bag');
  });
});
