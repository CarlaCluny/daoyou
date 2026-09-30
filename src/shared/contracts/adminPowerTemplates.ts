import {
  REALM_STAGE_VALUES,
  REALM_VALUES,
  type RealmStage,
  type RealmType,
} from '@shared/types/constants';
import { z } from 'zod';

export const AdminPowerTemplateSelectionSchema = z
  .object({
    cultivatorId: z.string().uuid(),
    realm: z.enum(REALM_VALUES),
    stage: z.enum(REALM_STAGE_VALUES),
  })
  .strict();
export const AdminPowerTemplateApplySchema =
  AdminPowerTemplateSelectionSchema.extend({
    previewToken: z.string().regex(/^[a-f0-9]{64}$/),
    requestId: z.string().uuid(),
  }).strict();
export const AdminPowerTemplateRestoreSchema = z
  .object({
    historyId: z.string().uuid(),
    requestId: z.string().uuid(),
  })
  .strict();
export const AdminPowerTemplatePlayersSchema = z.object({
  q: z.string().trim().max(100).default(''),
});
export const AdminPowerTemplateHistorySchema = z.object({
  cultivatorId: z.string().uuid(),
});
export type AdminPowerTemplateSelection = z.infer<
  typeof AdminPowerTemplateSelectionSchema
>;
export type AdminPowerTemplateApply = z.infer<
  typeof AdminPowerTemplateApplySchema
>;
export type AdminPowerTemplateRestore = z.infer<
  typeof AdminPowerTemplateRestoreSchema
>;
export interface AdminPowerTemplatePlayer {
  id: string;
  userId: string;
  name: string;
  realm: string;
  stage: string;
}
export interface AdminPowerTemplateCatalog {
  templates: Array<{
    id: string;
    label: string;
    realm: RealmType;
    stage: RealmStage;
  }>;
  notes: string[];
}
export interface AdminPowerTemplatePreview {
  cultivatorId: string;
  playerName: string;
  realm: RealmType;
  stage: RealmStage;
  previewToken: string;
  sections: Array<{
    title: string;
    rows: Array<{ label: string; before: string; after: string }>;
  }>;
  blockers: string[];
  notes: string[];
  products: Array<{
    name: string;
    productType: string;
    quality: string;
    slot: string | null;
  }>;
}
export interface AdminPowerTemplateHistoryItem {
  id: string;
  action: string;
  realm: string;
  stage: string;
  createdAt: string;
  actorUserId: string;
  restoredFrom: string | null;
  restoreSupported: boolean;
  restoreBlockedReason?: string;
}
export interface AdminPowerTemplateResult {
  historyId: string;
  cultivatorId: string;
  replayed?: boolean;
}
