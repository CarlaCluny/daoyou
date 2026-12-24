import type { ResourceChangeDescriptor } from '@daoyou/contracts/resources';
import type { ResourceOperationSettlement } from '@daoyou/game-domain/resources';
import { ItemLibraryArtifactPayloadSchema } from '@daoyou/game-domain/items/catalog';
import { MAIL_SECT_CONTRIBUTION_MAX } from '@daoyou/game-domain/mail';
import { attachmentsToResourceOperations } from '@daoyou/game-rules/mail';
import { sanitizeMaterialForClient } from '@server/inventory/presentation.js';
import type { DbClient, DbTransaction } from '@server/lib/drizzle/db.js';
import { mails, sectMemberships } from '@server/lib/drizzle/schema.js';
import { redisLockKeys, type withRedisLock } from '@server/lib/redis/lock.js';
import { findPlayerMutationRequest } from '@server/lib/repositories/playerStateRepository.js';
import { addSectContribution } from '@server/lib/repositories/sectOrganizationRepository.js';
import {
  deliverMailBeasts,
  selectClaimableBeastMails,
} from '@server/mail/application/MailBeastDelivery.js';
import { deliverMailInventory } from '@server/mail/application/MailInventory.js';
import type { MailAttachment } from '@server/mail/application/MailService.js';
import { describeJournal } from '@server/player/application/JournalSettlement.js';
import { readPlayerMailSummary } from '@server/player/application/PlayerResourceReaderService.js';
import type { PlayerCommandExecutor } from '@server/player/application/state/CommandExecutors.js';
import type { ResourceEngine } from '@server/player/application/state/ResourceEngine.js';
import { and, eq, inArray } from 'drizzle-orm';

type MailActor = {
  userId: string;
  cultivatorId: string;
};

export class PlayerMailCommandError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 404,
  ) {
    super(message);
  }
}

type MailSectBalance = {
  sectId: string;
  contribution: number;
  lifetimeContribution: number;
};

async function claimMailSectContribution(
  cultivatorId: string,
  attachments: MailAttachment[],
  tx: DbTransaction,
): Promise<MailSectBalance | undefined> {
  const contributionAttachments = attachments.filter(
    (item) => item.type === 'sect_contribution',
  );
  if (contributionAttachments.length === 0) return undefined;

  let amount = 0;
  for (const attachment of contributionAttachments) {
    if (
      !Number.isSafeInteger(attachment.quantity) ||
      attachment.quantity <= 0 ||
      attachment.quantity > MAIL_SECT_CONTRIBUTION_MAX
    ) {
      throw new PlayerMailCommandError('邮件宗门贡献数量无效', 400);
    }
    amount += attachment.quantity;
  }
  // Both balances are PostgreSQL integer columns. Reject rather than truncate.
  const maxBalance = 2_147_483_647;
  if (!Number.isSafeInteger(amount) || amount > maxBalance) {
    throw new PlayerMailCommandError(
      '待领取宗门贡献超出余额上限，请分封领取',
      400,
    );
  }

  const [membership] = await tx
    .select({
      id: sectMemberships.id,
      sectId: sectMemberships.sectId,
      contribution: sectMemberships.contribution,
      lifetimeContribution: sectMemberships.lifetimeContribution,
    })
    .from(sectMemberships)
    .where(
      and(
        eq(sectMemberships.cultivatorId, cultivatorId),
        eq(sectMemberships.status, 'active'),
      ),
    )
    .for('update');
  if (!membership) {
    throw new PlayerMailCommandError(
      '请加入宗门后再领取含宗门贡献的邮件；所有附件均已保留',
      400,
    );
  }
  if (
    membership.contribution > maxBalance - amount ||
    membership.lifetimeContribution > maxBalance - amount
  ) {
    throw new PlayerMailCommandError(
      '宗门贡献已达可存储上限，邮件附件均已保留',
      400,
    );
  }
  return {
    ...(await addSectContribution(membership.id, amount, tx)),
    sectId: membership.sectId,
  };
}

/** Old mail creation omitted artifact scores; V5 restored these exact quality
 * defaults at claim. Preserve that contract so the official vault migration does
 * not reject a newly claimed starter artifact with a synthetic score of zero. */
