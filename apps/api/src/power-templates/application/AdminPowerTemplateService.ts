import { db, type DbExecutor, type DbTransaction } from '@server/lib/drizzle/db.js';
import * as schema from '@server/lib/drizzle/schema.js';
import { invalidateActiveCultivatorRef } from '@server/lib/auth/activeCultivator.js';
import { readCharacterManuals } from '@server/lib/repositories/characterLoadoutRepository.js';
import { stripExpCapForStorage } from '@daoyou/game-rules/cultivation';
import { buildAdminPowerTemplateGrowth } from '@daoyou/game-rules/power-templates/growth';
import { buildAdminPowerTemplateManuals, planAdminPowerTemplateEquipment, type AdminPowerManualReserve } from '@daoyou/game-rules/power-templates/build';
import { QI_MAX } from '@daoyou/game-content/qi/config';
import type { AdminPowerTemplateApply, AdminPowerTemplateCatalog, AdminPowerTemplateHistoryItem, AdminPowerTemplatePlayer, AdminPowerTemplatePreview, AdminPowerTemplateRestore, AdminPowerTemplateSelection } from '@daoyou/contracts/admin/power-templates';
import type { ResourceChangeDescriptor } from '@daoyou/contracts/resources';
import type { DaoEquipmentInstanceV1, DaoEquipmentLoadoutV1 } from '@daoyou/game-domain/equipment';
import type { CultivatorManualStateV1 } from '@daoyou/game-domain/manuals';
import { CHARACTER_MANUALS_V1 } from '@daoyou/game-content/manuals';
import type { InventoryItem } from '@daoyou/game-domain/inventory';
import { projectCharacterDisplaySnapshot } from '@daoyou/game-rules/character/display';
import type { CultivatorCondition } from '@daoyou/game-domain/condition';
import { REALM_STAGE_VALUES, REALM_VALUES, type RealmStage, type RealmType } from '@daoyou/constants/realms';
import type { PreHeavenFate } from '@daoyou/game-domain/character';
import { and, asc, desc, eq, ilike, or, sql } from 'drizzle-orm';
import { createHash, randomUUID } from 'node:crypto';
import { generateAdminPowerTemplateProducts } from '@server/power-templates/application/AdminPowerTemplateProducts.js';
import { applyAdminPowerTemplateSect, loadAdminPowerTemplateSect, type AdminPowerTemplateSectSnapshot } from '@server/power-templates/application/AdminPowerTemplateSect.js';
import { hasActiveCombat } from '@server/combat/application/CombatOccupancy.js';
import { refreshCombatV6CharacterResources } from '@server/combat/character-resources.js';
import { playerCommandExecutor } from '@server/player/application/state/CommandExecutors.js';
import { ConditionService } from '@server/cultivator/application/ConditionService.js';
import { buildFallbackFateName, buildFateEffectEntry, buildPresetFateDescription, getFateRollVersion, getPositiveFateEffects } from '@server/reshape/application/FateFragmentRegistry.js';
import { inventoryItemOf, saveInventoryPlan } from '@server/inventory/operations.js';

const VERSION = 'rules-legal-balanced-v6-1';
const NOTES = [
  '均衡模板使用境界六维总预算，不能同时把每项属性都加到单项极限。',
  '单雷变异灵根、三种不重复的神品正面气运；采用当前规则上限，并补足气血、法力与天地灵气。',
  '六部位道装采用 V6 已开放的器阶、器胚、附灵、器蕴、器诀及双孔阵纹上限；目前道装开放至化神，个人功法开放至元婴。',
  '原道装保留，相同方案优先复用；卸下道装占用背包格位，容量不足时整笔操作不执行。',
  '保留已学功法与合法激活选择；降境界超出开放槽位的功法存入审计快照，之后套用高境界方案时自动接回。',
  '不增加灵石、声望、宗门公共设施或无明确有限上限的生活资源；寿元和年龄保持原值。',
  '恢复仅允许套用后相关数据未变化时执行；恢复前的新增道装保留在仓库。旧战斗版本历史仅供审计。',
];
const PROFILE_KEYS = [
  'realm',
  'realm_stage',
  'vitality',
  'strength',
  'spirit',
  'endurance',
  'speed',
  'willpower',
  'unallocatedAttributePoints',
  'qi',
  'condition',
  'cultivation_progress',
] as const;
type Profile = Pick<
  typeof schema.cultivators.$inferSelect,
  (typeof PROFILE_KEYS)[number]
