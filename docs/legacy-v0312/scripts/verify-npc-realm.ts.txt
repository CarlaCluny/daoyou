/**
 * Full Tianling NPC-adapter acceptance, fictional isolated actors only.
 * Battles, outcomes, defeated rounds and rewards are never mocked or edited.
 * EnemyGenerator fixtures cover the battle pipeline, not a newborn NPC win rate.
 */
import { eq } from 'drizzle-orm';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import type { DungeonState } from '../src/server/lib/dungeon/types';
import type {
  NpcActionPlan,
  NpcIdentity,
} from '../src/shared/contracts/npcActors';
import type { Cultivator } from '../src/shared/types/cultivator';

assert.equal(process.env.NODE_ENV, 'test');
const database = new URL(process.env.DATABASE_URL ?? '');
assert.equal(database.hostname, 'admin-test-db');
assert.equal(database.pathname, '/admin_ui_test');
assert.equal(new URL(process.env.REDIS_URL ?? '').hostname, 'admin-test-redis');
for (const value of (process.env.NATS_SERVERS ?? '').split(','))
  assert.equal(new URL(value).hostname, 'admin-test-nats');
for (const key of ['SMTP_HOST', 'SMTP_USER', 'SMTP_PASS', 'MAIL_FROM'])
  delete process.env[key];

const { db } = await import('../src/server/lib/drizzle/db');
const schema = await import('../src/server/lib/drizzle/schema');
const { authUsers } = await import('../src/server/lib/auth/schema');
const { redis } = await import('../src/server/lib/redis');
const { EnemyGenerator } = await import('../src/shared/engine/enemyGenerator');
const { createCultivator } =
  await import('../src/server/lib/services/cultivator/CultivatorProfileRepository');
const { dungeonService } = await import('../src/server/lib/dungeon/service_v2');
const { executeDungeonCommand } =
  await import('../src/server/lib/services/DungeonApplicationService');
const { getSecretRealmMatcher } =
  await import('../src/server/lib/services/SecretRealmMatcher');
const matcher = getSecretRealmMatcher(
  new URL('../dist/secret-realm-matcher.js', import.meta.url),
);
const { planNpcGameplayAction, runNpcGameplayAction } =
  await import('../src/server/lib/services/npc/NpcGameplayActions');

