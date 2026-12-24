import {
  materializeRewardAttachments,
  rewardAttachments,
} from '@daoyou/game-rules/rewards/materials';
import { SystemMailConditionsSchema } from '@daoyou/game-domain/mail';
import { summarizeMailAttachments } from '@daoyou/game-rules/mail';
import { HttpException, Inject, Injectable } from '@nestjs/common';
import { DRIZZLE_DATABASE } from '@server/database/database.service.js';
import {
  RecipientResolveError,
  resolveEmailRecipients,
  resolveGameMailRecipients,
} from '@server/lib/admin/recipient-resolver.js';
import { sendViaSmtp } from '@server/lib/admin/smtp.js';
import {
  normalizeTemplatePayload,
  renderTemplate,
} from '@server/lib/admin/template.js';
import { getRuntimeEnvironment } from '@server/lib/config/environment.js';
import type { DbClient } from '@server/lib/drizzle/db.js';
import { mails, systemMailCampaigns } from '@server/lib/drizzle/schema.js';
import {
  MailService,
  type MailAttachment,
} from '@server/mail/application/MailService.js';
import { eq, sql } from 'drizzle-orm';
import { createHash, randomUUID } from 'node:crypto';
import type { z } from 'zod';
import type {
  EmailBroadcastSchema,
  GameMailBroadcastSchema,
} from './broadcast-input.js';
import { AdminMessageTemplatesService } from './message-templates.service.js';

@Injectable()
export class AdminBroadcastService {
  constructor(
    @Inject(DRIZZLE_DATABASE) private readonly database: DbClient,
    @Inject(AdminMessageTemplatesService)
    private readonly templates: AdminMessageTemplatesService,
  ) {}

  async email(input: z.infer<typeof EmailBroadcastSchema>) {
    const { templateId, payload, filters, dryRun } = input;
    const resolved = await resolveEmailRecipients(filters);
    if (dryRun)
      return {
        dryRun: true,
        totalRecipients: resolved.totalCount,
        sampleRecipients: resolved.sampleRecipients,
      };

    let subject = input.subject ?? '';
    let content = input.content ?? '';
    if (templateId) {
      const template = await this.templates.usable(templateId, 'email');
      if (!template.subjectTemplate)
        throw new HttpException(
          { error: 'email 模板缺少 subjectTemplate' },
          400,
        );
      const values = normalizeTemplatePayload(template.defaultPayload, payload);
      subject = renderTemplate(template.subjectTemplate, values);
      content = renderTemplate(template.contentTemplate, values);
    }

    const recipients = resolved.recipients.map((item) => item.recipientKey);
    const batchSize = Math.min(
      50,
      Math.max(
        1,
        Number(getRuntimeEnvironment().ADMIN_BROADCAST_BATCH_SIZE) || 20,
      ),
    );
    let sent = 0;
    let failed = 0;
    const errors: string[] = [];
    for (let i = 0; i < recipients.length; i += batchSize) {
      const batch = recipients.slice(i, i + batchSize);
      const results = await Promise.allSettled(
        batch.map((email) => sendViaSmtp(email, subject, content)),
      );
      results.forEach((result, index) => {
        if (result.status === 'fulfilled') {
          sent += 1;
          return;
        }
        failed += 1;
        if (errors.length < 20)
          errors.push(
            `${batch[index]}: ${result.reason?.message ?? 'unknown'}`,
          );
      });
    }
    return {
      success: failed === 0,
      totalRecipients: recipients.length,
      sent,
      failed,
      errors,
    };
  }

  async gameMail(
    actorId: string,
    input: z.infer<typeof GameMailBroadcastSchema>,
  ) {
    const { templateId, filters, payload, dryRun } = input;
    const resolvedRecipients = await resolveGameMailRecipients(filters).catch(
      (error: unknown) => {
        if (error instanceof RecipientResolveError)
          throw new HttpException({ error: error.message }, error.status);
        throw error;
      },
    );
    if (dryRun)
      return {
        dryRun: true,
        totalRecipients: resolvedRecipients.totalCount,
        sampleRecipients: resolvedRecipients.sampleRecipients,
      };

    let finalTitle = input.title ?? '';
    let finalContent = input.content ?? '';
    if (templateId) {
      const template = await this.templates.usable(templateId, 'game_mail');
      const values = normalizeTemplatePayload(template.defaultPayload, payload);
      finalContent = renderTemplate(template.contentTemplate, values);
      if (template.subjectTemplate)
        finalTitle = renderTemplate(template.subjectTemplate, values);
      else if (!finalTitle)
        throw new HttpException(
          { error: '模板缺少标题，请填写 title 或配置 subjectTemplate' },
          400,
        );
    }

    const requestId = input.requestId;
    if (!requestId)
      throw new HttpException({ error: '请刷新后台后重试，以保证赠送不会重复提交' }, 400);
    const attachments: MailAttachment[] = rewardAttachments(
      input.rewardSelections,
    );
    if (resolvedRecipients.totalCount > 5000)
      throw new HttpException({ error: '一次定向赠送最多5000人，请使用系统邮件分批投递' }, 400);
    const fingerprint = createHash('sha256')
      .update(JSON.stringify({ ...input, dryRun: false }))
      .digest('hex');
    const conditions = SystemMailConditionsSchema.parse({
      targetCultivatorId: filters.targetCultivatorId,
      createdBeforePublication: true,
    });
    const outcome = await this.database.transaction(async (tx) => {
      const now = new Date();
      const inserted = await tx
        .insert(systemMailCampaigns)
        .values({
          id: requestId,
          creationFingerprint: fingerprint,
          createdBy: actorId,
          title: finalTitle,
          content: finalContent,
          rewardSelections: input.rewardSelections,
          conditions,
          startsAt: now,
          endsAt: new Date(now.getTime() + 1000),
          publishedAt: now,
          status: 'stopped',
        })
        .onConflictDoNothing({ target: systemMailCampaigns.id })
        .returning({ id: systemMailCampaigns.id });
      const [record] = await tx
        .select()
        .from(systemMailCampaigns)
        .where(eq(systemMailCampaigns.id, requestId));
      if (
        !record ||
        record.createdBy !== actorId ||
        record.creationFingerprint !== fingerprint
      )
        return { conflict: true as const };
      if (inserted.length) {
        for (const recipient of resolvedRecipients.recipients) {
          await MailService.sendCampaignRewardMail(
            {
              campaignId: requestId,
              cultivatorId: recipient.recipientKey,
              title: finalTitle,
              content: finalContent,
              attachments: materializeRewardAttachments(attachments, randomUUID),
            },
            tx,
          );
        }
      }
      const [count] = await tx
        .select({ total: sql<number>`count(*)::int` })
        .from(mails)
        .where(eq(mails.systemMailCampaignId, requestId));
      return {
        conflict: false as const,
        totalRecipients: count?.total ?? 0,
        replayed: !inserted.length,
      };
    });
    if (outcome.conflict)
      throw new HttpException({ error: '此请求已用于其他内容，请重新打开赠送窗口' }, 409);
    return {
      success: true,
      totalRecipients: outcome.totalRecipients,
      replayed: outcome.replayed,
      mailType: attachments.length ? 'reward' : 'system',
      rewardSummary: summarizeMailAttachments(attachments),
    };
  }
}
