import {
  db,
  type DbExecutor,
  type DbTransaction,
} from '@server/lib/drizzle/db';
import {
  cultivators,
  mails,
  materials,
  sectMemberships,
} from '@server/lib/drizzle/schema';
import {
  checkDailyChallenges,
  getRankingList,
} from '@server/lib/redis/rankings';
import { countActiveBySeller } from '@server/lib/repositories/auctionRepository';
import { executeAuctionListCommand } from '@server/lib/services/AuctionApplicationService';
import {
  AuctionServiceError,
  clearAuctionListingsCache,
} from '@server/lib/services/AuctionService';
import { playerCommandExecutor } from '@server/lib/services/CommandExecutors';
import {
  claimCultivatorMail,
  PlayerMailCommandError,
} from '@server/lib/services/PlayerMailApplicationService';
import {
  RankingCommandError,
  runRankingBattleCommand,
} from '@server/lib/services/RankingApplicationService';
import { isMysteryMaterialRow } from '@server/lib/services/materialMysteryGuard';
import {
  AUCTION_MAX_UNIT_PRICE,
  getAuctionUnitPriceCap,
  isAuctionListableQuality,
} from '@shared/config/auctionConfig';
import type {
  NpcActionPlan,
  NpcActionResult,
  NpcIdentity,
} from '@shared/contracts/npcActors';
import {
  BASE_PRICES,
  TYPE_MULTIPLIERS,
} from '@shared/engine/material/creation/config';
import {
  QUALITY_VALUES,
  REALM_VALUES,
  type MaterialType,
  type Quality,
} from '@shared/types/constants';
import { and, asc, eq, gt, inArray } from 'drizzle-orm';
import { z } from 'zod';

const NPC_ACTIVE_LISTING_LIMIT = 2;
const NPC_LISTING_QUANTITY_LIMIT = 3;
const NPC_MATERIAL_TYPES = ['herb', 'ore', 'monster', 'aux', 'tcdb'];
const MailPlanSchema = z.object({ mailId: z.uuid() }).strict();
const AuctionPlanSchema = z
  .object({
    itemId: z.uuid(),
    quantity: z.number().int().min(1).max(NPC_LISTING_QUANTITY_LIMIT),
    price: z.number().int().min(1).max(AUCTION_MAX_UNIT_PRICE),
  })
  .strict();
const RankingPlanSchema = z
  .object({
    realm: z.enum(REALM_VALUES),
    targetId: z.uuid().nullable(),
  })
  .strict();

type MaterialRow = typeof materials.$inferSelect;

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