const checks: string[] = [];
const actors: NpcIdentity[] = [];
const runs: Array<{
  fixture: string;
  fixtureKind: string;
  runId?: string;
  steps: Array<Record<string, unknown>>;
  battles: Array<{
    round: number;
    enemy: string;
    won: boolean;
    battleId: string;
  }>;
  outcome?: 'cleared' | 'defeated';
  rewardQuantity?: number;
  elapsedMs?: number;
}> = [];
const pass = (check: string) => {
  checks.push(check);
  console.log('NPC_REALM_PASS', check);
};
function requirePlan(plan: NpcActionPlan | null, kind?: string): NpcActionPlan {
  assert.ok(plan, 'Expected a planned NPC action');
  if (kind) assert.equal(plan.kind, kind);
  return plan;
}
async function fixture(
  kind: 'ordinary' | 'generated',
  seed: string,
): Promise<NpcIdentity> {
  const userId = randomUUID();
  const name = kind === 'ordinary' ? '隔离修行道友' : '隔离战斗道友';
  await db.insert(authUsers).values({
    id: userId,
    name,
    email: `npc-realm-${userId}@example.invalid`,
    emailVerified: true,
    createdAt: new Date(),
    updatedAt: new Date(),
  });
  const ordinary: Cultivator = {
    name,
    gender: '男',
    realm: '炼气',
    realm_stage: '初期',
    age: 18,
    lifespan: 120,
    attributes: {
      vitality: 10,
      strength: 10,
      spirit: 10,
      endurance: 10,
      speed: 10,
      willpower: 10,
    },
    spiritual_roots: [],
    pre_heaven_fates: [],
    cultivations: [],
    skills: [],
    inventory: { artifacts: [], consumables: [], materials: [] },
    equipped: { weapon: null, armor: null, accessory: null },
    spirit_stones: 1000,
  };
  const model =
    kind === 'ordinary'
      ? ordinary
      : new EnemyGenerator().buildDraft({
          realm: '炼气',
          realmStage: '初期',
          race: '人族',
          difficulty: 35,
          variantSeed: seed,
          name,
        }).cultivator;
  const result = await createCultivator(userId, model);
  const actor = { userId, cultivatorId: result.id };
  actors.push(actor);
  // Fixture resources only, before any run. Never edit battle outcomes or progress.
  await db
    .update(schema.cultivators)
    .set({
      qi: 200,
      qiLastRefreshedAt: new Date(),
      spirit_stones: 1000,
      last_yield_at: new Date(Date.now() - 4 * 60 * 60 * 1000),
    })
    .where(eq(schema.cultivators.id, actor.cultivatorId));
  return actor;
}
async function pills(actor: NpcIdentity) {
  const rows = await db
    .select()
    .from(schema.consumables)
    .where(eq(schema.consumables.cultivatorId, actor.cultivatorId));
  return rows
    .filter((row) => row.name === '天灵丹')
    .reduce((sum, row) => sum + row.quantity, 0);
}
async function persisted(runId: string) {
  const [row] = await db
    .select()
    .from(schema.dungeonRuns)
    .where(eq(schema.dungeonRuns.id, runId));
  assert.ok(row, 'Dungeon run must be persisted');
  return { row, state: row.runState as DungeonState };
}
async function play(actor: NpcIdentity, label: string, fixtureKind: string) {
  const report: (typeof runs)[number] = {
    fixture: label,
    fixtureKind,
    steps: [],
    battles: [],
  };
  runs.push(report);
  const startTime = Date.now();
  let entry = requirePlan(await planNpcGameplayAction(actor, 'secret_realm'));
  if (entry.kind === 'rest') {
    await runNpcGameplayAction(actor, entry);
    entry = requirePlan(await planNpcGameplayAction(actor, 'secret_realm'));
  }
  assert.equal(entry.kind, 'realm_start');
  assert.equal(await pills(actor), 0);
  await runNpcGameplayAction(actor, entry);
  let state = await dungeonService.getState(actor.cultivatorId);
  assert.ok(state?.runId);
  const runId = state.runId;
  report.runId = runId;
  assert.equal(state.secretRealm?.encounters.length, 3);
  assert.deepEqual(state.secretRealm?.defeatedRounds, []);
  assert.equal(await pills(actor), 0);
  assert.equal(await planNpcGameplayAction(actor, 'cultivate'), null);
  assert.equal(await planNpcGameplayAction(actor, 'yield'), null);
  await assert.rejects(
    executeDungeonCommand({ ...actor, command: { kind: 'looting-continue' } }),
  );
  assert.equal(await pills(actor), 0);
  const initialSecretRealm = structuredClone(state.secretRealm);
  await redis.del(`dungeon:active:${actor.cultivatorId}`);
  state = await dungeonService.getState(actor.cultivatorId);
  assert.equal(state?.runId, runId);
  assert.deepEqual(state?.secretRealm, initialSecretRealm);
  pass(`${label}：真实入场保存三关匹配，未战斗不可领奖，清缓存可恢复`);

  let lastPlan: NpcActionPlan | null = null;
  let finished = false;
  for (let step = 0; step < 20; step++) {
    const recordBefore = await persisted(runId);
    if (recordBefore.row.endedAt) {
      finished = true;
      break;
    }
    const plan = requirePlan(await planNpcGameplayAction(actor, 'continue'));
    lastPlan = plan;
    const before = await dungeonService.getState(actor.cultivatorId);
    assert.ok(before);
    let enemy = '';
    if (plan.kind === 'realm_battle') {
      assert.equal(typeof plan.payload.battleId, 'string');
      enemy = (
        await dungeonService.probeBattleEnemy(
          actor.cultivatorId,
          plan.payload.battleId as string,
        )
      ).name;
    }
    const result = await runNpcGameplayAction(actor, plan);
    const recordAfter = await persisted(runId);
    const after = recordAfter.state;
    const defeated = after.secretRealm?.defeatedRounds ?? [];
    const quantity = await pills(actor);
    report.steps.push({
      action: plan.kind,
      round: before.currentRound,
      fromStatus: before.status,
      toStatus: recordAfter.row.status,
      summary: result.summary,
      defeatedRounds: [...defeated],
      rewardQuantity: quantity,
    });
    if (plan.kind === 'realm_battle') {
      assert.equal(
        typeof result.detail?.won,
        'boolean',
        'Adapter must return the actual battle result',
      );
      const won = result.detail!.won as boolean;
      report.battles.push({
        round: before.currentRound,
        enemy,
        won,
        battleId: plan.payload.battleId as string,
      });
      assert.equal(defeated.includes(before.currentRound), won);
      if (!won)
        assert.ok(
          recordAfter.row.endedAt,
          'A real defeat must finish settlement',
        );
      console.log(
        'NPC_REALM_BATTLE',
        JSON.stringify({
          fixture: label,
          round: before.currentRound,
          enemy,
          won,
        }),
      );
    }
    if (defeated.length < 3 || !recordAfter.row.endedAt)
      assert.equal(
        quantity,
        0,
        'Only three actual wins plus completed settlement can award the pill',
      );
    if (recordAfter.row.endedAt) {
      finished = true;
      break;
    }
    if (plan.kind === 'realm_wait') await Bun.sleep(100);
  }
  assert.ok(finished, 'NPC adapter must finish within 20 actions');
  const final = await persisted(runId);
  assert.equal(final.row.status, 'FINISHED');
  const cleared = [1, 2, 3].every((round) =>
    final.state.secretRealm?.defeatedRounds.includes(round),
  );
  const quantity = await pills(actor);
  assert.equal(quantity, cleared ? 1 : 0);
  assert.ok(report.battles.length > 0, 'Must execute at least one real battle');
  report.outcome = cleared ? 'cleared' : 'defeated';
  report.rewardQuantity = quantity;
  if (cleared)
    assert.deepEqual(
      report.battles.map((battle) => battle.round),
      [1, 2, 3],
    );
  else assert.ok(report.battles.some((battle) => !battle.won));

  assert.ok(lastPlan);
  await runNpcGameplayAction(actor, lastPlan);
  assert.equal(await pills(actor), quantity);
  await assert.rejects(
    executeDungeonCommand({ ...actor, command: { kind: 'looting-continue' } }),
  );
  assert.equal(await pills(actor), quantity);
  assert.equal(await planNpcGameplayAction(actor, 'continue'), null);
  assert.equal(await planNpcGameplayAction(actor, 'secret_realm'), null);
  pass(
    `${label}：${cleared ? '守卫与首领三战胜利后奖励一次' : '真实战败正常结束且无通关奖励'}，旧行动不可重复领奖，同日不可重入`,
  );

  const other = requirePlan(
    await planNpcGameplayAction(actor, 'yield'),
    'yield',
  );
  const result = await runNpcGameplayAction(actor, other);
  assert.equal(typeof result.detail?.spiritStones, 'number');
  const [updated] = await db
    .select()
    .from(schema.cultivators)
    .where(eq(schema.cultivators.id, actor.cultivatorId));
  assert.ok(
    updated.last_yield_at &&
      Date.now() - updated.last_yield_at.getTime() < 60_000,
  );
  pass(`${label}：秘境结束后可继续执行真实云游领取`);
  report.elapsedMs = Date.now() - startTime;
  return cleared;
}