export function legacyMailAttachmentForClaim(attachment: MailAttachment): MailAttachment {
  if (attachment.type !== 'artifact' || !attachment.data) return attachment;
  const artifact = ItemLibraryArtifactPayloadSchema.parse(attachment.data);
  if (artifact.score !== undefined) return attachment;
  const scoreByQuality = {
    凡品: 80, 灵品: 180, 玄品: 360, 真品: 700,
    地品: 1300, 天品: 2400, 仙品: 4300, 神品: 7600,
  };
  return {
    ...attachment,
    data: { ...attachment.data, score: scoreByQuality[artifact.quality ?? '凡品'] },
  };
}

function mailClaimChanges(args: {
  eventType: string;
  unreadCount: number;
  settlement: ResourceOperationSettlement;
  attachments: MailAttachment[];
  sectBalance?: MailSectBalance;
}): ResourceChangeDescriptor[] {
  const changes: ResourceChangeDescriptor[] = [
    {
      resourceTopic: 'player.mail-summary',
      eventType: args.eventType,
      operation: 'replace',
      payload: { unreadCount: args.unreadCount },
    },
  ];
  if (args.attachments.some((attachment) => attachment.type !== 'beast_v1')) {
    changes.unshift({
      resourceTopic: 'inventory.bag',
      eventType: 'inventory.mail.claimed',
      operation: 'invalidate',
    });
  }
  for (const inventoryChange of args.settlement.inventoryChanges) {
    changes.push(
      inventoryChange.operation === 'upsert'
        ? ({
            resourceTopic: `inventory.${inventoryChange.kind}`,
            eventType: 'inventory.mail.claimed',
            operation: 'upsert-items',
            payload: {
              idKey: 'id',
              items: [
                inventoryChange.kind === 'materials'
                  ? sanitizeMaterialForClient(inventoryChange.item)
                  : inventoryChange.item,
              ],
            },
          } as ResourceChangeDescriptor)
        : ({
            resourceTopic: `inventory.${inventoryChange.kind}`,
            eventType: 'inventory.mail.claimed',
            operation: 'remove-items',
            payload: { idKey: 'id', ids: [inventoryChange.id] },
          } as ResourceChangeDescriptor),
    );
  }
  if (
    args.settlement.spiritStones !== undefined ||
    args.settlement.reputation !== undefined
  ) {
    changes.push({
      resourceTopic: 'player.currency',
      eventType: 'currency.mail.changed',
      operation: 'merge',
      payload: {
        ...(args.settlement.spiritStones !== undefined
          ? { spiritStones: args.settlement.spiritStones }
          : {}),
        ...(args.settlement.reputation !== undefined
          ? { reputation: args.settlement.reputation }
          : {}),
      },
    });
  }
  if (args.settlement.cultivationProgress) {
    changes.push({
      resourceTopic: 'player.progress',
      eventType: 'progress.mail.changed',
      operation: 'replace',
      payload: args.settlement.cultivationProgress,
    });
  }
  if (args.sectBalance) {
    changes.push({
      resourceTopic: 'sect.membership',
      eventType: 'sect.mail_contribution_claimed',
      operation: 'merge',
      payload: {
        contribution: args.sectBalance.contribution,
        lifetimeContribution: args.sectBalance.lifetimeContribution,
      },
    });
    changes.push({
      resourceTopic: 'sect.contribution-ranking',
      eventType: 'sect.mail_contribution_claimed',
      operation: 'invalidate',
      scope: { kind: 'sect', id: args.sectBalance.sectId },
    });
    for (const resourceTopic of ['sect.shop', 'sect.tasks'] as const) {
      changes.push({
        resourceTopic,
        eventType: 'sect.mail_contribution_claimed',
        operation: 'invalidate',
      });
    }
  }
  return changes;
}

export class PlayerMailApplicationService {
  constructor(
    private readonly database: DbClient,
    private readonly commands: PlayerCommandExecutor,
    private readonly resources: ResourceEngine,
    private readonly withLock: typeof withRedisLock,
  ) {}

