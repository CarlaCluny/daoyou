import { z } from 'zod';

export const CreateTemplateSchema = z.object({
  channel: z.enum(['email', 'game_mail']),
  name: z.string().trim().min(1).max(120),
  subjectTemplate: z.string().trim().max(300).optional(),
  contentTemplate: z.string().trim().min(1).max(20000),
  defaultPayload: z
    .record(z.string(), z.union([z.string(), z.number()]))
    .default({}),
  status: z.enum(['active', 'disabled']).default('active'),
});

export const UpdateTemplateSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  channel: z.enum(['email', 'game_mail']).optional(),
  subjectTemplate: z.string().trim().max(300).optional(),
  contentTemplate: z.string().trim().min(1).max(20000).optional(),
  defaultPayload: z
    .record(z.string(), z.union([z.string(), z.number()]))
    .optional(),
  status: z.enum(['active', 'disabled']).optional(),
});
