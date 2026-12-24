import type { NpcServices } from '@server/npc/application/NpcServices.js';
import { db } from '@server/lib/drizzle/db.js';
import { cultivators } from '@server/lib/drizzle/schema.js';
import { npcActionLogs, npcActors, npcWorldSettings } from '@server/lib/drizzle/schema.js';
import { isRedisLockContention, withRedisLock, type RedisLeaseContext } from '@server/lib/redis/lock.js';
import { NpcActionPlanSchema, npcDay, NpcSettingsSchema, type NpcActionPlan, type NpcSettings } from '@daoyou/contracts/admin/npc-actors';
import { npcBudgetAllows, npcCommandIsFresh, npcCounters } from '@daoyou/contracts/admin/npc-policy';
import { and, asc, eq, isNull, lt, lte } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { ensureNpcSettings } from '@server/npc/application/NpcAdminService.js';
import { planNpcBuildInitialization } from '@server/npc/application/NpcBuildActions.js';
import { planNpcEconomyAction, planNpcRankingRecovery, runNpcEconomyAction } from '@server/npc/application/NpcEconomyActions.js';
import { planNpcGameplayAction, runNpcGameplayAction } from '@server/npc/application/NpcGameplayActions.js';

type Actor = typeof npcActors.$inferSelect;
const LEASE_MS = 10 * 60_000;
async function recoverInterrupted(now: Date) {
  await db.transaction(async (tx) => {
    const rows = await tx
      .select()
      .from(npcActors)
      .where(lt(npcActors.leaseUntil, now))
      .for('update');
    for (const row of rows) {
      if (!row.currentActionId) continue;
      const summary =
        '行动结果未确认，已暂停。请核对行动记录与角色资产后恢复；系统不会重放原行动。';
      await tx
        .update(npcActionLogs)
        .set({ status: 'interrupted', summary, finishedAt: now })
        .where(
          and(
            eq(npcActionLogs.id, row.currentActionId),
            eq(npcActionLogs.status, 'running'),
          ),
        );
      await tx
        .update(npcActors)
        .set({
          enabled: false,
          currentActionId: null,
          leaseUntil: null,
          lastError: summary,
          version: row.version + 1,
        })
        .where(eq(npcActors.id, row.id));
    }
  });
}
async function planAction(
  services: NpcServices,
  actor: Actor,
  settings: NpcSettings,
): Promise<NpcActionPlan | null> {
  const ongoing = await planNpcGameplayAction(services, actor, 'continue');
  if (ongoing) return ongoing;
  const rankingRecovery = await planNpcRankingRecovery(actor);
  if (rankingRecovery) return rankingRecovery;
  const mail = await planNpcEconomyAction(actor, 'mail');
  if (mail) return mail;
  const build = await planNpcBuildInitialization(actor);
  if (build) return build;
  if (settings.explorationEnabled) {
    const yieldPlan = await planNpcGameplayAction(services, actor, 'yield');
    if (yieldPlan) return yieldPlan;
  }
  const choices: Array<'cultivate' | 'secret_realm' | 'auction' | 'ranking'> = [
    'cultivate',
    'secret_realm',
    'auction',
    'ranking',
  ];
  const preferred =
    actor.personality === '勤修'
      ? 'cultivate'
      : actor.personality === '游历'
        ? 'secret_realm'
        : actor.personality === '争胜'
          ? 'ranking'
          : 'auction';
  // Personal preference changes ordering, never attributes, battle outcomes or rewards.
  choices.push(preferred, preferred);
  const first = choices[Math.floor(Math.random() * choices.length)];
  const order = [first, ...choices.filter((c) => c !== first)];
  const seen = new Set<string>();
  const counters = npcCounters(npcDay(new Date()), actor);
  for (const choice of order) {
    if (seen.has(choice)) continue;
    seen.add(choice);
    if (choice === 'secret_realm' && !settings.secretRealmEnabled) continue;
    if (
      (choice === 'auction' || choice === 'ranking') &&
      !npcBudgetAllows(settings, counters, choice)
    )
      continue;
    const plan =
      choice === 'auction' || choice === 'ranking'
        ? await planNpcEconomyAction(actor, choice)
        : await planNpcGameplayAction(services, actor, choice);
    if (plan) return plan;
  }
  return null;
}
async function finish(
  id: string,
  actionId: string,
  summary: string,
  failed: boolean,
  nextActionAt: Date,
) {
  await db.transaction(async (tx) => {
    const [actor] = await tx
      .select()
      .from(npcActors)
      .where(eq(npcActors.id, id))
      .for('update');
    if (!actor || actor.currentActionId !== actionId) return;
    await tx
      .update(npcActionLogs)
      .set({
        status: failed ? 'uncertain' : 'completed',
        summary: summary.slice(0, 500),
        finishedAt: new Date(),
      })
      .where(eq(npcActionLogs.id, actionId));
    await tx
      .update(npcActors)
      .set({
        currentActionId: null,
        leaseUntil: null,
        lastActionAt: new Date(),
        lastSummary: summary.slice(0, 500),
        nextActionAt,
        lastError: failed
          ? '执行结果未确认，已暂停；请核对记录和角色资产后恢复'
          : null,
        ...(failed ? { enabled: false, version: actor.version + 1 } : {}),
      })
      .where(eq(npcActors.id, id));
  });
}
async function tick(services: NpcServices, lease: RedisLeaseContext) {
  const now = new Date();
  await recoverInterrupted(now);
  const settings = await db.transaction(async (tx) => {
    await ensureNpcSettings(tx);
    const [row] = await tx
      .select()
      .from(npcWorldSettings)
      .where(eq(npcWorldSettings.id, 'world'))
      .for('update');
    const config = NpcSettingsSchema.parse(row.config);
    if (
      !config.enabled ||
      (row.lastTickAt && now.getTime() - row.lastTickAt.getTime() < 60_000)
    )
      return null;
    await tx
      .update(npcWorldSettings)
      .set({ lastTickAt: now })
      .where(eq(npcWorldSettings.id, 'world'));
    return config;
  });
  if (!settings) return { success: true, processed: 0, skipped: true };
  const [actor] = await db
    .select({ actor: npcActors })
    .from(npcActors)
    .innerJoin(cultivators, eq(cultivators.id, npcActors.cultivatorId))
    .where(
      and(
        eq(npcActors.enabled, true),
        eq(cultivators.status, 'active'),
        isNull(npcActors.currentActionId),
        lte(npcActors.nextActionAt, now),
      ),
    )
    .orderBy(asc(npcActors.nextActionAt), asc(npcActors.id))
    .limit(1);
  if (!actor) return { success: true, processed: 0, skipped: true };
  const current = actor.actor,
    day = npcDay(now);
  const next = new Date(
    now.getTime() +
      settings.intervalMinutes * 60_000 * (0.85 + Math.random() * 0.3),
  );
  if (npcCounters(day, current).actionsToday >= settings.actionsPerDay) {
    await db
      .update(npcActors)
      .set({ nextActionAt: next, lastSummary: '今日自动行动已达上限，休整中' })
      .where(
        and(
          eq(npcActors.id, current.id),
          eq(npcActors.version, current.version),
          isNull(npcActors.currentActionId),
        ),
      );
    return { success: true, processed: 0, skipped: true };
  }
  let plan: NpcActionPlan | null;
  try {
    plan = await planAction(services, current, settings);
  } catch (error) {
    // Planning reads only: no business dispatch has occurred. Back off, do not retry in this tick.
    console.warn('[npc] planning failed', { actorId: current.id, error });
    await db
      .update(npcActors)
      .set({ nextActionAt: next, lastError: '暂时无法读取游戏状态，稍后重试' })
      .where(
        and(
          eq(npcActors.id, current.id),
          eq(npcActors.version, current.version),
          isNull(npcActors.currentActionId),
        ),
      );
    return { success: true, processed: 0, skipped: true };
  }
  if (!plan || plan.kind === 'realm_wait') {
    await db
      .update(npcActors)
      .set({
        nextActionAt: next,
        lastSummary:
          plan?.summary ?? '当前暂无可执行行动，等待灵气或修行条件恢复',
        lastError: null,
      })
      .where(
        and(
          eq(npcActors.id, current.id),
          eq(npcActors.version, current.version),
          isNull(npcActors.currentActionId),
        ),
      );
    return { success: true, processed: 0, skipped: true };
  }
  const immutable = NpcActionPlanSchema.parse(plan),
    actionId = randomUUID();
  lease.assertHeld();
  const reserved = await db.transaction(async (tx) => {
    // Lock settings before actor consistently with administrative settings writes.
    const [setting] = await tx
      .select()
      .from(npcWorldSettings)
      .where(eq(npcWorldSettings.id, 'world'))
      .for('share');
    const [row] = await tx
      .select()
      .from(npcActors)
      .where(eq(npcActors.id, current.id))
      .for('update');
    if (
      !row ||
      !row.enabled ||
      row.currentActionId ||
      row.version !== current.version
    )
      return false;
    const counters = npcCounters(npcDay(new Date()), row),
      fresh = NpcSettingsSchema.parse(setting.config);
    if (!npcBudgetAllows(fresh, counters, immutable.kind)) return false;
    lease.assertHeld();
    await tx.insert(npcActionLogs).values({
      id: actionId,
      actorId: row.id,
      kind: immutable.kind,
      plan: immutable,
      status: 'running',
      summary: immutable.summary,
    });
    await tx
      .update(npcActors)
      .set({
        day: npcDay(new Date()),
        ...counters,
        actionsToday: counters.actionsToday + 1,
        listingsToday:
          counters.listingsToday + (immutable.kind === 'auction' ? 1 : 0),
        rankingsToday:
          counters.rankingsToday + (immutable.kind === 'ranking' ? 1 : 0),
        currentActionId: actionId,
        leaseUntil: new Date(Date.now() + LEASE_MS),
        nextActionAt: next,
      })
      .where(eq(npcActors.id, row.id));
    return true;
  });
  if (!reserved) return { success: true, processed: 0, skipped: true };
  try {
    lease.assertHeld();
    const result = ['mail', 'auction', 'ranking', 'ranking_recover'].includes(
      immutable.kind,
    )
      ? await runNpcEconomyAction(services, current, immutable, actionId)
      : await runNpcGameplayAction(services, current, immutable, actionId);
    await finish(current.id, actionId, result.summary, false, next);
  } catch (error) {
    console.error('[npc] action result uncertain', {
      actorId: current.id,
      actionId,
      kind: immutable.kind,
      error,
    });
    await finish(
      current.id,
      actionId,
      '行动执行出现异常，结果待核对。已暂停自动行动。',
      true,
      next,
    );
  }
  // Keep bounded history without removing running or uncertain actions.
  await db
    .delete(npcActionLogs)
    .where(
      and(
        eq(npcActionLogs.status, 'completed'),
        lt(npcActionLogs.createdAt, new Date(Date.now() - 30 * 86400_000)),
      ),
    );
  return { success: true, processed: 1, skipped: false };
}
export async function runNpcTickJob(
  services: NpcServices,
  requestedAt = new Date(),
) {
  if (!npcCommandIsFresh(requestedAt, new Date()))
    return {
      success: true,
      processed: 0,
      skipped: true,
      reason: 'expired_schedule',
    };
  try {
    return await withRedisLock(
      {
        key: 'lock:cron:npc-tick',
        context: 'npc-tick',
        timeoutMs: 60_000,
        retries: 0,
      },
      (lease) => tick(services, lease),
    );
  } catch (error) {
    if (isRedisLockContention(error))
      return { success: true, processed: 0, skipped: true, reason: 'running' };
    throw error;
  }
}