const [previous] = await db
  .select()
  .from(schema.secretRealms)
  .where(eq(schema.secretRealms.id, 'tianling'));
let passed = false;
let failure: string | undefined;
try {
  for (let i = 0; i < 300 && matcher.health() !== 'up'; i++)
    await Bun.sleep(100);
  assert.equal(matcher.health(), 'up');
  pass('使用已构建的独立匹配 worker，隔离数据库、Redis、NATS 地址校验通过');
  await db
    .insert(schema.secretRealms)
    .values({ id: 'tianling', enabled: true, rewards: null })
    .onConflictDoUpdate({
      target: schema.secretRealms.id,
      set: { enabled: true, rewards: null },
    });
  let cleared = await play(
    await fixture('ordinary', 'ordinary'),
    '普通弱角色',
    '10 attributes, no techniques/equipment',
  );
  if (!cleared)
    cleared = await play(
      await fixture('generated', 'native-test-player'),
      '规则生成战斗角色一',
      'EnemyGenerator difficulty=35 seed=native-test-player',
    );
  if (!cleared)
    cleared = await play(
      await fixture('generated', 'realm-reward-check'),
      '规则生成战斗角色二',
      'EnemyGenerator difficulty=35 seed=realm-reward-check',
    );
  assert.ok(
    cleared,
    'No fixture reached an actual three-battle clear; report partial, never fabricate a win',
  );
  pass('至少一个规则生成或普通角色经两场守卫与一场首领真实战斗完成奖励全流程');
  passed = true;
} catch (error) {
  failure = error instanceof Error ? error.message : String(error);
  console.error('NPC_REALM_FAILURE', failure);
} finally {
  matcher.close();
  for (const actor of actors) {
    const state = await dungeonService.getState(actor.cultivatorId);
    if (state?.activeBattleId)
      await redis.del(`dungeon:battle:${state.activeBattleId}`);
    await redis.del(`dungeon:active:${actor.cultivatorId}`);
    await db
      .delete(schema.cultivators)
      .where(eq(schema.cultivators.id, actor.cultivatorId));
    await db.delete(authUsers).where(eq(authUsers.id, actor.userId));
  }
  if (previous)
    await db
      .update(schema.secretRealms)
      .set({
        enabled: previous.enabled,
        rewards: previous.rewards,
        updatedAt: previous.updatedAt,
        updatedBy: previous.updatedBy,
      })
      .where(eq(schema.secretRealms.id, 'tianling'));
  else
    await db
      .delete(schema.secretRealms)
      .where(eq(schema.secretRealms.id, 'tianling'));
  await writeFile(
    'output/npc-actors/realm-verification.json',
    JSON.stringify(
      {
        passed,
        checks,
        checkCount: checks.length,
        runs,
        failure,
        recordedAt: new Date().toISOString(),
        isolated: true,
        script: 'scripts/verify-npc-realm.ts',
        fixturePolicy:
          "Only this script's fictional characters; no npcActors table, production data or parent fixtures modified",
        interpretation:
          'Real battle outcomes are sampled, not a win-rate guarantee for new NPCs. Generated battle fixtures validate the full pipeline.',
      },
      null,
      2,
    ) + '\n',
  );
  console.log(
    'NPC_REALM_VERIFIED',
    JSON.stringify({
      passed,
      checks: checks.length,
      battles: runs.reduce((sum, run) => sum + run.battles.length, 0),
      outcomes: runs.map((run) => run.outcome),
    }),
  );
}
process.exit(passed ? 0 : 1);
