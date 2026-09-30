import type { DbExecutor, DbTransaction } from '@server/lib/drizzle/db';
import { sectMemberships, sectMethodProgress, sectPathProgress, sectMeridianLoadouts } from '@server/lib/drizzle/schema';
import { loadCultivatorSectState, replaceAbilityLoadout } from '@server/lib/repositories/sectRepository';
import { listSectFacilities } from '@server/lib/repositories/sectOrganizationRepository';
import { getRealmStageRank } from '@shared/config/realmProgression';
import { getEffectiveSectMethodLevelCap, listUnlockedAbilityIds, StandardSectRules, type CultivatorSectState } from '@shared/engine/sect';
import { productionSectRuntime } from '@shared/engine/sect/content';
import type { RealmType, RealmStage } from '@shared/types/constants';
import { and, eq } from 'drizzle-orm';

export type AdminPowerTemplateSectSnapshot = {
  state: CultivatorSectState | null;
  facilityLevels: Array<{ key: string; level: number }>;
};

/** Read-only candidate; facility data is included in the preview fingerprint, never written. */
export async function loadAdminPowerTemplateSect(
  cultivatorId: string, realm: RealmType, stage: RealmStage, q: DbExecutor | DbTransaction,
) {
  const state = await loadCultivatorSectState(cultivatorId, q);
  const rows: Array<{ label: string; before: string; after: string }> = [];
  const notes: string[] = [];
  const blockers: string[] = [];
  if (!state) {
    const empty: AdminPowerTemplateSectSnapshot = { state: null, facilityLevels: [] };
    return { before: empty, after: structuredClone(empty), rows, notes: ['未拜入宗门，模板不代替玩家选择宗门。'], blockers };
  }
  const module = productionSectRuntime.registry.require(state.sectId);
  const facilities = await listSectFacilities(state.sectId, q);
  const facilityLevels = facilities.map((row) => ({ key: row.facilityKey, level: row.level }));
  const before: AdminPowerTemplateSectSnapshot = { state: structuredClone(state), facilityLevels };
  const next = structuredClone(state);
  const rank = state.discipleRank ?? 'registered';
  const levelCap = getEffectiveSectMethodLevelCap({
    realmCap: module.progression.methodLevelCap(realm, stage), rank,
    rankCap: module.organization.ranks.methodLevelCap(rank),
    facilityCap: module.organization.benefits.methodLevelCap(new Map(facilityLevels.map((row) => [row.key, row.level]))),
  });
  const canTrain = module.organization.capabilities.allows(rank, 'sect.archive.use');
  next.methods = Object.fromEntries(module.definition.methods.map((method) => [method.id,
    canTrain ? levelCap : Math.min(state.methods[method.id] ?? 0, levelCap),
  ]));
  const primary = module.definition.methods.find((method) => method.isPrimary);
  if (primary) for (const method of module.definition.methods) {
    next.methods[method.id] = Math.min(next.methods[method.id] ?? 0, next.methods[primary.id] ?? 0);
  }
  for (const method of module.definition.methods) rows.push({ label: `宗门心法·${method.name}`, before: String(state.methods[method.id] ?? 0), after: String(next.methods[method.id] ?? 0) });

  const canEnlighten = module.organization.capabilities.allows(rank, 'sect.enlightenment.use');
  next.paths = [];
  for (const path of module.definition.paths) {
    if (getRealmStageRank(realm, stage) < getRealmStageRank(path.minRealm, path.minRealmStage)) continue;
    const old = state.paths.find((entry) => entry.pathId === path.id);
    if (!canEnlighten && !old) continue;
    const unlockedLayerIds: string[] = [];
    for (;;) {
      const progress = module.progression.pathProgress({ path, unlockedLayerIds, realm, stage, methods: next.methods });
      if (!progress.nextLayer || !progress.nextLayerAvailable) break;
      if (!canEnlighten && !old?.unlockedLayerIds.includes(progress.nextLayer.id)) break;
      unlockedLayerIds.push(progress.nextLayer.id);
    }
    if (!unlockedLayerIds.length) continue;
    const nodeAllowed = (nodeId: string) => {
      const node = path.nodes.find((entry) => entry.id === nodeId);
      return Boolean(node && unlockedLayerIds.includes(node.layerId) && Object.entries(node.requiredMethods ?? {}).every(([id, level]) => (next.methods[id] ?? 0) >= level));
    };
    const meridianLoadouts = StandardSectRules.meridianLoadoutSlots.map((slot) => {
      const original = old?.meridianLoadouts.find((entry) => entry.slot === slot);
      const nodeIds = (original?.nodeIds ?? []).filter(nodeAllowed);
      if (canEnlighten && StandardSectRules.enabledMeridianLoadoutSlots.includes(slot)) {
        for (const layerId of unlockedLayerIds) {
          if (nodeIds.some((id) => path.nodes.find((node) => node.id === id)?.layerId === layerId)) continue;
          const candidate = path.nodes.find((node) => node.layerId === layerId && nodeAllowed(node.id));
          if (candidate) nodeIds.push(candidate.id);
        }
      }
      const changed = JSON.stringify(original?.nodeIds ?? []) !== JSON.stringify(nodeIds);
      return { slot, nodeIds, version: (original?.version ?? 1) + (changed ? 1 : 0) };
    });
    next.paths.push({ pathId: path.id, unlockedLayerIds,
      tacticId: old?.tacticId ?? path.defaultTacticId,
      activeMeridianSlot: old?.activeMeridianSlot ?? 1, meridianLoadouts });
  }
  next.activePathId = next.paths.some((path) => path.pathId === state.activePathId)
    ? state.activePathId : next.paths[0]?.pathId;
  const unlockedAbilities = listUnlockedAbilityIds(module.definition, next).filter((id) =>
    module.definition.abilities.some((ability) => ability.id === id && ability.kind === 'active'),
  );
  const used = new Set<string>();
  next.abilityLoadout = next.abilityLoadout.map((id) => {
    if (!id || !unlockedAbilities.includes(id) || used.has(id)) return null;
    used.add(id); return id;
  }) as CultivatorSectState['abilityLoadout'];
  if (module.organization.capabilities.allows(rank, 'sect.arena.use')) {
    for (let slot = 0; slot < next.abilityLoadout.length; slot++) {
      if (next.abilityLoadout[slot]) continue;
      const id = unlockedAbilities.find((entry) => !used.has(entry));
      if (id) { next.abilityLoadout[slot] = id; used.add(id); }
    }
  }
  productionSectRuntime.validateState(next);
  rows.push({ label: '宗门流派参悟层数', before: String(state.paths.reduce((sum, path) => sum + path.unlockedLayerIds.length, 0)), after: String(next.paths.reduce((sum, path) => sum + path.unlockedLayerIds.length, 0)) });
  notes.push(`宗门心法按当前弟子身份、公共设施及目标境界的共同上限 Lv.${levelCap} 配置；保留合法参悟选择，缺位采用该流派默认顺序。`);
  notes.push('降境界时移除超出目标境界的心法等级、流派层级和神通；原配置保留在操作快照，可恢复。');
  return { before, after: { state: next, facilityLevels } satisfies AdminPowerTemplateSectSnapshot, rows, notes, blockers };
}

