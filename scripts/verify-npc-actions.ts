/**
 * Reproducible runtime verification using fictional fixtures and the real
 * PostgreSQL/Redis/NATS services. Refuses production endpoints.
 */
import { and, eq, sql } from 'drizzle-orm';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type {
  NpcActionPlan,
  NpcIdentity,
} from '../src/shared/contracts/npcActors';
import type { RealmType } from '../src/shared/types/constants';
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
const { isRedisLockContention } = await import('../src/server/lib/redis/lock');
const { getRankingList, removeFromRanking } =
  await import('../src/server/lib/redis/rankings');
const { ensureMessageTopology } =
  await import('../src/server/lib/mq/natsTopology');
const { executeDomainEvent } =
  await import('../src/server/lib/mq/DomainEventExecutor');
const { parseDomainEventEnvelope, isDomainEventType } =
  await import('../src/shared/contracts/domainEvents');
const { executeCultivatorCreationCommand } =
  await import('../src/server/lib/services/CultivatorCreationApplicationService');
const { playerCommandExecutor } =
  await import('../src/server/lib/services/CommandExecutors');
const { executeAuctionListCommand, buyAuctionListing, cancelAuctionListing } =
  await import('../src/server/lib/services/AuctionApplicationService');
const { planNpcEconomyAction, runNpcEconomyAction } =
  await import('../src/server/lib/services/npc/NpcEconomyActions');
const { planNpcGameplayAction, runNpcGameplayAction } =
  await import('../src/server/lib/services/npc/NpcGameplayActions');
const { generateYieldRewardAttachments, projectYieldReward } =
  await import('../src/server/lib/services/YieldDomainEventProjector');
const { getOnlineUsersSnapshot } =
  await import('../src/server/lib/services/onlinePresenceService');

const createdActors: NpcIdentity[] = [];
const checks: string[] = [];
function pass(name: string) {
  checks.push(name);
  console.log('PASS', name);
}
function requiredPlan(plan: NpcActionPlan | null, kind: string): NpcActionPlan {
  assert.ok(plan, `Expected ${kind} plan`);
  assert.equal(plan.kind, kind);
  return plan;
}
function requiredString(value: unknown): string {
  assert.equal(typeof value, 'string');
  return value as string;
}
async function createActor(
  name: string,
  stat = 10,
  realm: RealmType = '炼气',
): Promise<NpcIdentity> {
  const userId = randomUUID();
  await db.insert(authUsers).values({
    id: userId,
    name,
    email: `npc-check-${userId}@example.invalid`,
    emailVerified: true,
    createdAt: new Date(),
    updatedAt: new Date(),
  });
  const body: Cultivator = {
    name,
    gender: '男',
    realm,
    realm_stage: '初期',
    age: 18,
    lifespan: 120,
    attributes: {
      vitality: stat,
      strength: stat,
      spirit: stat,
      endurance: stat,
      speed: stat,
      willpower: stat,
    },
    spiritual_roots: [],
    pre_heaven_fates: [],
    cultivations: [],
    skills: [],
    inventory: { artifacts: [], consumables: [], materials: [] },
    equipped: { weapon: null, armor: null, accessory: null },
    spirit_stones: 100_000,
  };
  const result = await db.transaction((tx) =>
    executeCultivatorCreationCommand(userId, body, tx),
  );
  const actor = { userId, cultivatorId: result.cultivatorId };
  createdActors.push(actor);
  return actor;
}
async function balance(actor: NpcIdentity) {
  const [row] = await db
    .select()
    .from(schema.cultivators)
    .where(eq(schema.cultivators.id, actor.cultivatorId));
  assert.ok(row);
  return row;
}
async function material(
  actor: NpcIdentity,
  overrides: Partial<typeof schema.materials.$inferInsert> = {},
) {
  const [row] = await db
    .insert(schema.materials)
    .values({
      cultivatorId: actor.cultivatorId,
      name: '隔离验收灵药',
      type: 'herb',
      rank: '玄品',
      quantity: 5,
      ...overrides,
    })
    .returning();
  return row;
}
async function quantity(id: string) {
  const [row] = await db
    .select({ quantity: schema.materials.quantity })
    .from(schema.materials)
    .where(eq(schema.materials.id, id));
  return row?.quantity ?? 0;
}
async function listings(actor: NpcIdentity) {
  return db
    .select()
    .from(schema.auctionListings)
    .where(eq(schema.auctionListings.sellerId, actor.cultivatorId));
}
async function claimPending(actor: NpcIdentity) {
  for (let index = 0; index < 10; index++) {
    const plan = await planNpcEconomyAction(actor, 'mail');
    if (!plan) return;
    const result = await runNpcEconomyAction(actor, plan, randomUUID());
    assert.notEqual(result.detail?.skipped, true);
  }
  assert.fail('Unexpected unbounded fixture mailbox');
}