function listableQuantity(material: MaterialRow): number {
  if (
    !Number.isSafeInteger(material.quantity) ||
    material.quantity < 1 ||
    !NPC_MATERIAL_TYPES.includes(material.type) ||
    !QUALITY_VALUES.includes(material.rank as Quality) ||
    !isAuctionListableQuality(material.rank as Quality) ||
    isMysteryMaterialRow(material)
  )
    return 0;
  // A unique earned drop may be sold; larger stacks retain one for future use.
  return Math.min(
    NPC_LISTING_QUANTITY_LIMIT,
    material.quantity === 1 ? 1 : material.quantity - 1,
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
    .from(materials)
    .where(
      and(
        eq(materials.cultivatorId, actor.cultivatorId),
        gt(materials.quantity, 0),
        inArray(materials.rank, QUALITY_VALUES.slice(2)),
        inArray(materials.type, NPC_MATERIAL_TYPES),
      ),
    )
    .orderBy(asc(materials.createdAt), asc(materials.id))
    .limit(40);
  const material = owned.find((row) => listableQuantity(row) > 0);
  if (!material) return null;
  const quantity = listableQuantity(material);
  const anchor =
    BASE_PRICES[material.rank as Quality] *
    TYPE_MULTIPLIERS[material.type as MaterialType];
  // The immutable plan fixes this quote before the action is dispatched.
  const price = Math.min(
    getAuctionUnitPriceCap(material.rank as Quality),
    Math.max(1, Math.floor(anchor * (1 + Math.random() * 0.1))),
  );
  return {
    kind: 'auction',
    summary: `寄售${material.name} ×${quantity}`,
    payload: { itemId: material.id, quantity, price },
  };
}

async function planRanking(
  actor: NpcIdentity,
  realm: (typeof REALM_VALUES)[number],
): Promise<NpcActionPlan | null> {
  const [limit, ranking] = await Promise.all([
    checkDailyChallenges(actor.cultivatorId),
    getRankingList(realm),
  ]);
  if (!limit.success) return null;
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
    await claimCultivatorMail({ actor, mailId });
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
          const [material] = await tx
            .select()
            .from(materials)
            .where(
              and(
                eq(materials.id, input.itemId),
                eq(materials.cultivatorId, actor.cultivatorId),
              ),
            )
            .limit(1);
          if (!material || listableQuantity(material) < input.quantity) {
            return {
              result: {
                summary: '材料余量已变化，暂缓上架',
                detail: { skipped: true },
              },
              resourceChanges: [],
            };
          }
          const listed = await executeAuctionListCommand({
            userId: actor.userId,
            cultivatorId: actor.cultivatorId,
            cultivatorName: identity.name,
            itemType: 'material',
            itemId: input.itemId,
            price: input.price,
            quantity: input.quantity,
            visibility: 'public',
            tx,
          });
          return {
            result: {
              summary: `已寄售${material.name} ×${input.quantity}`,
              detail: { listingId: listed.result.listingId, ...input },
            },
            resourceChanges: listed.resourceChanges,
          };
        },
      });
    await clearAuctionListingsCache();
    return committed.result;
  } catch (error) {
    if (error instanceof AuctionServiceError) {
      return {
        summary: `暂缓寄售：${error.message}`,
        detail: { skipped: true, code: error.code },
      };
    }
    throw error;
  }
}

async function runRanking(
  actor: NpcIdentity,
  plan: NpcActionPlan,
): Promise<NpcActionResult> {
  const input = RankingPlanSchema.parse(plan.payload);
  const own = await readActor(actor);
  if (own.realm !== input.realm || input.targetId === actor.cultivatorId) {
    return { summary: '境界或对手已变化，稍后再战', detail: { skipped: true } };
  }
  try {
    // This existing operation changes Redis before committing the battle record.
    // The scheduler must not replay an uncertain ranking dispatch.
    const committed = await runRankingBattleCommand({
      ...actor,
      targetId: input.targetId,
      rankingRealm: own.realm,
    });
    const result = committed.result;
    if (result.type === 'direct_entry') {
      return {
        summary: '天骄榜暂无对手，已按规则入榜',
        detail: { rank: result.rank, realm: own.realm },
      };
    }
    const update = result.rankingUpdate;
    return {
      summary: update.isWin ? '天骄榜挑战获胜' : '天骄榜挑战落败，继续修行',
      detail: {
        targetId: input.targetId,
        realm: own.realm,
        isWin: update.isWin,
        rank: update.challengerRank,
        remainingChallenges: update.remainingChallenges,
        rankChangeType: update.rankChangeType,
      },
    };
  } catch (error) {
    if (error instanceof RankingCommandError) {
      return {
        summary: `暂缓挑战：${error.message}`,
        detail: { skipped: true },
      };
    }
    throw error;
  }
}

export async function runNpcEconomyAction(
  actor: NpcIdentity,
  plan: NpcActionPlan,
  actionId: string,
): Promise<NpcActionResult> {
  z.uuid().parse(actionId);
  await readActor(actor);
  if (plan.kind === 'mail') return runMail(actor, plan);
  if (plan.kind === 'auction') return runAuction(actor, plan, actionId);
  if (plan.kind === 'ranking') return runRanking(actor, plan);
  throw new Error('不支持的人机经济行动');
}
