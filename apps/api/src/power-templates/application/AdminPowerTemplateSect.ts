import type { DbExecutor, DbTransaction } from '@server/lib/drizzle/db.js';
import { sectCombatStates, sectMeridianLoadouts, sectMeridianNodes, sectMethodProgress } from '@server/lib/drizzle/schema.js';
import { findActiveSectMembership, readSectCombatProgress } from '@server/lib/repositories/sectCombatRepository.js';
import { buildAdminPowerTemplateSectProgress } from '@daoyou/game-rules/power-templates/build';
import { COMBAT_V6_SECT_DEFINITIONS } from '@daoyou/game-content/sects';
import { type SectCombatProgressV6 } from '@daoyou/game-domain/combat';
import type { RealmStage, RealmType } from '@daoyou/constants/realms';
import { eq } from 'drizzle-orm';

export type AdminPowerTemplateSectSnapshot = {
  membershipId: string | null;
  revision: number;
  progress: SectCombatProgressV6 | null;
};

/** Membership stays authoritative; a template never enrols or transfers a player. */
export async function loadAdminPowerTemplateSect(
  cultivatorId: string,
  realm: RealmType,
  stage: RealmStage,
  q: DbExecutor,
) {
  const membership = await findActiveSectMembership(cultivatorId, q);
  const rows: Array<{ label: string; before: string; after: string }> = [];
  const notes: string[] = [];
  const blockers: string[] = [];
  const state = membership
    ? await readSectCombatProgress(membership.membershipId, q)
    : null;
  const before: AdminPowerTemplateSectSnapshot = {
    membershipId: membership?.membershipId ?? null,
    revision: state?.revision ?? 0,
    progress: state?.sect ?? null,
  };
  if (!state) {
    if (membership) blockers.push('当前宗门尚未支持 V6，无法套用战力方案。');
    else notes.push('未拜入宗门，模板不代替玩家选择宗门。');
    return { before, after: structuredClone(before), rows, notes, blockers };
  }
  const progress = buildAdminPowerTemplateSectProgress(
    state.sect,
    realm,
    stage,
  );
  const definition = COMBAT_V6_SECT_DEFINITIONS[state.sect.sectId];
  for (const method of definition.methods)
    rows.push({
      label: '宗门心法·' + method.name,
      before: String(state.sect.methods[method.id] ?? 0),
      after: String(progress.methods[method.id]),
    });
  rows.push({
    label: '经脉层数',
    before: String(state.sect.meridianDepth),
    after: String(progress.meridianDepth),
  });
  rows.push({
    label: '当前流派',
    before:
      definition.paths.find((path) => path.id === state.sect.activePathId)
        ?.name ?? '未选择',
    after: definition.paths.find((path) => path.id === progress.activePathId)!
      .name,
  });
  notes.push(
    '宗门心法和经脉按 V6 当前人物境界上限配置；保留合法连通节点，其余按流派定义顺序补齐，不修改宗门身份或公共设施。',
  );
  return {
    before,
    after: {
      membershipId: state.membershipId,
      revision: state.revision + 1,
      progress,
    },
    rows,
    notes,
    blockers,
  };
}

/** Caller owns the player mutation lease, row lock and enclosing transaction. */
export async function applyAdminPowerTemplateSect(
  cultivatorId: string,
  snapshot: AdminPowerTemplateSectSnapshot,
  tx: DbTransaction,
) {
  const membership = await findActiveSectMembership(cultivatorId, tx);
  if (!snapshot.membershipId) {
    if (membership) throw new Error('宗门身份已变化，请重新预览');
    return;
  }
  const progress = snapshot.progress;
  if (
    !membership ||
    membership.membershipId !== snapshot.membershipId ||
    !progress ||
    membership.sectId !== progress.sectId
  )
    throw new Error('宗门身份已变化，请重新预览');
  const current = await readSectCombatProgress(membership.membershipId, tx);
  const revision = (current?.revision ?? 0) + 1;
  await tx
    .insert(sectCombatStates)
    .values({
      membershipId: membership.membershipId,
      revision,
      activePathId: progress.activePathId || null,
      meridianDepth: progress.meridianDepth,
    })
    .onConflictDoUpdate({
      target: sectCombatStates.membershipId,
      set: {
        revision,
        activePathId: progress.activePathId || null,
        meridianDepth: progress.meridianDepth,
      },
    });
  await tx
    .delete(sectMethodProgress)
    .where(eq(sectMethodProgress.membershipId, membership.membershipId));
  const methods = Object.entries(progress.methods).map(([methodId, level]) => ({
    membershipId: membership.membershipId,
    methodId,
    level,
  }));
  if (methods.length) await tx.insert(sectMethodProgress).values(methods);
  const existing = await tx
    .select()
    .from(sectMeridianLoadouts)
    .where(eq(sectMeridianLoadouts.membershipId, membership.membershipId));
  for (const loadout of progress.meridianLoadouts) {
    const old = existing.find((entry) => entry.pathId === loadout.pathId);
    const [stored] = await tx
      .insert(sectMeridianLoadouts)
      .values({
        membershipId: membership.membershipId,
        pathId: loadout.pathId,
        revision: (old?.revision ?? 0) + 1,
      })
      .onConflictDoUpdate({
        target: [
          sectMeridianLoadouts.membershipId,
          sectMeridianLoadouts.pathId,
        ],
        set: { revision: (old?.revision ?? 0) + 1 },
      })
      .returning({ id: sectMeridianLoadouts.id });
    await tx
      .delete(sectMeridianNodes)
      .where(eq(sectMeridianNodes.loadoutId, stored.id));
    const path = COMBAT_V6_SECT_DEFINITIONS[progress.sectId].paths.find(
      (entry) => entry.id === loadout.pathId,
    )!;
    if (loadout.nodeIds.length)
      await tx.insert(sectMeridianNodes).values(
        loadout.nodeIds.map((nodeId) => ({
          loadoutId: stored.id,
          nodeId,
          layer: path.nodes.find((node) => node.id === nodeId)!.layer,
        })),
      );
  }
}