await ensureMessageTopology();
const onlineBefore = await getOnlineUsersSnapshot();

try {
  const seller = await createActor('隔离寄售修士');
  const buyer = await createActor('隔离买方修士');
  await claimPending(seller);
  await claimPending(buyer);
  await material(seller, { name: '低品不寄售', rank: '凡品' });
  await material(seller, { name: '典籍留存', type: 'gongfa_manual' });
  await material(seller, { name: '待鉴定留存', details: { mystery: {} } });
  assert.equal(await planNpcEconomyAction(seller, 'auction'), null);
  pass('低品、典籍和待鉴定材料不寄售');

  const stack = await material(seller);
  const first = requiredPlan(
    await planNpcEconomyAction(seller, 'auction'),
    'auction',
  );
  assert.equal(first.payload.itemId, stack.id);
  assert.equal(first.payload.quantity, 3);
  assert.ok(
    Number(first.payload.price) >= 1000 && Number(first.payload.price) <= 1099,
  );
  const actionId = randomUUID();
  const firstResult = await runNpcEconomyAction(seller, first, actionId);
  const listingId = requiredString(firstResult.detail?.listingId);
  assert.notEqual(listingId, stack.id);
  assert.equal((await listings(seller))[0]?.id, listingId);
  assert.equal(await quantity(stack.id), 2);
  const replay = await runNpcEconomyAction(seller, first, actionId);
  assert.equal(replay.detail?.listingId, listingId);
  assert.equal(await quantity(stack.id), 2);
  assert.equal((await listings(seller)).length, 1);
  const receipts = await db
    .select()
    .from(schema.playerMutationRequests)
    .where(
      and(
        eq(schema.playerMutationRequests.cultivatorId, seller.cultivatorId),
        eq(schema.playerMutationRequests.source, 'npc_auction_list'),
        eq(schema.playerMutationRequests.requestId, `npc-action:${actionId}`),
      ),
    );
  assert.equal(receipts.length, 1);
  pass('真实扣库存、真实货单ID、同一行动重放不重复寄售');

  const second = requiredPlan(
    await planNpcEconomyAction(seller, 'auction'),
    'auction',
  );
  assert.equal(second.payload.quantity, 1);
  const secondActionId = randomUUID();
  const concurrent = await Promise.allSettled([
    runNpcEconomyAction(seller, second, secondActionId),
    runNpcEconomyAction(seller, second, secondActionId),
  ]);
  assert.ok(concurrent.some((entry) => entry.status === 'fulfilled'));
  for (const entry of concurrent)
    if (entry.status === 'rejected')
      assert.ok(isRedisLockContention(entry.reason));
  const secondResult = await runNpcEconomyAction(
    seller,
    second,
    secondActionId,
  );
  const secondListingId = requiredString(secondResult.detail?.listingId);
  assert.equal(await quantity(stack.id), 1);
  assert.equal((await listings(seller)).length, 2);
  assert.equal(await planNpcEconomyAction(seller, 'auction'), null);
  pass('并发重复行动只成交一次，堆叠留一，最多两份活跃寄售');

  await assert.rejects(
    runNpcEconomyAction(
      { ...seller, userId: buyer.userId },
      first,
      randomUUID(),
    ),
    /无权限/,
  );
  await assert.rejects(
    runNpcEconomyAction(
      seller,
      {
        kind: 'auction',
        summary: 'invalid',
        payload: { ...first.payload, quantity: 0 },
      },
      randomUUID(),
    ),
  );
  assert.equal(await quantity(stack.id), 1);
  pass('跨账号身份与非法数量被拒绝');

  const rollbackItem = await material(seller, {
    name: '隔离回滚材料',
    quantity: 4,
  });
  const beforeRollbackListings = (await listings(seller)).length;
  await assert.rejects(
    playerCommandExecutor.executeWithLock({
      ...seller,
      source: 'npc_test_rollback',
      command: async (tx) => {
        await executeAuctionListCommand({
          ...seller,
          cultivatorName: '隔离寄售修士',
          itemType: 'material',
          itemId: rollbackItem.id,
          quantity: 2,
          price: 1000,
          visibility: 'public',
          tx,
        });
        throw new Error('intentional isolated rollback');
      },
    }),
    /intentional isolated rollback/,
  );
  assert.equal(await quantity(rollbackItem.id), 4);
  assert.equal((await listings(seller)).length, beforeRollbackListings);
  pass('寄售后事务失败完整回滚库存和货单');

  const beforeSeller = (await balance(seller)).spirit_stones;
  const beforeBuyer = (await balance(buyer)).spirit_stones;
  const gross = Number(first.payload.price) * 3;
  await buyAuctionListing({
    actor: buyer,
    listingId,
    quantity: 3,
    requestId: randomUUID(),
  });
  assert.equal((await balance(buyer)).spirit_stones, beforeBuyer - gross);
  assert.equal((await balance(seller)).spirit_stones, beforeSeller);
  await claimPending(seller);
  await claimPending(buyer);
  assert.equal(
    (await balance(seller)).spirit_stones,
    beforeSeller + gross - Math.floor(gross * 0.03),
  );
  const buyerMaterials = await db
    .select()
    .from(schema.materials)
    .where(eq(schema.materials.cultivatorId, buyer.cultivatorId));
  assert.equal(
    buyerMaterials.reduce((sum, row) => sum + row.quantity, 0),
    3,
  );
  pass('真实买方支付、阶梯税、双方邮件交割与自动领取');

  const beforeReturn = await quantity(stack.id);
  await cancelAuctionListing({ actor: seller, listingId: secondListingId });
  await claimPending(seller);
  const restored = await db
    .select()
    .from(schema.materials)
    .where(
      and(
        eq(schema.materials.cultivatorId, seller.cultivatorId),
        eq(schema.materials.name, stack.name),
      ),
    );
  assert.equal(
    restored.reduce((sum, row) => sum + row.quantity, 0),
    beforeReturn + 1,
  );
  pass('取消寄售通过邮件返还剩余材料');

  const uniqueSeller = await createActor('隔离单件修士');
  const unique = await material(uniqueSeller, {
    name: '独份玄铁',
    type: 'ore',
    quantity: 1,
  });
  const uniquePlan = requiredPlan(
    await planNpcEconomyAction(uniqueSeller, 'auction'),
    'auction',
  );
  assert.equal(uniquePlan.payload.quantity, 1);
  await runNpcEconomyAction(uniqueSeller, uniquePlan, randomUUID());
  assert.equal(await quantity(unique.id), 0);
  pass('单件真实掉落可以寄售');

  assert.equal(
    (await getRankingList('渡劫')).length,
    0,
    'Use fresh isolated ranking fixtures',
  );
  const weak = await createActor('隔离守榜修士', 10, '渡劫');
  const strong = await createActor('隔离挑战修士', 80, '渡劫');
  const direct = requiredPlan(
    await planNpcEconomyAction(weak, 'ranking'),
    'ranking',
  );
  assert.equal(direct.payload.targetId, null);
  const directResult = await runNpcEconomyAction(weak, direct, randomUUID());
  assert.equal(directResult.detail?.rank, 1);
  const challenge = requiredPlan(
    await planNpcEconomyAction(strong, 'ranking'),
    'ranking',
  );
  assert.equal(challenge.payload.targetId, weak.cultivatorId);
  const fought = await runNpcEconomyAction(strong, challenge, randomUUID());
  assert.equal(fought.detail?.isWin, true);
  assert.equal(fought.detail?.rank, 1);
  assert.equal(fought.detail?.remainingChallenges, 9);
  const battleRows = await db
    .select()
    .from(schema.battleRecordsV3)
    .where(eq(schema.battleRecordsV3.cultivatorId, strong.cultivatorId));
  assert.equal(battleRows.length, 1);
  const board = await getRankingList('渡劫');
  assert.equal(board[0]?.id, strong.cultivatorId);
  assert.equal(board[1]?.id, weak.cultivatorId);
  assert.equal(await planNpcEconomyAction(strong, 'ranking'), null);
  pass('空榜按规则入榜、真实V5挑战胜利提升名次并持久化战绩');

  const loser = await createActor('隔离落败修士', 1, '渡劫');
  const loss = requiredPlan(
    await planNpcEconomyAction(loser, 'ranking'),
    'ranking',
  );
  const lossResult = await runNpcEconomyAction(loser, loss, randomUUID());
  assert.equal(lossResult.detail?.isWin, false);
  assert.equal(lossResult.detail?.rank, 3);
  const today = new Date();
  const day = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
  await redis.set(
    `golden_rank:daily_challenges:${loser.cultivatorId}:${day}`,
    '10',
    'EX',
    120,
  );
  assert.equal(await planNpcEconomyAction(loser, 'ranking'), null);
  pass('真实挑战允许战败，空位榜尾入榜，每日挑战上限生效');

  const growth = await createActor('隔离修行修士', 10);
  await claimPending(growth);
  const beforeGrowth = await balance(growth);
  const cultivation = requiredPlan(
    await planNpcGameplayAction(growth, 'cultivate'),
    'cultivate',
  );
  assert.equal(cultivation.payload.operation, 'retreat');
  await runNpcGameplayAction(growth, cultivation);
  const afterGrowth = await balance(growth);
  assert.equal(afterGrowth.age, beforeGrowth.age + 1);
  assert.ok(afterGrowth.qi < beforeGrowth.qi);
  const beforeProgress = beforeGrowth.cultivation_progress as {
    cultivation_exp: number;
  };
  const afterProgress = afterGrowth.cultivation_progress as {
    cultivation_exp: number;
  };
  assert.ok(
    afterProgress.cultivation_exp > (beforeProgress?.cultivation_exp ?? 0),
  );
  pass('真实闭关增长修为、消耗天地灵气和一年寿元');

  await db
    .update(schema.cultivators)
    .set({
      last_yield_at: new Date(Date.now() - 4 * 60 * 60 * 1000),
    })
    .where(eq(schema.cultivators.id, growth.cultivatorId));
  const yieldBefore = await balance(growth);
  const yieldPlan = requiredPlan(
    await planNpcGameplayAction(growth, 'yield'),
    'yield',
  );
  const yieldResult = await runNpcGameplayAction(growth, yieldPlan);
  assert.ok(Number(yieldResult.detail?.spiritStones) > 0);
  assert.equal(
    (await balance(growth)).spirit_stones,
    yieldBefore.spirit_stones + Number(yieldResult.detail?.spiritStones),
  );
  assert.equal(await planNpcGameplayAction(growth, 'yield'), null);
  const [message] = await db
    .select()
    .from(schema.transactionalMessages)
    .where(
      and(
        eq(schema.transactionalMessages.messageKey, 'yield.claimed'),
        sql`${schema.transactionalMessages.payload} -> 'data' ->> 'cultivatorId' = ${growth.cultivatorId}`,
      ),
    );
  assert.ok(message);
  const event = parseDomainEventEnvelope(message.payload);
  assert.ok(isDomainEventType(event, 'yield.claimed'));
  await db.insert(schema.itemLibrary).values({
    itemId: `npc_yield_fixture_${randomUUID()}`,
    type: 'material',
    status: 'published',
    name: '隔离云游灵药',
    quality: '玄品',
    category: 'herb',
    payload: {
      name: '隔离云游灵药',
      type: 'herb',
      rank: '玄品',
      description: '仅隔离运行验证使用',
    },
    editorConfig: {},
    createdBy: growth.userId,
    updatedBy: growth.userId,
  });
  const attachments = await generateYieldRewardAttachments(event);
  assert.ok(attachments.length > 0);
  const dispatch = () =>
    executeDomainEvent({
      consumerName: 'npc-runtime-yield-verifier',
      source: 'npc_test_yield_projector',
      event,
      handle: (value, tx) => projectYieldReward(value, attachments, tx),
    });
  await dispatch();
  assert.equal((await dispatch()).result.status, 'already_processed');
  const yieldMails = await db
    .select()
    .from(schema.mails)
    .where(
      and(
        eq(schema.mails.cultivatorId, growth.cultivatorId),
        eq(schema.mails.title, '历练机缘'),
      ),
    );
  assert.equal(yieldMails.length, 1);
  await claimPending(growth);
  const earnedPlan = requiredPlan(
    await planNpcEconomyAction(growth, 'auction'),
    'auction',
  );
  const earnedId = requiredString(earnedPlan.payload.itemId);
  const earnedBefore = await quantity(earnedId);
  await runNpcEconomyAction(growth, earnedPlan, randomUUID());
  assert.equal(
    await quantity(earnedId),
    earnedBefore - Number(earnedPlan.payload.quantity),
  );
  pass('云游真实收益→持久化事件→材料邮件→领取→真实寄售，重复投影无复制');

  const onlineAfter = await getOnlineUsersSnapshot();
  assert.equal(onlineAfter.currentOnline, onlineBefore.currentOnline);
  pass('自动行动不会虚增真人在线人数');
  console.log(
    'NPC_RUNTIME_VERIFIED',
    JSON.stringify({
      checks: checks.length,
      fixtures: 'fictional isolated only',
    }),
  );
} finally {
  for (const actor of createdActors)
    await removeFromRanking(
      (await balance(actor)).realm as RealmType,
      actor.cultivatorId,
    );
}
process.exit(0);
