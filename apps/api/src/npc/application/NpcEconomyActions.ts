import type { NpcServices } from '@server/npc/application/NpcServices.js';
import { db, type DbExecutor, type DbTransaction } from '@server/lib/drizzle/db.js';
import { cultivators, inventoryItems, mails, sectMemberships } from '@server/lib/drizzle/schema.js';
import { getRankingList, getRemainingChallenges } from '@server/lib/redis/rankings.js';
import { countActiveBySeller } from '@server/lib/repositories/auctionRepository.js';
import { AuctionServiceError } from '@server/auction/application/AuctionService.js';
import { CombatV6BuildError, getSectCombatView } from '@server/combat/application/CombatV6BuildService.js';
import { pendingRanking, RankingV6Error, runRankingChallenge } from '@server/combat/application/CombatV6RankingService.js';
import { playerCommandExecutor } from '@server/player/application/state/CommandExecutors.js';
import { InventoryError, inventoryItemOf } from '@server/inventory/application/InventoryService.js';
import { PlayerMailCommandError } from '@server/mail/application/PlayerMailApplicationService.js';
import { AUCTION_MAX_UNIT_PRICE } from '@daoyou/game-domain/auction';
import { auctionBlockReason, auctionItemPriceCap } from '@daoyou/game-rules/auction';
import type { NpcActionPlan, NpcActionResult, NpcIdentity } from '@daoyou/contracts/admin/npc-actors';
import { BASE_PRICES, TYPE_MULTIPLIERS } from '@daoyou/game-content/materials';
import type { InventoryItem } from '@daoyou/game-domain/inventory';
import { MaterialFactsSchema } from '@daoyou/game-domain/inventory';
import { REALM_VALUES } from '@daoyou/constants/realms';
import { type MaterialType } from '@daoyou/game-domain/inventory';
import { and, asc, eq, gt } from 'drizzle-orm';
import { z } from 'zod';

const NPC_ACTIVE_LISTING_LIMIT = 2;
const NPC_LISTING_QUANTITY_LIMIT = 3;
const NPC_MATERIAL_TYPES = ['herb', 'ore', 'monster', 'aux', 'tcdb'];
const MailPlanSchema = z.object({ mailId: z.uuid() }).strict();
const AuctionPlanSchema = z
  .object({
    itemId: z.uuid(),
    revision: z.number().int().nonnegative(),
    quantity: z.number().int().min(1).max(NPC_LISTING_QUANTITY_LIMIT),
    price: z.number().int().min(1).max(AUCTION_MAX_UNIT_PRICE),
  })
  .strict();
const RankingPlanSchema = z
  .object({
    realm: z.enum(REALM_VALUES),
    targetId: z.uuid().nullable(),
    requestId: z.uuid().optional(),
  })
  .strict();

async function readActor(
  actor: NpcIdentity,
  executor: DbExecutor | DbTransaction = db,
) {
  const [row] = await executor
    .select({ name: cultivators.name, realm: cultivators.realm })
    .from(cultivators)
    .where(
      and(
        eq(cultivators.id, actor.cultivatorId),
        eq(cultivators.userId, actor.userId),
        eq(cultivators.status, 'active'),
      ),
    )
    .limit(1);
  if (!row) throw new Error('人机角色不存在或无权限操作');
  return { name: row.name, realm: z.enum(REALM_VALUES).parse(row.realm) };
}

function listableQuantity(item: InventoryItem): number {
  if (item.definitionId !== 'material.v1' || auctionBlockReason(item)) return 0;
  const material = MaterialFactsSchema.parse(item.instanceData);
  if (!NPC_MATERIAL_TYPES.includes(material.type)) return 0;
  // Sell only earned material instances; retain one from larger stacks.
  return Math.min(
    NPC_LISTING_QUANTITY_LIMIT,
    item.quantity === 1 ? 1 : item.quantity - 1,
  );
}

async function planMail(actor: NpcIdentity): Promise<NpcActionPlan | null> {
  const pending = await db
    .select({
      id: mails.id,
      title: mails.title,
      attachments: mails.attachments,
    })
    .from(mails)
    .where(
      and(
        eq(mails.cultivatorId, actor.cultivatorId),
        eq(mails.type, 'reward'),
        eq(mails.isClaimed, false),
      ),
    )
    .orderBy(asc(mails.createdAt), asc(mails.id))
    .limit(50);
  for (const mail of pending) {
    if (!Array.isArray(mail.attachments) || mail.attachments.length === 0)
      continue;
    const requiresSect = mail.attachments.some(
      (attachment: unknown) =>
        !!attachment &&
        typeof attachment === 'object' &&
        'type' in attachment &&
        attachment.type === 'sect_contribution',
    );
    if (requiresSect) {
      const [membership] = await db
        .select({ id: sectMemberships.id })
        .from(sectMemberships)
        .where(
          and(
            eq(sectMemberships.cultivatorId, actor.cultivatorId),
            eq(sectMemberships.status, 'active'),
          ),
        )
        .limit(1);
      if (!membership) continue;
    }
    return {
      kind: 'mail',
      summary: '领取邮件附件',
      payload: { mailId: mail.id },
    };
  }
  return null;
}

