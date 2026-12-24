import { COMBAT_V6_SECT_DEFINITIONS } from '@daoyou/game-content/sects';
import { compileCurrentSectCombatV6 } from '../sects/index.js';
import { type SectCombatProgressV6 } from '@daoyou/game-domain/combat';
import { canSelectMeridianNode, normalizeMeridianSelection } from '../sects/meridian-selection.js';
import { compileDaoEquipmentSpecialLoadoutV1 } from '../equipment/compiler.js';
import { DAO_EQUIPMENT_ESSENCES_V1 } from '@daoyou/game-content/equipment/special';
import { DAO_EQUIPMENT_GENERATOR_VERSION_V2, DAO_EQUIPMENT_GENERATOR_VERSION_V5, DAO_EQUIPMENT_SLOTS, type DaoEquipmentInstanceV1, type DaoEquipmentLoadoutV1 } from '@daoyou/game-domain/equipment';
import { DAO_EQUIPMENT_TEMPLATES_V1, DAO_FORMATION_INSCRIPTIONS_V1 } from '@daoyou/game-content/equipment/base';
import { daoFormationMaxLevel } from '../equipment/inscriptions.js';
import { generateDaoEquipmentV2 } from '../equipment/generator.js';
import { daoEquipmentAttributeRange, daoEquipmentBaseRange } from '../equipment/ranges.js';
import { equipmentArtPool, equipmentEssencePool } from '@daoyou/game-content/equipment/forging';
import { equipmentRealm } from '../equipment/realm.js';
import { OPEN_EQUIPMENT_LEVELS } from '@daoyou/game-domain/equipment';
import type { CultivatorManualStateV1, ManualSlotV1 } from '@daoyou/game-domain/manuals';
import { getManualSlotCount, manualSlot, MAX_MANUALS_PER_SLOT, validateManualStateV1 } from '../manuals/compiler.js';
import { CHARACTER_MANUALS_V1, manualRule } from '@daoyou/game-content/manuals';
import { MERIDIAN_LEVELS } from '../sects/progression.js';
import { methodLevelCap } from '../sects/progression-pack.js';
import { BAG_CAPACITY, type InventoryItem } from '@daoyou/game-domain/inventory';
import { emptySlot } from '../inventory/index.js';
import { InventoryItemSchema } from '../inventory/index.js';
import { REALM_STAGE_VALUES, REALM_VALUES, type RealmStage, type RealmType } from '@daoyou/constants/realms';
import { type ElementType } from '@daoyou/constants/elements';
import { getRealmStageLevel } from '@daoyou/game-domain/progression';

export type AdminPowerManualReserve = CultivatorManualStateV1['learned'];

function validateSelection(realm: RealmType, stage: RealmStage) {
  if (!REALM_VALUES.includes(realm) || !REALM_STAGE_VALUES.includes(stage))
    throw new Error('未知境界或阶段');
}

