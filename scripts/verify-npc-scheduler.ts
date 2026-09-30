import { eq, sql } from 'drizzle-orm';
import assert from 'node:assert/strict';
assert.equal(process.env.NODE_ENV, 'test');
assert.equal(new URL(process.env.DATABASE_URL!).hostname, 'admin-test-db');
assert.equal(new URL(process.env.DATABASE_URL!).pathname, '/admin_ui_test');
assert.equal(new URL(process.env.REDIS_URL!).hostname, 'admin-test-redis');
const fixture = await Bun.file('output/admin-ui-fixtures.json').json();
assert.equal(fixture.testOnly, true);
process.env.ADMIN_USER_IDS = fixture.admin.userId;
process.env.ADMIN_EMAILS = fixture.admin.email;
const { db } = await import('../src/server/lib/drizzle/db');
const s = await import('../src/server/lib/drizzle/schema');
const { default: app } = await import('../src/server/app');
const { runNpcTickJob } =
  await import('../src/server/lib/services/npc/NpcScheduler');
const { getNpcDashboard } =
  await import('../src/server/lib/services/npc/NpcAdminService');
const { npcDay } = await import('../src/shared/contracts/npcActors');
const checks: string[] = [];
const pass = (s: string) => {
  checks.push(s);
  console.log('NPC_SCHEDULER_PASS', s);
};
const origin = fixture.origin;
async function api(
  method: string,
  path = '',
  body?: unknown,
  cookie = fixture.admin.cookie,
) {
  return app.request(origin + '/api/admin/npc-actors' + path, {
    method,
    headers: {
      origin,
      'content-type': 'application/json',
      ...(cookie ? { cookie } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
}
async function resetTick() {
  await db
    .update(s.npcWorldSettings)
    .set({ lastTickAt: null })
    .where(eq(s.npcWorldSettings.id, 'world'));
  await db.update(s.npcActors).set({ nextActionAt: new Date(0) });
}
try {
  for (const old of await db.select().from(s.npcActors)) await db.delete(s.cultivators).where(eq(s.cultivators.id, old.cultivatorId));
  assert.equal((await api('GET', '', undefined, '')).status, 401);
  assert.equal(
    (
      await api(
        'POST',
        '',
        { count: 1, requestId: crypto.randomUUID() },
        fixture.normal.cookie,
      )
    ).status,
    403,
  );
  pass('anonymous401 and normal403');
  const requestId = crypto.randomUUID();
  const res = await Promise.all([
    api('POST', '', { count: 2, requestId }),
    api('POST', '', { count: 2, requestId }),
  ]);
  assert.deepEqual(
    res.map((r) => r.status),
    [201, 201],
  );
  let data = await getNpcDashboard();
  assert.equal(data.actors.length, 2);
  assert.equal((await api('POST', '', { count: 3, requestId })).status, 409);
  pass('concurrent create has one durable receipt; conflicting replay409');
  const ids = data.actors.map((a) => a.cultivatorId);
  const rows = await db.select().from(s.npcActors);
  for (const row of rows) {
    const auth = await db.execute(
      sql`select id from better_auth."user" where id=${row.userId}`,
    );
    assert.equal(auth.rows.length, 0);
  }
  assert.ok(
    data.actors.every(
      (a) => !a.name.includes('NPC') && !a.name.includes('人机'),
    ),
  );
  pass('normal character names and no login accounts');
  assert.equal(
    (
      await api('PATCH', '/settings', {
        ...data.settings,
        enabled: true,
        explorationEnabled: false,
        rankingEnabled: false,
        auctionEnabled: false,
        secretRealmEnabled: false,
      })
    ).status,
    200,
  );
  assert.equal(
    (await api('PATCH', '/settings', { ...data.settings, enabled: true }))
      .status,
    409,
  );
  pass('settings version conflict409');
  await resetTick();
  const concurrent = await Promise.all([runNpcTickJob(), runNpcTickJob()]);
  const logs = await db.select().from(s.npcActionLogs);
  assert.equal(logs.length, 1);
  assert.equal(logs[0].status, 'completed');
  assert.equal(
    concurrent.reduce((n, x) => n + x.processed, 0),
    1,
  );
  await runNpcTickJob();
  assert.equal((await db.select().from(s.npcActionLogs)).length, 1);
  pass('concurrent workers and repeated same-minute tick dispatch only once');
  assert.equal(
    (await runNpcTickJob(new Date(Date.now() - 600_000))).processed,
    0,
  );
  pass('restart ignores old queued tick');
  data = await getNpcDashboard();
  let a = data.actors[0];
  assert.equal(
    (await api('PATCH', '/' + a.id, { enabled: false, version: a.version }))
      .status,
    200,
  );
  assert.equal(
    (await api('PATCH', '/' + a.id, { enabled: true, version: a.version }))
      .status,
    409,
  );
  pass('actor pause optimistic concurrency');
  // Simulate process loss AFTER reservation: no gameplay side effect is replayed.
  const victim = rows[1],
    actionId = crypto.randomUUID();
  await db
    .insert(s.npcActionLogs)
    .values({
      id: actionId,
      actorId: victim.id,
      kind: 'cultivate',
      plan: {
        kind: 'cultivate',
        summary: 'isolated crash fixture',
        payload: { operation: 'retreat', years: 1 },
      },
      status: 'running',
      summary: 'isolated crash fixture',
    });
  await db
    .update(s.npcActors)
    .set({
      currentActionId: actionId,
      leaseUntil: new Date(Date.now() - 1),
      actionsToday: 1,
      day: npcDay(new Date()),
    })
    .where(eq(s.npcActors.id, victim.id));
  const before = (
    await db
      .select()
      .from(s.cultivators)
      .where(eq(s.cultivators.id, victim.cultivatorId))
  )[0].age;
  await resetTick();
  await runNpcTickJob();
  const after = (
    await db
      .select()
      .from(s.cultivators)
      .where(eq(s.cultivators.id, victim.cultivatorId))
  )[0].age;
  a = (await getNpcDashboard()).actors.find((a) => a.id === victim.id)!;
  assert.equal(a.enabled, false);
  assert.ok(a.lastError?.includes('未确认'));
  assert.equal(before, after);
  assert.equal(
    (
      await db
        .select()
        .from(s.npcActionLogs)
        .where(eq(s.npcActionLogs.id, actionId))
    )[0].status,
    'interrupted',
  );
  pass('interrupted reservation pauses; cultivation never replayed');
  assert.equal(
    (await api('PATCH', '/' + a.id, { enabled: true, version: a.version }))
      .status,
    200,
  );
  await db
    .update(s.npcActors)
    .set({ actionsToday: 24, day: npcDay(new Date()) })
    .where(eq(s.npcActors.id, a.id));
  await db.update(s.npcActors).set({enabled:false});
  await db.update(s.npcActors).set({enabled:true}).where(eq(s.npcActors.id,a.id));
  const count = (await db.select().from(s.npcActionLogs)).length;
  await resetTick();
  await runNpcTickJob();
  assert.equal((await db.select().from(s.npcActionLogs)).length, count);
  pass('daily total budget enforced by durable reservation');
  data = await getNpcDashboard();
  await api('PATCH', '/settings', { ...data.settings, enabled: false });
  await db.update(s.npcActors).set({ actionsToday: 0 });
  await resetTick();
  assert.equal((await runNpcTickJob()).processed, 0);
  pass('global stop prevents dispatch');
  // At most20 kept actors, tested using normal creation only.
  assert.equal(
    (await api('POST', '', { count: 10, requestId: crypto.randomUUID() }))
      .status,
    201,
  );
  assert.equal(
    (await api('POST', '', { count: 8, requestId: crypto.randomUUID() }))
      .status,
    201,
  );
  assert.equal(
    (await api('POST', '', { count: 1, requestId: crypto.randomUUID() }))
      .status,
    400,
  );
  pass('20-character hard cap');
  await Bun.write(
    'output/npc-actors/scheduler-verification.json',
    JSON.stringify({ passed: true, checks, fixtures: ids }, null, 2),
  );
  console.log('NPC_SCHEDULER_ALL_PASS', checks.length);
  process.exit(0);
} catch (e) {
  console.error(e);
  await Bun.write(
    'output/npc-actors/scheduler-verification.json',
    JSON.stringify({ passed: false, checks, error: String(e) }, null, 2),
  );
  process.exit(1);
}
