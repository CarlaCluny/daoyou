import { z } from 'zod';
export const NPC_MAX_ACTORS = 20;
export const NpcSettingsSchema = z
  .object({
    enabled: z.boolean(),
    intervalMinutes: z.number().int().min(5).max(180),
    actionsPerDay: z.number().int().min(1).max(48),
    listingsPerDay: z.number().int().min(0).max(5),
    rankingChallengesPerDay: z.number().int().min(0).max(5),
    secretRealmEnabled: z.boolean(),
    explorationEnabled: z.boolean(),
    rankingEnabled: z.boolean(),
    auctionEnabled: z.boolean(),
  })
  .strict();
export type NpcSettings = z.infer<typeof NpcSettingsSchema>;
export const DEFAULT_NPC_SETTINGS: NpcSettings = {
  enabled: false,
  intervalMinutes: 10,
  actionsPerDay: 24,
  listingsPerDay: 2,
  rankingChallengesPerDay: 2,
  secretRealmEnabled: true,
  explorationEnabled: true,
  rankingEnabled: true,
  auctionEnabled: true,
};
export const NpcSettingsUpdateSchema = NpcSettingsSchema.extend({
  version: z.number().int().positive(),
});
export const NpcCreateSchema = z
  .object({ count: z.number().int().min(1).max(10), requestId: z.uuid() })
  .strict();
export const NpcActorUpdateSchema = z
  .object({ enabled: z.boolean(), version: z.number().int().positive() })
  .strict();
export const NpcActionKindSchema = z.enum([
  'cultivate',
  'breakthrough',
  'yield',
  'realm_start',
  'realm_action',
  'realm_battle',
  'realm_continue',
  'realm_wait',
  'mail',
  'auction',
  'ranking',
  'ranking_recover',
  'sect_join',
  'rest',
]);
export type NpcActionKind = z.infer<typeof NpcActionKindSchema>;
export const NpcActionPlanSchema = z
  .object({
    kind: NpcActionKindSchema,
    summary: z.string().max(200),
    payload: z.record(z.string(), z.unknown()).default({}),
  })
  .strict();
export type NpcActionPlan = z.infer<typeof NpcActionPlanSchema>;
export interface NpcIdentity {
  userId: string;
  cultivatorId: string;
}
export interface NpcActionResult {
  summary: string;
  detail?: Record<string, unknown>;
}
export interface NpcActorView {
  id: string;
  cultivatorId: string;
  name: string;
  realm: string;
  realmStage: string;
  personality: string;
  enabled: boolean;
  version: number;
  nextActionAt: string;
  lastActionAt: string | null;
  lastSummary: string | null;
  lastError: string | null;
  actionsToday: number;
  listingsToday: number;
  rankingsToday: number;
  state: string;
}
export interface NpcLogView {
  id: string;
  actorName: string;
  kind: NpcActionKind;
  status: string;
  summary: string;
  createdAt: string;
}
export interface NpcDashboard {
  settings: NpcSettings & { version: number };
  actors: NpcActorView[];
  logs: NpcLogView[];
  maxActors: number;
}
export function npcDay(now: Date) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
}