/** Caller owns player lock, stale-preview check and surrounding database transaction. */
export async function applyAdminPowerTemplateSect(
  cultivatorId: string, snapshot: AdminPowerTemplateSectSnapshot, tx: DbTransaction,
) {
  const state = snapshot.state;
  const current = await loadCultivatorSectState(cultivatorId, tx);
  if (!state) {
    if (current) throw new Error('宗门身份已变化，请重新预览');
    return;
  }
  if (!current || current.membershipId !== state.membershipId || current.sectId !== state.sectId) throw new Error('宗门身份已变化，请重新预览');
  productionSectRuntime.validateState(state);
  const membershipId = state.membershipId;
  // These tables have no external identity references; restore exact domain state including versions.
  await tx.delete(sectMeridianLoadouts).where(eq(sectMeridianLoadouts.membershipId, membershipId));
  await tx.delete(sectPathProgress).where(eq(sectPathProgress.membershipId, membershipId));
  await tx.delete(sectMethodProgress).where(eq(sectMethodProgress.membershipId, membershipId));
  const methods = Object.entries(state.methods).map(([methodId, level]) => ({ membershipId, methodId, level: level ?? 0 }));
  if (methods.length) await tx.insert(sectMethodProgress).values(methods);
  for (const path of state.paths) {
    await tx.insert(sectPathProgress).values({ membershipId, pathId: path.pathId, unlockedLayerIds: path.unlockedLayerIds, tacticId: path.tacticId, activeMeridianSlot: path.activeMeridianSlot });
    await tx.insert(sectMeridianLoadouts).values(path.meridianLoadouts.map((entry) => ({ membershipId, pathId: path.pathId, slot: entry.slot, nodeIds: entry.nodeIds, version: entry.version })));
  }
  await replaceAbilityLoadout(membershipId, state.abilityLoadout, tx);
  await tx.update(sectMemberships).set({ activePathId: state.activePathId ?? null })
    .where(and(eq(sectMemberships.id, membershipId), eq(sectMemberships.cultivatorId, cultivatorId)));
}
