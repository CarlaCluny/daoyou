import { db } from '@server/lib/drizzle/db.js';
import { cultivators, inventoryItems } from '@server/lib/drizzle/schema.js';
import { SectPathSelectionRequestSchema } from '@daoyou/contracts/combat';
import { ManualActionSchema, type ManualAction } from '@daoyou/game-domain/manuals';
import type { NpcActionPlan, NpcActionResult, NpcIdentity } from '@daoyou/contracts/admin/npc-actors';
import { COMBAT_V6_SECT_DEFINITIONS } from '@daoyou/game-content/sects';
import { manualLearningSlot } from '@daoyou/game-rules/manuals/projection';
import { CHARACTER_MANUALS_V1 } from '@daoyou/game-content/manuals';
import { productionSectRuntime } from '@daoyou/game-rules/sect-organization/production';
import { findItemDefinition } from '@daoyou/game-content/items';
import { previewManualAction } from '@daoyou/game-rules/manuals';
import { REALM_STAGE_VALUES, REALM_VALUES } from '@daoyou/constants/realms';
import { and, asc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { hasActiveCombat } from '@server/combat/application/CombatOccupancy.js';
import { CombatV6BuildError, getSectCombatView, selectInitialSectPath } from '@server/combat/application/CombatV6BuildService.js';
import { mutateManuals, readManuals } from '@server/combat/application/CombatV6ManualService.js';
import { InventoryError, inventoryItemOf } from '@server/inventory/operations.js';
import { sectOrganizationFacade } from '@server/sects/organization/index.js';
import { executeSectJoinCommand } from '@server/sects/organization/SectMembershipCommand.js';
import { SectError } from '@server/sects/application/SectError.js';

/** Prepare the same sect membership/path required of every V6 combatant.
 * Choices only change the build, never battle outcomes or earned rewards. */
export async function planNpcBuildInitialization(
  actor: NpcIdentity,
): Promise<NpcActionPlan | null> {
  const [character] = await db
    .select()
    .from(cultivators)
    .where(
      and(
        eq(cultivators.id, actor.cultivatorId),
        eq(cultivators.userId, actor.userId),
        eq(cultivators.status, 'active'),
      ),
    )
    .limit(1);
  if (!character || (await hasActiveCombat(actor.cultivatorId))) return null;
  const build = await getSectCombatView(actor.cultivatorId, db);
  if (build.status === 'active') return null;
  if (!build.membershipId) {
    const definitions = sectOrganizationFacade
      .admission(db)
      .listAvailableDefinitions({
        playerRace: 'human',
        realm: z.enum(REALM_VALUES).parse(character.realm),
        stage: z.enum(REALM_STAGE_VALUES).parse(character.realm_stage),
      })
      .filter((definition) => definition.id in COMBAT_V6_SECT_DEFINITIONS);
    if (!definitions.length) return null;
    const definition =
      definitions[Math.floor(Math.random() * definitions.length)];
    return {
      kind: 'sect_join',
      summary: `拜入${definition.name}`,
      payload: { operation: 'join', sectId: definition.id },
    };
  }
  if (!build.paths.length) return null;
  const path = build.paths[Math.floor(Math.random() * build.paths.length)];
  return {
    kind: 'sect_join',
    summary: `研习${path.name}流派`,
    payload: {
      operation: 'path',
      membershipId: build.membershipId,
      expectedRevision: build.revision,
      activePathId: path.id,
    },
  };
}

export async function runNpcBuildInitialization(
  actor: NpcIdentity,
  plan: NpcActionPlan,
  actionId: string,
): Promise<NpcActionResult> {
  try {
    const build = await getSectCombatView(actor.cultivatorId, db);
    if (plan.payload.operation === 'join') {
      const { sectId } = z
        .object({ sectId: z.string().min(1).max(160) })
        .parse(plan.payload);
      if (build.membershipId) return { summary: '已有宗门，本次拜师跳过' };
      await executeSectJoinCommand({
        ...actor,
        sectId,
        source: 'sect_npc_join',
        idempotency: { key: actionId, fingerprint: sectId },
        runtime: productionSectRuntime,
        admission: (tx) => sectOrganizationFacade.admission(tx),
      });
      return { summary: '已按宗门规则完成拜师' };
    }
    const { membershipId } = z
      .object({ membershipId: z.uuid() })
      .parse(plan.payload);
    if (build.status === 'active' || build.membershipId !== membershipId)
      return { summary: '宗门或流派已变化，本次研习跳过' };
    const input = SectPathSelectionRequestSchema.parse({
      expectedRevision: plan.payload.expectedRevision,
      activePathId: plan.payload.activePathId,
    });
    await selectInitialSectPath(actor, input);
    return { summary: '已启用宗门流派，可参与历练与天骄榜' };
  } catch (error) {
    if (
      error instanceof SectError ||
      error instanceof CombatV6BuildError ||
      error instanceof InventoryError
    )
      return {
        summary: `暂缓宗门研习：${error.message}`,
        detail: { skipped: true },
      };
    throw error;
  }
}

/** Learn only legitimately owned V6 jades. No legacy skill generation or free grants. */
export async function planNpcManualLearning(
  actor: NpcIdentity,
): Promise<NpcActionPlan | null> {
  const view = await readManuals(actor.cultivatorId);
  if (!view.state || view.blockedReason) return null;
  const rows = await db
    .select()
    .from(inventoryItems)
    .where(
      and(
        eq(inventoryItems.cultivatorId, actor.cultivatorId),
        eq(inventoryItems.location, 'bag'),
      ),
    )
    .orderBy(asc(inventoryItems.createdAt), asc(inventoryItems.id))
    .limit(40);
  for (const row of rows) {
    const manualId = findItemDefinition(row.definitionId)?.manualId;
    const definition = manualId
      ? CHARACTER_MANUALS_V1.find((entry) => entry.id === manualId)
      : null;
    if (!definition) continue;
    const item = inventoryItemOf(row);
    const action: ManualAction = {
      action: view.state.learned.some((entry) => entry.manualId === manualId)
        ? 'unlock'
        : 'learn',
      expectedRevision: view.state.revision,
      slot: manualLearningSlot(definition),
      manualId: definition.id,
      item: { id: item.id, revision: item.revision },
    };
    if (
      previewManualAction(view.state, view.realm, action, view.resources, item)
        .ok
    )
      return {
        kind: 'cultivate',
        summary: `参悟${definition.name}玉简`,
        payload: { operation: 'manual', action },
      };
  }
  return null;
}

export async function runNpcManualLearning(
  actor: NpcIdentity,
  plan: NpcActionPlan,
): Promise<NpcActionResult> {
  const action = ManualActionSchema.parse(plan.payload.action);
  try {
    await mutateManuals(actor.cultivatorId, action);
    return {
      summary: action.action === 'learn' ? '已参悟功法玉简' : '已突破功法瓶颈',
    };
  } catch (error) {
    if (error instanceof InventoryError)
      return {
        summary: `功法条件已变化：${error.message}`,
        detail: { skipped: true },
      };
    throw error;
  }
}
