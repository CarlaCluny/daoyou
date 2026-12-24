import { REALM_VALUES } from '@daoyou/constants/realms';
import { MailRewardSelectionsSchema } from '@daoyou/game-rules/rewards/materials';
import { z } from 'zod';

export const EmailBroadcastSchema = z
  .object({
    templateId: z.string().uuid().optional(),
    subject: z.string().trim().min(1).max(200).optional(),
    content: z.string().trim().min(1).max(10000).optional(),
    payload: z
      .record(z.string(), z.union([z.string(), z.number()]))
      .default({}),
    filters: z
      .object({
        registeredFrom: z.string().optional(),
        registeredTo: z.string().optional(),
        hasActiveCultivator: z.boolean().optional(),
        realmMin: z.enum(REALM_VALUES).optional(),
        realmMax: z.enum(REALM_VALUES).optional(),
      })
      .default({}),
    dryRun: z.boolean().optional().default(false),
  })
  .superRefine((value, ctx) => {
    if (!value.templateId && (!value.subject || !value.content)) {
      ctx.addIssue({
        code: 'custom',
        path: ['subject'],
        message: '未使用模板时，subject/content 必填',
      });
    }
  });

export const GameMailBroadcastSchema = z
  .object({
    requestId: z.uuid().optional(),
    templateId: z.string().uuid().optional(),
    title: z.string().trim().min(1).max(200).optional(),
    content: z.string().trim().min(1).max(10000).optional(),
    rewardSelections: MailRewardSelectionsSchema.default([]),
    payload: z
      .record(z.string(), z.union([z.string(), z.number()]))
      .default({}),
    filters: z
      .object({
        targetCultivatorId: z.string().uuid().optional(),
        cultivatorCreatedFrom: z.string().optional(),
        cultivatorCreatedTo: z.string().optional(),
        realmMin: z.enum(REALM_VALUES).optional(),
        realmMax: z.enum(REALM_VALUES).optional(),
      })
      .default({}),
    dryRun: z.boolean().optional().default(false),
  })
  .superRefine((value, ctx) => {
    if (!value.templateId && (!value.title || !value.content)) {
      ctx.addIssue({
        code: 'custom',
        path: ['title'],
        message: '未使用模板时，title/content 必填',
      });
    }
  });