/** Uses only published V6 ranges. Identity and timestamps stay deterministic until grant. */
export function buildAdminPowerTemplateEquipment(
  realm: RealmType,
  stage: RealmStage,
  element: ElementType = '雷',
): DaoEquipmentLoadoutV1 {
  validateSelection(realm, stage);
  const characterLevel = getRealmStageLevel(realm, stage);
  const equipmentLevel = [...OPEN_EQUIPMENT_LEVELS]
    .reverse()
    .find((level) => equipmentRealm(level).requiredLevel <= characterLevel);
  if (!equipmentLevel) throw new Error('当前境界尚无可用道装');
  const loadout: DaoEquipmentLoadoutV1 = {};
  const usedEssences = new Set<string>();
  const usedArts = new Set<string>();
  const conflictGroups = new Map<string, string>();
  for (const [index, slot] of DAO_EQUIPMENT_SLOTS.entries()) {
    const template = DAO_EQUIPMENT_TEMPLATES_V1.find(
      (entry) => entry.slot === slot,
    )!;
    const generated = generateDaoEquipmentV2({
      id: 'admin-template-v6:' + realm + ':' + stage + ':' + slot,
      createdAt: '2026-01-01T00:00:00.000Z',
      seed: index + 1,
      baseQuality: 1,
      templateId: template.id,
      equipmentLevel,
      generatorVersion: DAO_EQUIPMENT_GENERATOR_VERSION_V2,
    });
    if (!generated.ok)
      throw new Error(
        generated.diagnostics.map((entry) => entry.message).join('；'),
      );
    const instance = generated.instance;
    instance.generatorVersion = DAO_EQUIPMENT_GENERATOR_VERSION_V5;
    instance.element = element;
    if (slot === 'weapon') instance.weaponType = 'sword';
    instance.baseStats = template.baseStats.map((rule) => ({
      attr: rule.attr,
      value: daoEquipmentBaseRange(
        rule,
        equipmentLevel,
        1,
        slot === 'weapon' ? 'sword' : undefined,
      ).max,
    }));
    const bonus = daoEquipmentAttributeRange(equipmentLevel).max;
    instance.attributeBonuses =
      slot === 'weapon'
        ? [
            { attr: 'strength', value: bonus },
            { attr: 'spirit', value: bonus },
          ]
        : slot === 'armor'
          ? [
              { attr: 'vitality', value: bonus },
              { attr: 'endurance', value: bonus },
            ]
          : [];
    instance.essenceIds = [];
    const pool = equipmentEssencePool(slot);
    // Prefer distinct useful effects across the build; legal stackable effects can repeat.
    pool.sort(
      (a, b) => Number(usedEssences.has(a)) - Number(usedEssences.has(b)),
    );
    for (const id of pool) {
      const definition = DAO_EQUIPMENT_ESSENCES_V1.find(
        (entry) => entry.id === id,
      )!;
      if (usedEssences.has(id) && definition.stackPolicy !== 'stack') continue;
      if (
        definition.conflictGroup &&
        conflictGroups.has(definition.conflictGroup) &&
        conflictGroups.get(definition.conflictGroup) !== id
      )
        continue;
      if ((definition.requiredStageOffset ?? 0) > 0) continue;
      instance.essenceIds.push(id);
      usedEssences.add(id);
      if (definition.conflictGroup)
        conflictGroups.set(definition.conflictGroup, id);
      if (instance.essenceIds.length === 2) break;
    }
    const arts = equipmentArtPool(slot);
    instance.artId = arts.find((id) => !usedArts.has(id)) ?? arts[0];
    if (instance.artId) usedArts.add(instance.artId);
    const inscriptions = DAO_FORMATION_INSCRIPTIONS_V1.filter((entry) =>
      entry.allowedSlots.includes(slot),
    );
    if (!inscriptions.length) throw new Error('道装阵纹配置缺失');
    instance.formationInscriptions = [0, 1].map((index) => ({
      patternId: inscriptions[index % inscriptions.length].id,
      level: daoFormationMaxLevel(equipmentLevel),
    })) as typeof instance.formationInscriptions;
    loadout[slot] = instance;
  }
  const compiled = compileDaoEquipmentSpecialLoadoutV1(loadout, characterLevel);
  if (!compiled.ok)
    throw new Error(
      compiled.diagnostics.map((entry) => entry.message).join('；'),
    );
  return loadout;
}

/** Closed realm slots are archived by the caller, never deleted or fed to an invalid V6 build. */
export function buildAdminPowerTemplateManuals(
  current: CultivatorManualStateV1,
  realm: RealmType,
  reserve: AdminPowerManualReserve = [],
) {
  const slotCount = getManualSlotCount(realm);
  const byId = new Map(
    CHARACTER_MANUALS_V1.map((definition) => [definition.id, definition]),
  );
  const owned = new Map<string, AdminPowerManualReserve[number]>();
  for (const entry of [...reserve, ...current.learned]) {
    if (!byId.has(entry.manualId))
      throw new Error('存在未知功法，请先完成规则迁移');
    const prior = owned.get(entry.manualId);
    if (!prior || entry.level > prior.level)
      owned.set(entry.manualId, structuredClone(entry));
  }
  const next: CultivatorManualStateV1 = {
    version: 1,
    revision: current.revision + 1,
    learned: [],
    build: { slots: [] },
  };
  const archived: AdminPowerManualReserve = [];
  for (const entry of owned.values()) {
    const definition = byId.get(entry.manualId)!;
    if (manualSlot(definition) > slotCount) archived.push(entry);
    else next.learned.push(entry);
  }
  for (let number = 1; number <= slotCount; number++) {
    const slot = number as ManualSlotV1;
    const candidates = CHARACTER_MANUALS_V1.filter(
      (definition) => manualSlot(definition) === slot,
    );
    const previousId = current.build.slots.find(
      (entry) => entry.slot === slot,
    )?.manualId;
    const selected =
      candidates.find((definition) => definition.id === previousId) ??
      candidates.find((definition) =>
        next.learned.some((entry) => entry.manualId === definition.id),
      ) ??
      candidates[0];
    if (!selected) throw new Error('功法境界位配置缺失');
    if (!next.learned.some((entry) => entry.manualId === selected.id)) {
      if (
        next.learned.filter(
          (entry) => manualSlot(byId.get(entry.manualId)!) === slot,
        ).length >= MAX_MANUALS_PER_SLOT
      )
        throw new Error('功法境界位已满');
      next.learned.push({ manualId: selected.id, level: 1, unlockedLevel: 1 });
    }
    // All already-owned eligible manuals receive their real finite training cap.
    for (const entry of next.learned.filter(
      (entry) => manualSlot(byId.get(entry.manualId)!) === slot,
    )) {
      const cap = manualRule(byId.get(entry.manualId)!).maxLevel;
      entry.level = cap;
      entry.unlockedLevel = cap;
    }
    next.build.slots.push({ slot, manualId: selected.id });
  }
  next.learned.sort((a, b) => a.manualId.localeCompare(b.manualId));
  archived.sort((a, b) => a.manualId.localeCompare(b.manualId));
  const diagnostics = validateManualStateV1(next, realm);
  if (diagnostics.length)
    throw new Error(diagnostics.map((entry) => entry.message).join('；'));
  return { state: next, reserve: archived };
}