async function planAuction(actor: NpcIdentity): Promise<NpcActionPlan | null> {
  if (
    (await countActiveBySeller(actor.cultivatorId)) >= NPC_ACTIVE_LISTING_LIMIT
  )
    return null;
  const owned = await db
    .select()
    .from(inventoryItems)
    .where(
      and(
        eq(inventoryItems.cultivatorId, actor.cultivatorId),
        eq(inventoryItems.definitionId, 'material.v1'),
        eq(inventoryItems.location, 'bag'),
        gt(inventoryItems.quantity, 0),
      ),
    )
    .orderBy(asc(inventoryItems.createdAt), asc(inventoryItems.id))
    .limit(40);
  const item = owned
    .map(inventoryItemOf)
    .find((row) => listableQuantity(row) > 0);
  if (!item) return null;
  const material = MaterialFactsSchema.parse(item.instanceData);
  const quantity = listableQuantity(item);
  const anchor =
    BASE_PRICES[material.rank] *
    TYPE_MULTIPLIERS[material.type as MaterialType];
  const price = Math.min(
    auctionItemPriceCap(item),
    Math.max(1, Math.floor(anchor * (1 + Math.random() * 0.1))),
  );
  return {
    kind: 'auction',
    summary: `寄售${material.name} ×${quantity}`,
    payload: { itemId: item.id, revision: item.revision, quantity, price },
  };
}

/** Only resume a server-owned pending request; never invent a fresh challenge. */
export async function planNpcRankingRecovery(
  actor: NpcIdentity,
): Promise<NpcActionPlan | null> {
  await readActor(actor);
  const request = await pendingRanking(actor.cultivatorId);
  return request
    ? {
        kind: 'ranking_recover',
        summary: '恢复天骄榜挑战结算',
        payload: { ...request },
      }
    : null;
}

async function planRanking(
  actor: NpcIdentity,
  realm: (typeof REALM_VALUES)[number],
): Promise<NpcActionPlan | null> {
  const recovery = await planNpcRankingRecovery(actor);
  if (recovery) return recovery;
  // New battles require the same real initialized sect build as player battles.
  if ((await getSectCombatView(actor.cultivatorId, db)).status !== 'active')
    return null;
  const [limit, ranking] = await Promise.all([
    getRemainingChallenges(actor.cultivatorId),
    getRankingList(realm),
  ]);
  if (limit <= 0) return null;
  if (ranking.length === 0) {
    return {
      kind: 'ranking',
      summary: '前往天骄榜应战',
      payload: { realm, targetId: null },
    };
  }
  const own = ranking.find((entry) => entry.id === actor.cultivatorId);
  const candidates = ranking
    .filter(
      (entry) =>
        entry.id !== actor.cultivatorId && (!own || entry.rank < own.rank),
    )
    .slice(-3);
  if (candidates.length === 0) return null;
  const target = candidates[Math.floor(Math.random() * candidates.length)];
  return {
    kind: 'ranking',
    summary: `挑战天骄榜道友${target.name}`,
    payload: { realm, targetId: target.id },
  };
}

export async function planNpcEconomyAction(
  actor: NpcIdentity,
  preference: 'mail' | 'auction' | 'ranking',
): Promise<NpcActionPlan | null> {
  const identity = await readActor(actor);
  if (preference === 'mail') return planMail(actor);
  if (preference === 'auction') return planAuction(actor);
  return planRanking(actor, identity.realm);
}

async function runMail(
  services: NpcServices,
  actor: NpcIdentity,
  plan: NpcActionPlan,
): Promise<NpcActionResult> {
  const { mailId } = MailPlanSchema.parse(plan.payload);
  const [mail] = await db
    .select({
      id: mails.id,
      isClaimed: mails.isClaimed,
      attachments: mails.attachments,
    })
    .from(mails)
    .where(
      and(
        eq(mails.id, mailId),
        eq(mails.cultivatorId, actor.cultivatorId),
        eq(mails.type, 'reward'),
      ),
    )
    .limit(1);
  if (!mail)
    return { summary: '邮件已不存在，稍后继续修行', detail: { skipped: true } };
  if (mail.isClaimed)
    return { summary: '邮件附件已经领取', detail: { mailId, claimed: true } };
  if (!Array.isArray(mail.attachments) || mail.attachments.length === 0) {
    return { summary: '邮件没有可领取附件', detail: { skipped: true } };
  }
  try {
    await services.mail.claimCultivatorMail({ actor, mailId });
    return { summary: '已领取邮件附件', detail: { mailId, claimed: true } };
  } catch (error) {
    if (error instanceof PlayerMailCommandError) {
      return {
        summary: `暂未领取邮件：${error.message}`,
        detail: { mailId, skipped: true },
      };
    }
    throw error;
  }
}