  claimCultivatorMail(args: { actor: MailActor; mailId: string }) {
    return this.withLock(
      {
        key: redisLockKeys.cultivatorMutation(args.actor.cultivatorId),
        context: 'mail-claim',
        timeoutMs: 10_000,
        retries: 0,
      },
      async (lease) => {
        const mail = await this.mailsQuery(
          args.actor.cultivatorId,
          args.mailId,
        );
        if (!mail) throw new PlayerMailCommandError('Mail not found', 404);
        if (
          mail.isClaimed &&
          !(await findPlayerMutationRequest(
            args.actor.cultivatorId,
            'mail_claim',
            `mail-claim:${args.mailId}`,
            this.database,
          ))
        ) {
          throw new PlayerMailCommandError('Already claimed', 400);
        }
        const attachments = (mail.attachments as MailAttachment[]) || [];
        return this.commands.execute<
          | { message: string }
          | {
              claimedMailId: string;
              unreadMailCount: number;
              locations: string[];
            }
        >({
          coordination: { mode: 'redis', lease },
          userId: args.actor.userId,
          cultivatorId: args.actor.cultivatorId,
          source: 'mail_claim',
          idempotency: {
            key: `mail-claim:${args.mailId}`,
            fingerprint: `${args.actor.cultivatorId}:${args.mailId}`,
          },
          allowEmpty: attachments.length === 0,
          command: async (tx) => {
            const current = await tx.query.mails.findFirst({
              where: and(
                eq(mails.id, args.mailId),
                eq(mails.cultivatorId, args.actor.cultivatorId),
                eq(mails.isClaimed, false),
              ),
            });
            if (!current)
              throw new PlayerMailCommandError('邮件已领取或不存在', 400);
            describeJournal(tx, args.actor.cultivatorId, current.title);
            const attachments = (current.attachments as MailAttachment[]) || [];
            const gains = attachmentsToResourceOperations(
              attachments.filter(
                (item) =>
                  item.type !== 'material' &&
                  item.type !== 'consumable' &&
                  item.type !== 'artifact' &&
                  item.type !== 'sect_contribution',
              ),
            );
            if (attachments.length === 0) {
              return {
                result: { message: 'No attachments' },
                resourceChanges: [],
              };
            }
            const sectBalance = await claimMailSectContribution(
              args.actor.cultivatorId,
              attachments,
              tx,
            );
            const locations = [
              ...(await deliverMailBeasts(
                args.actor.cultivatorId,
                attachments,
                tx,
              )),
              ...(await deliverMailInventory(
                args.actor.cultivatorId,
                attachments.map(legacyMailAttachmentForClaim),
                tx,
              )),
            ];
            const result = await this.resources.applyInTransaction({
              userId: args.actor.userId,
              cultivatorId: args.actor.cultivatorId,
              gain: gains,
              tx,
            });
            if (!result.success) {
              throw new Error(result.errors?.[0] || '领取失败');
            }
            const [updated] = await tx
              .update(mails)
              .set({ isClaimed: true, isRead: true })
              .where(and(eq(mails.id, args.mailId), eq(mails.isClaimed, false)))
              .returning({ id: mails.id });
            if (!updated) throw new Error('邮件已被领取（并发冲突）');
            const mailSummary = await readPlayerMailSummary(
              args.actor.cultivatorId,
              tx,
            );
            return {
              result: {
                claimedMailId: args.mailId,
                unreadMailCount: mailSummary.unreadCount,
                locations,
              },
              resourceChanges: mailClaimChanges({
                eventType: 'mail.claimed',
                unreadCount: mailSummary.unreadCount,
                settlement: result.settlement!,
                attachments,
                sectBalance,
              }),
            };
          },
        });
      },
    );
  }