export function buildAdminPowerTemplateSectProgress(
  current: SectCombatProgressV6,
  realm: RealmType,
  stage: RealmStage,
): SectCombatProgressV6 {
  validateSelection(realm, stage);
  const characterLevel = getRealmStageLevel(realm, stage);
  const definition = COMBAT_V6_SECT_DEFINITIONS[current.sectId];
  const cap = methodLevelCap(characterLevel);
  const depth = MERIDIAN_LEVELS.filter((level) => level <= characterLevel)
    .length as SectCombatProgressV6['meridianDepth'];
  const next: SectCombatProgressV6 = {
    ...structuredClone(current),
    methods: Object.fromEntries(
      definition.methods.map((method) => [method.id, cap]),
    ),
    meridianDepth: depth,
    activePathId: definition.paths.some(
      (path) => path.id === current.activePathId,
    )
      ? current.activePathId
      : definition.paths[0].id,
    meridianLoadouts: definition.paths.map((path) => {
      const original = current.meridianLoadouts.find(
        (entry) => entry.pathId === path.id,
      );
      const previous = normalizeMeridianSelection(
        path,
        original?.nodeIds ?? [],
      );
      const nodeIds: string[] = [];
      for (let layer = 1; layer <= depth; layer++) {
        const candidates = path.nodes.filter(
          (node) =>
            node.layer === layer && canSelectMeridianNode(path, nodeIds, node),
        );
        const node =
          candidates.find((node) => previous.includes(node.id)) ??
          candidates[0];
        if (!node) throw new Error('经脉规则无法构成完整连通方案');
        nodeIds.push(node.id);
      }
      return {
        pathId: path.id,
        nodeIds,
        revision: (original?.revision ?? 0) + 1,
      };
    }) as SectCombatProgressV6['meridianLoadouts'],
  };
  for (const path of definition.paths) {
    const compiled = compileCurrentSectCombatV6({
      progress: { ...next, activePathId: path.id },
      characterLevel,
    });
    if (!compiled.ok)
      throw new Error(
        compiled.diagnostics.map((entry) => entry.message).join('；'),
      );
  }
  return next;
}

/** Plan the entire six-slot swap atomically; existing assets are never discarded. */
export function planAdminPowerTemplateEquipment(
  before: InventoryItem[],
  reservedBagSlots: readonly number[],
  products: DaoEquipmentInstanceV1[],
) {
  const canonical = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(canonical);
    if (value && typeof value === 'object')
      return Object.fromEntries(
        Object.entries(value)
          .filter(([, entry]) => entry !== undefined)
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([key, entry]) => [key, canonical(entry)]),
      );
    return value;
  };
  const signature = (instance: DaoEquipmentInstanceV1) => {
    const { id: _id, createdAt: _createdAt, ...facts } = instance;
    void _id;
    void _createdAt;
    return JSON.stringify(canonical(facts));
  };
  const after = structuredClone(before);
  const selected = new Set<string>();
  const generatedIds: string[] = [];
  const slots: Array<{
    slot: DaoEquipmentInstanceV1['slot'];
    equipmentInstanceId: string;
  }> = [];
  for (const product of products) {
    const existing = after.find(
      (item) =>
        !selected.has(item.id) &&
        signature(item.instanceData as DaoEquipmentInstanceV1) ===
          signature(product),
    );
    const id = existing?.id ?? product.id;
    selected.add(id);
    slots.push({ slot: product.slot, equipmentInstanceId: id });
    if (existing) {
      if (existing.location !== 'equipped') {
        existing.location = 'equipped';
        existing.slotIndex = null;
        existing.revision++;
      }
    } else {
      after.push(
        InventoryItemSchema.parse({
          id,
          definitionId: 'equipment.v6',
          instanceData: product,
          quantity: 1,
          location: 'equipped',
          slotIndex: null,
          stackKey: null,
          revision: 0,
        }),
      );
      generatedIds.push(id);
    }
  }
  const blockers: string[] = [];
  // Reserve target slots first, so equipping an item from a full bag frees its slot.
  for (const item of after) {
    if (item.location !== 'equipped' || selected.has(item.id)) continue;
    const slot = emptySlot(after, reservedBagSlots);
    if (slot === null) {
      blockers.push(
        '原道装卸下后将超过背包 ' + BAG_CAPACITY + ' 格上限，请先整理背包。',
      );
      break;
    }
    item.location = 'bag';
    item.slotIndex = slot;
    item.revision++;
  }
  return { after, slots, generatedIds, blockers };
}