async function runAuction(
  services: NpcServices,
  actor: NpcIdentity,
  plan: NpcActionPlan,
  actionId: string,
): Promise<NpcActionResult> {
  const input = AuctionPlanSchema.parse(plan.payload);
  try {
    const committed =
      await playerCommandExecutor.executeWithLock<NpcActionResult>({
        ...actor,
        source: 'npc_auction_list',
        idempotency: {
          key: `npc-action:${actionId}`,
          fingerprint: JSON.stringify(input),
        },
        allowEmpty: true,
        lock: { context: 'npc-auction-list', timeoutMs: 10_000 },
        command: async (tx) => {
          const identity = await readActor(actor, tx);
          if (
            (await countActiveBySeller(actor.cultivatorId, tx)) >=
            NPC_ACTIVE_LISTING_LIMIT
          ) {
            return {
              result: {
                summary: '已有两份寄售，暂缓上架',
                detail: { skipped: true },
              },
              resourceChanges: [],
            };
          }
          const [row] = await tx
            .select()
            .from(inventoryItems)
            .where(
              and(
                eq(inventoryItems.id, input.itemId),
                eq(inventoryItems.cultivatorId, actor.cultivatorId),
              ),
            )
            .limit(1);
          const item = row ? inventoryItemOf(row) : null;
          if (
            !item ||
            item.revision !== input.revision ||
            listableQuantity(item) < input.quantity
          ) {
            return {
              result: {
                summary: '材料余量已变化，暂缓上架',
                detail: { skipped: true },
              },
              resourceChanges: [],
            };
          }
          const listed = await services.auction.executeAuctionListCommand({
            requestId: actionId,
            revision: input.revision,
            cultivatorId: actor.cultivatorId,
            cultivatorName: identity.name,
            itemId: input.itemId,
            price: input.price,
            quantity: input.quantity,
            visibility: 'public',
            tx,
          });
          return {
            result: {
              summary: `已寄售${MaterialFactsSchema.parse(item.instanceData).name} ×${input.quantity}`,
              detail: { listingId: listed.result.listingId, ...input },
            },
            resourceChanges: listed.resourceChanges,
          };
        },
      });
    await services.auctionCache.clearCache();
    return committed.result;
  } catch (error) {
    if (
      error instanceof AuctionServiceError ||
      error instanceof InventoryError
    ) {
      return {
        summary: `暂缓寄售：${error.message}`,
        detail: {
          skipped: true,
          ...(error instanceof AuctionServiceError ? { code: error.code } : {}),
        },
      };
    }
    throw error;
  }
}

async function runRanking(
  actor: NpcIdentity,
  plan: NpcActionPlan,
  actionId: string,
): Promise<NpcActionResult> {
  const input = RankingPlanSchema.parse(plan.payload);
  if (plan.kind === 'ranking_recover') z.uuid().parse(input.requestId);
  const own = await readActor(actor);
  if (
    (!input.requestId && own.realm !== input.realm) ||
    input.targetId === actor.cultivatorId
  ) {
    return { summary: '境界或对手已变化，稍后再战', detail: { skipped: true } };
  }
  try {
    const result = await runRankingChallenge(actor, {
      requestId: input.requestId ?? actionId,
      realm: input.realm,
      targetId: input.targetId,
    });
    if (result.type === 'direct_entry') {
      return {
        summary: '天骄榜暂无对手，已按规则入榜',
        detail: { rank: result.challengerRank, realm: own.realm },
      };
    }
    return {
      summary:
        result.outcome === 'victory'
          ? '天骄榜挑战获胜'
          : result.outcome === 'draw'
            ? '天骄榜挑战平局'
            : '天骄榜挑战落败，继续修行',
      detail: {
        targetId: input.targetId,
        realm: own.realm,
        outcome: result.outcome,
        battleId: result.battleId,
        rank: result.challengerRank,
        remainingChallenges: result.remainingChallenges,
        rankChangeType: result.change,
      },
    };
  } catch (error) {
    if (
      error instanceof RankingV6Error ||
      error instanceof CombatV6BuildError ||
      error instanceof InventoryError
    ) {
      return {
        summary: `暂缓挑战：${error.message}`,
        detail: { skipped: true },
      };
    }
    throw error;
  }
}

export async function runNpcEconomyAction(
  services: NpcServices,
  actor: NpcIdentity,
  plan: NpcActionPlan,
  actionId: string,
): Promise<NpcActionResult> {
  z.uuid().parse(actionId);
  await readActor(actor);
  if (plan.kind === 'mail') return runMail(services, actor, plan);
  if (plan.kind === 'auction') return runAuction(services, actor, plan, actionId);
  if (plan.kind === 'ranking' || plan.kind === 'ranking_recover')
    return runRanking(actor, plan, actionId);
  throw new Error('不支持的人机经济行动');
}