  claimAllCultivatorMail(args: { actor: MailActor; requestId: string }) {
    return this.withLock(
      {
        key: redisLockKeys.cultivatorMutation(args.actor.cultivatorId),
        context: 'mail-claim-all',
        timeoutMs: 15_000,
        retries: 0,
      },
      async (lease) => {
        return this.commands.execute<{
          skipped: { id: string; reason: 'capacity' | 'occupied' }[];
          claimedCount: number;
          claimedMailIds: string[];
          unreadMailCount?: number;
          locations?: string[];
        }>({
          coordination: { mode: 'redis', lease },
          userId: args.actor.userId,
          cultivatorId: args.actor.cultivatorId,
          source: 'mail_claim_all',
          idempotency: { key: args.requestId, fingerprint: 'mail-claim-all' },
          allowEmpty: true,
          command: async (tx) => {
            const pendingMails = await tx.query.mails.findMany({
              where: and(
                eq(mails.type, 'reward'),
                eq(mails.cultivatorId, args.actor.cultivatorId),
                eq(mails.isClaimed, false),
              ),
            });
            const { claimable, skipped } = await selectClaimableBeastMails(
              args.actor.cultivatorId,
              pendingMails.filter(
                (mail) =>
                  ((mail.attachments as MailAttachment[]) || []).length > 0,
              ),
              tx,
            );
            const mailIds = claimable.map((mail) => mail.id);
            describeJournal(tx, args.actor.cultivatorId, `${mailIds.length}封`);
            const attachments = claimable.flatMap(
              (mail) => (mail.attachments as MailAttachment[]) || [],
            );
            const gains = attachmentsToResourceOperations(
              attachments.filter(
                (item) =>
                  item.type !== 'material' &&
                  item.type !== 'consumable' &&
                  item.type !== 'artifact' &&
                  item.type !== 'sect_contribution',
              ),
            );
            if (mailIds.length === 0) {
              return {
                result: {
                  claimedCount: 0,
                  claimedMailIds: [] as string[],
                  skipped,
                },
                resourceChanges: [],
              };
            }
            const sectBalance = await claimMailSectContribution(
              args.actor.cultivatorId,
              attachments,
              tx,
            );
            const locations = [
              ...(await deliverMailBeasts(
                args.actor.cultivatorId,
                attachments,
                tx,
              )),
              ...(await deliverMailInventory(
                args.actor.cultivatorId,
                attachments.map(legacyMailAttachmentForClaim),
                tx,
              )),
            ];
            const result = await this.resources.applyInTransaction({
              userId: args.actor.userId,
              cultivatorId: args.actor.cultivatorId,
              gain: gains,
              tx,
            });
            if (!result.success) {
              throw new Error(result.errors?.[0] || '一键领取失败');
            }
            const updated = await tx
              .update(mails)
              .set({ isClaimed: true, isRead: true })
              .where(
                and(inArray(mails.id, mailIds), eq(mails.isClaimed, false)),
              )
              .returning({ id: mails.id });
            if (updated.length !== mailIds.length) {
              throw new Error('部分邮件已被领取（并发冲突）');
            }
            const mailSummary = await readPlayerMailSummary(
              args.actor.cultivatorId,
              tx,
            );
            return {
              result: {
                skipped,
                claimedCount: mailIds.length,
                claimedMailIds: mailIds,
                unreadMailCount: mailSummary.unreadCount,
                locations,
              },
              resourceChanges: mailClaimChanges({
                eventType: 'mail.claimed_all',
                unreadCount: mailSummary.unreadCount,
                settlement: result.settlement!,
                attachments,
                sectBalance,
              }),
            };
          },
        });
      },
    );
  }

  markCultivatorMailRead(args: { actor: MailActor; mailId: string }) {
    return this.commands.execute({
      coordination: { mode: 'database-only' },
      userId: args.actor.userId,
      cultivatorId: args.actor.cultivatorId,
      source: 'mail_read',
      command: async (tx) => {
        const updated = await tx
          .update(mails)
          .set({ isRead: true })
          .where(
            and(
              eq(mails.id, args.mailId),
              eq(mails.cultivatorId, args.actor.cultivatorId),
            ),
          )
          .returning({ id: mails.id });
        if (updated.length === 0) {
          throw new PlayerMailCommandError('Mail not found', 404);
        }
        const summary = await readPlayerMailSummary(
          args.actor.cultivatorId,
          tx,
        );
        return {
          result: { mailId: args.mailId, unreadMailCount: summary.unreadCount },
          resourceChanges: [
            {
              resourceTopic: 'player.mail-summary',
              eventType: 'mail.read',
              operation: 'replace',
              payload: summary,
            },
          ],
        };
      },
    });
  }

  markAllCultivatorMailRead(args: { actor: MailActor }) {
    return this.commands.execute({
      coordination: { mode: 'database-only' },
      userId: args.actor.userId,
      cultivatorId: args.actor.cultivatorId,
      source: 'mail_read_all',
      command: async (tx) => {
        const updated = await tx
          .update(mails)
          .set({ isRead: true })
          .where(
            and(
              eq(mails.cultivatorId, args.actor.cultivatorId),
              eq(mails.isRead, false),
            ),
          )
          .returning({ id: mails.id });
        const summary = await readPlayerMailSummary(
          args.actor.cultivatorId,
          tx,
        );
        return {
          result: {
            updatedCount: updated.length,
            unreadMailCount: summary.unreadCount,
          },
          resourceChanges: [
            {
              resourceTopic: 'player.mail-summary',
              eventType: 'mail.read_all',
              operation: 'replace',
              payload: summary,
            },
          ],
        };
      },
    });
  }

  private async mailsQuery(cultivatorId: string, mailId: string) {
    return this.database.query.mails.findFirst({
      where: and(eq(mails.id, mailId), eq(mails.cultivatorId, cultivatorId)),
    });
  }
}