>;
type Root = Pick<
  typeof schema.spiritualRoots.$inferSelect,
  'id' | 'element' | 'strength' | 'marrowWashBonus' | 'grade'
>;
type Fate = Pick<
  typeof schema.preHeavenFates.$inferSelect,
  'id' | 'name' | 'quality' | 'details' | 'description'
>;
type EquipmentSlot = Pick<
  typeof schema.cultivatorEquipmentSlots.$inferSelect,
  'slot' | 'equipmentInstanceId'
>;
type BagReservation = {
  id: string;
  slotIndex: number | null;
  revision: number;
};
type Snapshot = {
  profile: Profile;
  roots: Root[];
  fates: Fate[];
  equipment: InventoryItem[];
  equipmentSlots: EquipmentSlot[];
  bagReservations: BagReservation[];
  manuals: CultivatorManualStateV1;
  sect: AdminPowerTemplateSectSnapshot;
};
type AuditSnapshot = {
  version: typeof VERSION;
  before: Snapshot;
  generatedIds: string[];
  beforeReserve: AdminPowerManualReserve;
  manualReserve: AdminPowerManualReserve;
};
export class AdminPowerTemplateError extends Error {
  constructor(
    public readonly status: 400 | 404 | 409,
    message: string,
  ) {
    super(message);
  }
}
function stable(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stable);
  if (value instanceof Date) return value.toISOString();
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value)
        .filter(([, v]) => v !== undefined)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, v]) => [key, stable(v)]),
    );
  return value;
}
function fingerprint(value: unknown) {
  return createHash('sha256')
    .update(JSON.stringify(stable(value)))
    .digest('hex');
}
function profileFrom(row: typeof schema.cultivators.$inferSelect): Profile {
  return Object.fromEntries(
    PROFILE_KEYS.map((key) => [key, row[key]]),
  ) as Profile;
}
function invalidations(): ResourceChangeDescriptor[] {
  return (
    [
      'player.profile',
      'player.condition',
      'player.progress',
      'player.currency',
      'inventory.bag',
      'player.sect-combat',
      'sect.membership',
    ] as const
  ).map((resourceTopic) => ({
    resourceTopic,
    eventType: 'player.configuration.changed',
    operation: 'invalidate',
  }));
}
async function loadSnapshot(
  cultivatorId: string,
  realm: RealmType,
  stage: RealmStage,
  q: DbExecutor,
) {
  const [row] = await q
    .select()
    .from(schema.cultivators)
    .where(eq(schema.cultivators.id, cultivatorId))
    .limit(1);
  if (!row || row.status !== 'active')
    throw new AdminPowerTemplateError(404, '未找到可操作的在世角色');
  const roots = await q
    .select({
      id: schema.spiritualRoots.id,
      element: schema.spiritualRoots.element,
      strength: schema.spiritualRoots.strength,
      marrowWashBonus: schema.spiritualRoots.marrowWashBonus,
      grade: schema.spiritualRoots.grade,
    })
    .from(schema.spiritualRoots)
    .where(eq(schema.spiritualRoots.cultivatorId, cultivatorId))
    .orderBy(asc(schema.spiritualRoots.id));
  const fates = await q
    .select({
      id: schema.preHeavenFates.id,
      name: schema.preHeavenFates.name,
      quality: schema.preHeavenFates.quality,
      details: schema.preHeavenFates.details,
      description: schema.preHeavenFates.description,
    })
    .from(schema.preHeavenFates)
    .where(eq(schema.preHeavenFates.cultivatorId, cultivatorId))
    .orderBy(asc(schema.preHeavenFates.id));
  const equipment = (
    await q
      .select()
      .from(schema.inventoryItems)
      .where(
        and(
          eq(schema.inventoryItems.cultivatorId, cultivatorId),
          eq(schema.inventoryItems.definitionId, 'equipment.v6'),
        ),
      )
      .orderBy(asc(schema.inventoryItems.id))
  ).map(inventoryItemOf);
  const equipmentSlots = await q
    .select({
      slot: schema.cultivatorEquipmentSlots.slot,
      equipmentInstanceId: schema.cultivatorEquipmentSlots.equipmentInstanceId,
    })
    .from(schema.cultivatorEquipmentSlots)
    .where(eq(schema.cultivatorEquipmentSlots.cultivatorId, cultivatorId))
    .orderBy(asc(schema.cultivatorEquipmentSlots.slot));
  const bagReservations = await q
    .select({
      id: schema.inventoryItems.id,
      slotIndex: schema.inventoryItems.slotIndex,
      revision: schema.inventoryItems.revision,
    })
    .from(schema.inventoryItems)
    .where(
      and(
        eq(schema.inventoryItems.cultivatorId, cultivatorId),
        eq(schema.inventoryItems.location, 'bag'),
        sql`${schema.inventoryItems.definitionId} <> 'equipment.v6'`,
      ),
    )
    .orderBy(asc(schema.inventoryItems.id));
  const manuals = await readCharacterManuals(cultivatorId, q);
  manuals.learned.sort((a, b) => a.manualId.localeCompare(b.manualId));
  manuals.build.slots.sort((a, b) => a.slot - b.slot);
  const sect = await loadAdminPowerTemplateSect(cultivatorId, realm, stage, q);
  const snapshot: Snapshot = {
    profile: profileFrom(row),
    roots,
    fates,
    equipment,
    equipmentSlots,
    bagReservations,
    manuals,
    sect: sect.before,
  };
  return { row, snapshot, sect };
}
async function loadManualReserve(
  cultivatorId: string,
  q: DbExecutor,
): Promise<AdminPowerManualReserve> {
  const [latest] = await q
    .select({ snapshot: schema.adminPowerTemplateHistory.beforeSnapshot })
    .from(schema.adminPowerTemplateHistory)
    .where(
      and(
        eq(schema.adminPowerTemplateHistory.cultivatorId, cultivatorId),
        sql`${schema.adminPowerTemplateHistory.beforeSnapshot}->>'version' = ${VERSION}`,
      ),
    )
    .orderBy(
      desc(schema.adminPowerTemplateHistory.createdAt),
      desc(schema.adminPowerTemplateHistory.id),
    )
    .limit(1);
  if (!latest) return [];
  const audit = latest.snapshot as AuditSnapshot;
  if (!Array.isArray(audit.manualReserve))
    throw new AdminPowerTemplateError(
      409,
      '功法暂存记录不完整，请先修复审计数据',
    );
  return structuredClone(audit.manualReserve);
}
function templateFates(): Omit<Fate, 'id'>[] {
  return ['natural-recovery', 'breakthrough-bonus', 'toxicity-mitigation'].map(
    (id) => {
      const effect = getPositiveFateEffects().find((entry) => entry.id === id);
      if (!effect) throw new Error('模板气运配置缺失');
      const entry = buildFateEffectEntry(effect, '神品', () =>
        effect.valueKind === 'multiplier_down' ? 0 : 1,
      );
      const fate: PreHeavenFate = {
        name: buildFallbackFateName(effect, '神品'),
        quality: '神品',
        description: buildPresetFateDescription(effect, '神品', entry),
        effects: [entry],
        generationModel: {
          version: getFateRollVersion(),
          rollVersion: getFateRollVersion(),
          quality: '神品',
          effectIds: [id],
          compositionHash: createHash('sha1')
            .update(
              JSON.stringify({
                quality: '神品',
                category: 'single_positive',
                effectIds: [id],
              }),
            )
            .digest('hex')
            .slice(0, 12),
          category: 'single_positive',
        },
      };
      return {
        name: fate.name,
        quality: '神品',
        description: fate.description ?? null,
        details: {
          effects: fate.effects,
          generationModel: fate.generationModel,
        },
      };
    },
  );
}
async function mutationBlockers(
  cultivatorId: string,
  q: DbExecutor,
): Promise<string[]> {
  const [run] = await q
    .select({ id: schema.dungeonRuns.id })
    .from(schema.dungeonRuns)
    .where(
      and(
        eq(schema.dungeonRuns.cultivatorId, cultivatorId),
        sql`${schema.dungeonRuns.status} <> 'FINISHED'`,
      ),
    )
    .limit(1);
  if (run) return ['角色正在历练或秘境中，请先结束本次历练。'];
  if (await hasActiveCombat(cultivatorId, { executor: q }))
    return ['角色正在战斗或结算，请结束后重试。'];
  return [];
}
async function prepare(input: AdminPowerTemplateSelection, q: DbExecutor) {
  const current = await loadSnapshot(
    input.cultivatorId,
    input.realm,
    input.stage,
    q,
  );
  const reserve = await loadManualReserve(input.cultivatorId, q);
  const growth = buildAdminPowerTemplateGrowth(input.realm, input.stage);
  const products = generateAdminPowerTemplateProducts(
    input.realm,
    input.stage,
    '雷',
  );
  const items = planAdminPowerTemplateEquipment(
    current.snapshot.equipment,
    current.snapshot.bagReservations.flatMap((item) =>
      item.slotIndex === null ? [] : [item.slotIndex],
    ),
    products,
  );
  const manuals = buildAdminPowerTemplateManuals(
    current.snapshot.manuals,
    input.realm,
    reserve,
  );
  const blockers = [
    ...current.sect.blockers,
    ...items.blockers,
    ...(await mutationBlockers(input.cultivatorId, q)),
  ];
  const rawCondition = structuredClone(current.snapshot.profile.condition) as
    CultivatorCondition | undefined;
  const facts = {
    id: input.cultivatorId,
    name: current.row.name,
    realm: input.realm,
    realm_stage: input.stage,
    attributes: growth.attributes,
    condition: rawCondition,
  };
  const condition = ConditionService.normalizeCondition(
    facts,
    rawCondition,
    new Date(0),
  );
  condition.tracks.bodyCultivation = growth.bodyCultivation;
  condition.tracks.marrowWash = growth.marrowWash;
  const build = {
    equipment: Object.fromEntries(
      products.map((item) => [item.slot, item]),
    ) as DaoEquipmentLoadoutV1,
    manuals: manuals.state,
    sect: current.sect.after.progress?.activePathId
      ? current.sect.after.progress
      : undefined,
  };
  const projection = projectCharacterDisplaySnapshot(
    { ...facts, condition },
    build,
  );
  condition.resources = {
    hp: { current: projection.attrs.maxHp, max: projection.attrs.maxHp },
    mp: { current: projection.attrs.maxMp, max: projection.attrs.maxMp },
  };
  const nextProfile: Profile = {
    ...growth.attributes,
    realm: input.realm,
    realm_stage: input.stage,
    unallocatedAttributePoints: 0,
    qi: Math.max(QI_MAX, current.row.qi),
    condition,
    cultivation_progress: stripExpCapForStorage(growth.cultivationProgress),
  };
  const roots: Omit<Root, 'id'>[] = [
    {
      element: '雷',
      strength: 100,
      marrowWashBonus: growth.marrowWash.breakthroughs,
      grade: '变异灵根',
    },
  ];
  const fates = templateFates();
  const token = fingerprint({
    version: VERSION,
    selection: input,
    before: current.snapshot,
    reserve,
    nextProfile,
    roots,
    fates,
    products,
    manuals,
    sect: current.sect.after,
  });
  const rows = [
    {
      label: '天地灵气',
      before: String(current.row.qi),
      after: String(nextProfile.qi),
    },
    {
      label: '境界',
      before: current.row.realm + '·' + current.row.realm_stage,
      after: input.realm + '·' + input.stage,
    },
    ...(
      [
        'vitality',
        'strength',
        'spirit',
        'endurance',
        'speed',
        'willpower',
      ] as const
    ).map((key, index) => ({
      label: ['体魄', '力量', '灵力', '耐力', '速度', '意志'][index],
      before: String(current.row[key]),
      after: String(growth.attributes[key]),
    })),
    {
      label: '修为',
      before: String(
        (current.row.cultivation_progress as { cultivation_exp?: number })
          ?.cultivation_exp ?? 0,
      ),
      after: String(growth.cultivationProgress.cultivation_exp),
    },
    {
      label: '洗髓',
      before: String(rawCondition?.tracks?.marrowWash?.level ?? 0),
      after:
        'Lv.' +
        growth.marrowWash.level +
        ' / ' +
        growth.marrowWash.breakthroughs +
        '重',
    },
    {
      label: '炼体',
      before: rawCondition?.tracks?.bodyCultivation?.realm ?? '未炼体',
      after: growth.bodyCultivation.realm + '，五项 Lv.' + growth.bodyTrackCap,
    },
    {
      label: '灵根',
      before:
        current.snapshot.roots
          .map(
            (root) =>
              root.element + ' ' + (root.strength + root.marrowWashBonus),
          )
          .join('、') || '无',
      after: '雷变异灵根 ' + (100 + growth.marrowWash.breakthroughs),
    },
    {
      label: '气运',
      before:
        current.snapshot.fates.map((fate) => fate.name).join('、') || '无',
      after: fates.map((fate) => fate.name).join('、'),
    },
    {
      label: '气血 / 法力',
      before:
        String(rawCondition?.resources?.hp?.current ?? 0) +
        ' / ' +
        String(rawCondition?.resources?.mp?.current ?? 0),
      after: projection.attrs.maxHp + ' / ' + projection.attrs.maxMp,
    },
    {
      label: '个人功法激活槽',
      before: String(current.snapshot.manuals.build.slots.length),
      after: String(manuals.state.build.slots.length),
    },
    {
      label: '暂存高境功法',
      before: String(reserve.length),
      after: String(manuals.reserve.length),
    },
  ];
  const preview: AdminPowerTemplatePreview = {
    cultivatorId: input.cultivatorId,
    playerName: current.row.name,
    realm: input.realm,
    stage: input.stage,
    previewToken: token,
    sections: [
      { title: '根基与修炼', rows },
      { title: '宗门个人修炼', rows: current.sect.rows },
    ],
    blockers,
    notes: [...NOTES, ...current.sect.notes],
    products: [
      ...products.map((item) => ({
        name: item.name,
        productType: 'artifact',
        quality: 'V6道装',
        slot: item.slot,
      })),
      ...manuals.state.build.slots.map((slot) => {
        const definition = CHARACTER_MANUALS_V1.find(
          (item) => item.id === slot.manualId,
        )!;
        const level = manuals.state.learned.find(
          (item) => item.manualId === slot.manualId,
        )!.level;
        return {
          name: definition.name,
          productType: 'gongfa',
          quality: 'Lv.' + level,
          slot: null,
        };
      }),
    ],
  };
  return {
    current,
    reserve,
    growth,
    products,
    items,
    manuals,
    nextProfile,
    roots,
    fates,
    preview,
  };
}
export function getAdminPowerTemplateCatalog(): AdminPowerTemplateCatalog {
  return {
    templates: REALM_VALUES.flatMap((realm) =>
      REALM_STAGE_VALUES.map((stage) => {
        const growth = buildAdminPowerTemplateGrowth(realm, stage);
        return { id: growth.id, label: growth.label, realm, stage };
      }),
    ),
    notes: NOTES,
  };
}
export async function searchAdminPowerTemplatePlayers(
  query: string,
): Promise<AdminPowerTemplatePlayer[]> {
  const search = query.replace(/[\\%_]/g, '\\$&');
  return db
    .select({
      id: schema.cultivators.id,
      userId: schema.cultivators.userId,
      name: schema.cultivators.name,
      realm: schema.cultivators.realm,
      stage: schema.cultivators.realm_stage,
    })
    .from(schema.cultivators)
    .where(
      and(
        eq(schema.cultivators.status, 'active'),
        query
          ? or(
              ilike(schema.cultivators.name, '%' + search + '%'),
              sql`${schema.cultivators.id}::text = ${query}`,
              sql`${schema.cultivators.userId}::text = ${query}`,
            )
          : undefined,
      ),
    )
    .orderBy(desc(schema.cultivators.updatedAt))
    .limit(20);
}
export async function previewAdminPowerTemplate(
  input: AdminPowerTemplateSelection,
) {
  return db.transaction(async (tx) => (await prepare(input, tx)).preview, {
    isolationLevel: 'repeatable read',
    accessMode: 'read only',
  });
}
async function writeProfile(
  cultivatorId: string,
  profile: Profile,
  roots: Omit<Root, 'id'>[] | Root[],
  fates: Omit<Fate, 'id'>[] | Fate[],
  tx: DbTransaction,
) {
  const condition = structuredClone(
    profile.condition,
  ) as CultivatorCondition | null;
  if (condition)
    condition.timestamps = {
      ...condition.timestamps,
      lastRecoveryAt: new Date().toISOString(),
    };
  await tx
    .update(schema.cultivators)
    .set({ ...profile, condition })
    .where(eq(schema.cultivators.id, cultivatorId));
  await tx
    .delete(schema.spiritualRoots)
    .where(eq(schema.spiritualRoots.cultivatorId, cultivatorId));
  if (roots.length)
    await tx
      .insert(schema.spiritualRoots)
      .values(roots.map((row) => ({ ...row, cultivatorId })));
  await tx
    .delete(schema.preHeavenFates)
    .where(eq(schema.preHeavenFates.cultivatorId, cultivatorId));
  if (fates.length)
    await tx
      .insert(schema.preHeavenFates)
      .values(fates.map((row) => ({ ...row, cultivatorId })));
}
async function writeManuals(
  cultivatorId: string,
  state: CultivatorManualStateV1,
  revision: number,
  tx: DbTransaction,
) {
  await tx
    .insert(schema.cultivatorManualStates)
    .values({ cultivatorId, revision, learned: state.learned })
    .onConflictDoUpdate({
      target: schema.cultivatorManualStates.cultivatorId,
      set: { revision, learned: state.learned },
    });
  await tx
    .delete(schema.cultivatorManualSlots)
    .where(eq(schema.cultivatorManualSlots.cultivatorId, cultivatorId));
  if (state.build.slots.length)
    await tx
      .insert(schema.cultivatorManualSlots)
      .values(state.build.slots.map((slot) => ({ ...slot, cultivatorId })));
}
async function writeEquipment(
  cultivatorId: string,
  before: InventoryItem[],
  after: InventoryItem[],
  slots: EquipmentSlot[],
  tx: DbTransaction,
) {
  await tx
    .delete(schema.cultivatorEquipmentSlots)
    .where(eq(schema.cultivatorEquipmentSlots.cultivatorId, cultivatorId));
  await saveInventoryPlan(cultivatorId, before, after, tx);
  if (slots.length)
    await tx
      .insert(schema.cultivatorEquipmentSlots)
      .values(slots.map((slot) => ({ ...slot, cultivatorId })));
}
export async function applyAdminPowerTemplate(
  input: AdminPowerTemplateApply,
  actorUserId: string,
) {
  const [owner] = await db
    .select({ userId: schema.cultivators.userId })
    .from(schema.cultivators)
    .where(eq(schema.cultivators.id, input.cultivatorId));
  if (!owner) throw new AdminPowerTemplateError(404, '角色不存在');
  const committed = await playerCommandExecutor.executeWithLock({
    userId: owner.userId,
    cultivatorId: input.cultivatorId,
    source: 'admin_power_template_apply',
    requestId: input.requestId,
    idempotency: {
      key: input.requestId,
      fingerprint: fingerprint({ input, actorUserId }),
    },
    command: async (tx) => {
      const prepared = await prepare(
        {
          cultivatorId: input.cultivatorId,
          realm: input.realm,
          stage: input.stage,
        },
        tx,
      );
      if (prepared.preview.previewToken !== input.previewToken)
        throw new AdminPowerTemplateError(
          409,
          '角色或规则已变化，请重新预览后套用',
        );
      if (prepared.preview.blockers.length)
        throw new AdminPowerTemplateError(
          409,
          prepared.preview.blockers.join('；'),
        );
      const historyId = randomUUID();
      const identityMap = new Map(
        prepared.items.generatedIds.map((id) => [id, randomUUID()]),
      );
      const afterItems = prepared.items.after.map((item) => {
        const id = identityMap.get(item.id);
        return id
          ? {
              ...item,
              id,
              instanceData: {
                ...(item.instanceData as DaoEquipmentInstanceV1),
                id,
                createdAt: new Date().toISOString(),
              },
            }
          : item;
      });
      const slots = prepared.items.slots.map((slot) => ({
        ...slot,
        equipmentInstanceId:
          identityMap.get(slot.equipmentInstanceId) ?? slot.equipmentInstanceId,
      }));
      await writeProfile(
        input.cultivatorId,
        prepared.nextProfile,
        prepared.roots,
        prepared.fates,
        tx,
      );
      await writeEquipment(
        input.cultivatorId,
        prepared.current.snapshot.equipment,
        afterItems,
        slots,
        tx,
      );
      await writeManuals(
        input.cultivatorId,
        prepared.manuals.state,
        prepared.current.snapshot.manuals.revision + 1,
        tx,
      );
      await applyAdminPowerTemplateSect(
        input.cultivatorId,
        prepared.current.sect.after,
        tx,
      );
      // Record the committed V6 resource limits in the audit fingerprint.
      await refreshCombatV6CharacterResources(input.cultivatorId, tx);
      const after = await loadSnapshot(
        input.cultivatorId,
        input.realm,
        input.stage,
        tx,
      );
      const audit: AuditSnapshot = {
        version: VERSION,
        before: prepared.current.snapshot,
        generatedIds: [...identityMap.values()],
        beforeReserve: prepared.reserve,
        manualReserve: prepared.manuals.reserve,
      };
      await tx.insert(schema.adminPowerTemplateHistory).values({
        id: historyId,
        requestId: input.requestId,
        actorUserId,
        cultivatorId: input.cultivatorId,
        action: 'apply',
        realm: input.realm,
        stage: input.stage,
        beforeSnapshot: audit,
        afterFingerprint: fingerprint(after.snapshot),
      });
      return {
        result: { historyId, cultivatorId: input.cultivatorId },
        resourceChanges: invalidations(),
      };
    },
  });
  await invalidateActiveCultivatorRef(owner.userId);
  return { ...committed.result, replayed: committed.state.replayed ?? false };
}
export async function restoreAdminPowerTemplate(
  input: AdminPowerTemplateRestore,
  actorUserId: string,
) {
  const [entry] = await db
    .select()
    .from(schema.adminPowerTemplateHistory)
    .where(eq(schema.adminPowerTemplateHistory.id, input.historyId));
  if (!entry || entry.action !== 'apply')
    throw new AdminPowerTemplateError(404, '未找到可恢复的套用记录');
  const audit = entry.beforeSnapshot as AuditSnapshot;
  if (audit?.version !== VERSION)
    throw new AdminPowerTemplateError(
      409,
      '该记录属于旧战斗规则，仅供审计，不能覆盖当前 V6 配置',
    );
  const [owner] = await db
    .select({ userId: schema.cultivators.userId })
    .from(schema.cultivators)
    .where(eq(schema.cultivators.id, entry.cultivatorId));
  if (!owner) throw new AdminPowerTemplateError(404, '角色不存在');
  const committed = await playerCommandExecutor.executeWithLock({
    userId: owner.userId,
    cultivatorId: entry.cultivatorId,
    source: 'admin_power_template_restore',
    requestId: input.requestId,
    idempotency: {
      key: input.requestId,
      fingerprint: fingerprint({ input, actorUserId }),
    },
    command: async (tx) => {
      const [previousRestore] = await tx
        .select({ id: schema.adminPowerTemplateHistory.id })
        .from(schema.adminPowerTemplateHistory)
        .where(eq(schema.adminPowerTemplateHistory.restoredFrom, entry.id))
        .limit(1);
      if (previousRestore)
        throw new AdminPowerTemplateError(409, '该记录已经恢复');
      const blockers = await mutationBlockers(entry.cultivatorId, tx);
      if (blockers.length)
        throw new AdminPowerTemplateError(409, blockers.join('；'));
      const current = await loadSnapshot(
        entry.cultivatorId,
        entry.realm as RealmType,
        entry.stage as RealmStage,
        tx,
      );
      if (fingerprint(current.snapshot) !== entry.afterFingerprint)
        throw new AdminPowerTemplateError(
          409,
          '套用后角色已修炼、换装或物品发生变化，不能覆盖后续进度',
        );
      const reserve = await loadManualReserve(entry.cultivatorId, tx);
      const original = new Map(
        audit.before.equipment.map((item) => [item.id, item]),
      );
      const afterItems = current.snapshot.equipment.map((item) => {
        const before = original.get(item.id);
        const restored = before
          ? { ...before, revision: item.revision }
          : { ...item, location: 'storage' as const, slotIndex: null };
        return fingerprint(restored) === fingerprint(item)
          ? item
          : { ...restored, revision: item.revision + 1 };
      });
      if (
        original.size !==
        afterItems.filter((item) => original.has(item.id)).length
      )
        throw new AdminPowerTemplateError(
          409,
          '原道装记录不完整，无法安全恢复',
        );
      await writeProfile(
        entry.cultivatorId,
        audit.before.profile,
        audit.before.roots,
        audit.before.fates,
        tx,
      );
      await writeEquipment(
        entry.cultivatorId,
        current.snapshot.equipment,
        afterItems,
        audit.before.equipmentSlots,
        tx,
      );
      await writeManuals(
        entry.cultivatorId,
        audit.before.manuals,
        current.snapshot.manuals.revision + 1,
        tx,
      );
      await applyAdminPowerTemplateSect(
        entry.cultivatorId,
        audit.before.sect,
        tx,
      );
      // Record the committed V6 resource limits in the audit fingerprint.
      await refreshCombatV6CharacterResources(entry.cultivatorId, tx);
      const after = await loadSnapshot(
        entry.cultivatorId,
        audit.before.profile.realm as RealmType,
        audit.before.profile.realm_stage as RealmStage,
        tx,
      );
      const historyId = randomUUID();
      await tx.insert(schema.adminPowerTemplateHistory).values({
        id: historyId,
        requestId: input.requestId,
        actorUserId,
        cultivatorId: entry.cultivatorId,
        action: 'restore',
        restoredFrom: entry.id,
        realm: audit.before.profile.realm,
        stage: audit.before.profile.realm_stage,
        beforeSnapshot: {
          version: VERSION,
          before: current.snapshot,
          generatedIds: [],
          beforeReserve: reserve,
          manualReserve: audit.beforeReserve,
        } satisfies AuditSnapshot,
        afterFingerprint: fingerprint(after.snapshot),
      });
      return {
        result: { historyId, cultivatorId: entry.cultivatorId },
        resourceChanges: invalidations(),
      };
    },
  });
  await invalidateActiveCultivatorRef(owner.userId);
  return { ...committed.result, replayed: committed.state.replayed ?? false };
}
export async function listAdminPowerTemplateHistory(
  cultivatorId: string,
): Promise<AdminPowerTemplateHistoryItem[]> {
  const rows = await db
    .select()
    .from(schema.adminPowerTemplateHistory)
    .where(eq(schema.adminPowerTemplateHistory.cultivatorId, cultivatorId))
    .orderBy(desc(schema.adminPowerTemplateHistory.createdAt))
    .limit(30);
  const restored = new Set(
    rows.flatMap((row) => (row.restoredFrom ? [row.restoredFrom] : [])),
  );
  return rows.map((row) => {
    const reason =
      row.action !== 'apply'
        ? '该记录是恢复操作'
        : restored.has(row.id)
          ? '该记录已经恢复'
          : (row.beforeSnapshot as AuditSnapshot)?.version !== VERSION
            ? '该记录属于旧战斗规则，仅供审计，不能覆盖当前 V6 配置'
            : undefined;
    return {
      id: row.id,
      action: row.action,
      realm: row.realm,
      stage: row.stage,
      createdAt: row.createdAt.toISOString(),
      actorUserId: row.actorUserId,
      restoredFrom: row.restoredFrom,
      restoreSupported: !reason,
      restoreBlockedReason: reason,
    };
  });
}
