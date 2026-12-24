import { db, type DbTransaction } from '@server/lib/drizzle/db.js';
import { cultivators } from '@server/lib/drizzle/schema.js';
import { npcActionLogs, npcActors, npcAdminAudit, npcWorldSettings } from '@server/lib/drizzle/schema.js';
import { getRealmStageUnallocatedAttributeBudget } from '@daoyou/game-rules/progression/attributes';
import { DEFAULT_NPC_SETTINGS, NPC_MAX_ACTORS, NpcSettingsSchema, npcDay, type NpcDashboard, type NpcSettings } from '@daoyou/contracts/admin/npc-actors';
import { generateAttributes, generateSpiritualRoots } from '@daoyou/game-rules/character/creation-roll';
import type { Cultivator } from '@daoyou/game-domain/character';
import { and, asc, desc, eq, sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { executeCultivatorCreationCommand } from '@server/genesis/application/CultivatorCreationApplicationService.js';
import { FateEngine } from '@server/reshape/application/FateEngine.js';

export class NpcAdminError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 404 | 409 = 400,
  ) {
    super(message);
  }
}
export async function ensureNpcSettings(tx: DbTransaction) {
  await tx
    .insert(npcWorldSettings)
    .values({ id: 'world', config: DEFAULT_NPC_SETTINGS })
    .onConflictDoNothing();
}
export async function getNpcDashboard(): Promise<NpcDashboard> {
  const [row] = await db
    .select()
    .from(npcWorldSettings)
    .where(eq(npcWorldSettings.id, 'world'));
  const rows = await db
    .select({
      actor: npcActors,
      name: cultivators.name,
      realm: cultivators.realm,
      realmStage: cultivators.realm_stage,
      status: cultivators.status,
    })
    .from(npcActors)
    .innerJoin(cultivators, eq(cultivators.id, npcActors.cultivatorId))
    .orderBy(asc(npcActors.createdAt));
  const logs = await db
    .select({
      id: npcActionLogs.id,
      actorName: cultivators.name,
      kind: npcActionLogs.kind,
      status: npcActionLogs.status,
      summary: npcActionLogs.summary,
      createdAt: npcActionLogs.createdAt,
    })
    .from(npcActionLogs)
    .innerJoin(npcActors, eq(npcActors.id, npcActionLogs.actorId))
    .innerJoin(cultivators, eq(cultivators.id, npcActors.cultivatorId))
    .orderBy(desc(npcActionLogs.createdAt))
    .limit(50);
  const day = npcDay(new Date());
  return {
    settings: {
      ...NpcSettingsSchema.parse(row?.config ?? DEFAULT_NPC_SETTINGS),
      version: row?.version ?? 1,
    },
    maxActors: NPC_MAX_ACTORS,
    actors: rows.map(({ actor: a, name, realm, realmStage, status }) => ({
      id: a.id,
      cultivatorId: a.cultivatorId,
      name,
      realm,
      realmStage,
      personality: a.personality,
      enabled: a.enabled,
      version: a.version,
      nextActionAt: a.nextActionAt.toISOString(),
      lastActionAt: a.lastActionAt?.toISOString() ?? null,
      lastSummary: a.lastSummary,
      lastError: a.lastError,
      actionsToday: a.day === day ? a.actionsToday : 0,
      listingsToday: a.day === day ? a.listingsToday : 0,
      rankingsToday: a.day === day ? a.rankingsToday : 0,
      state:
        status !== 'active'
          ? '道身已逝'
          : a.currentActionId
            ? '行动处理中'
            : a.enabled
              ? '等待行动'
              : '已暂停',
    })),
    logs: logs.map((l) => ({ ...l, createdAt: l.createdAt.toISOString() })),
  };
}
export async function updateNpcSettings(
  adminId: string,
  config: NpcSettings,
  version: number,
) {
  const parsed = NpcSettingsSchema.parse(config);
  await db.transaction(async (tx) => {
    await ensureNpcSettings(tx);
    const [updated] = await tx
      .update(npcWorldSettings)
      .set({
        config: parsed,
        updatedBy: adminId,
        updatedAt: new Date(),
        version: sql`${npcWorldSettings.version}+1`,
      })
      .where(
        and(
          eq(npcWorldSettings.id, 'world'),
          eq(npcWorldSettings.version, version),
        ),
      )
      .returning({ id: npcWorldSettings.id });
    if (!updated) throw new NpcAdminError('配置已变化，请刷新后再保存', 409);
    await tx.insert(npcAdminAudit).values({
      adminId,
      action: 'settings',
      details: { config: parsed, version },
    });
  });
}
export async function updateNpcActor(
  adminId: string,
  id: string,
  enabled: boolean,
  version: number,
) {
  await db.transaction(async (tx) => {
    const [actor] = await tx
      .select()
      .from(npcActors)
      .where(eq(npcActors.id, id))
      .for('update');
    if (!actor) throw new NpcAdminError('修士不存在', 404);
    if (actor.version !== version)
      throw new NpcAdminError('角色状态已变化，请刷新后重试', 409);
    if (
      enabled &&
      actor.currentActionId &&
      actor.leaseUntil &&
      actor.leaseUntil.getTime() > Date.now()
    )
      throw new NpcAdminError('该角色仍有行动正在结束，请稍后恢复', 409);
    if (enabled && actor.currentActionId) {
      await tx
        .update(npcActionLogs)
        .set({
          status: 'interrupted',
          summary: '管理员核对后恢复；原行动结果未确认，不重复执行',
          finishedAt: new Date(),
        })
        .where(
          and(
            eq(npcActionLogs.id, actor.currentActionId),
            eq(npcActionLogs.status, 'running'),
          ),
        );
    }
    await tx
      .update(npcActors)
      .set({
        enabled,
        version: actor.version + 1,
        ...(enabled
          ? {
              currentActionId: null,
              leaseUntil: null,
              lastError: null,
              nextActionAt: new Date(),
            }
          : {}),
      })
      .where(eq(npcActors.id, id));
    await tx.insert(npcAdminAudit).values({
      adminId,
      action: enabled ? 'resume' : 'pause',
      details: { actorId: id, previousActionId: actor.currentActionId },
    });
  });
}
const surnames = [
  '沈',
  '顾',
  '陆',
  '苏',
  '林',
  '温',
  '许',
  '柳',
  '江',
  '白',
  '叶',
  '宁',
  '程',
  '谢',
  '秦',
  '孟',
  '萧',
  '周',
  '云',
  '方',
];
const givenNames = [
  '听澜',
  '知微',
  '怀瑾',
  '望舒',
  '清和',
  '照川',
  '书玄',
  '沐风',
  '晚棠',
  '行舟',
  '云岫',
  '寒溪',
  '景明',
  '青禾',
  '长庚',
  '若衡',
  '澄心',
  '问竹',
  '玄音',
  '映雪',
];
const personalities = ['勤修', '游历', '争胜', '经商'] as const;
async function uniqueName(tx: DbTransaction) {
  for (let attempt = 0; attempt < 80; attempt++) {
    const name =
      surnames[Math.floor(Math.random() * surnames.length)] +
      givenNames[Math.floor(Math.random() * givenNames.length)];
    const [found] = await tx
      .select({ id: cultivators.id })
      .from(cultivators)
      .where(eq(cultivators.name, name))
      .limit(1);
    if (!found) return name;
  }
  throw new NpcAdminError('暂时无法生成不重名的道号，请重试');
}
export async function createNpcActors(
  adminId: string,
  count: number,
  requestId: string,
) {
  if (!Number.isSafeInteger(count) || count < 1 || count > 10)
    throw new NpcAdminError('每次可创建1至10位修士');
  return db.transaction(async (tx) => {
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended('npc-creation',0))`,
    );
    const [receipt] = await tx
      .select()
      .from(npcAdminAudit)
      .where(eq(npcAdminAudit.requestId, requestId));
    if (receipt) {
      const detail = receipt.details as { count?: number };
      if (
        receipt.adminId !== adminId ||
        receipt.action !== 'create' ||
        detail.count !== count
      )
        throw new NpcAdminError('创建请求已使用，请刷新后重试', 409);
      return;
    }
    const [{ total }] = await tx
      .select({ total: sql<number>`count(*)::int` })
      .from(npcActors);
    if (total + count > NPC_MAX_ACTORS)
      throw new NpcAdminError(`最多保留${NPC_MAX_ACTORS}位游历修士`);
    const ids: string[] = [];
    for (let i = 0; i < count; i++) {
      const userId = randomUUID(),
        personality =
          personalities[Math.floor(Math.random() * personalities.length)];
      const roots = generateSpiritualRoots(
        50 + Math.floor(Math.random() * 40),
        [],
      );
      const character: Cultivator = {
        name: await uniqueName(tx),
        gender: Math.random() < 0.5 ? '男' : '女',
        realm: '炼气',
        realm_stage: '初期',
        age: 18,
        lifespan: 100,
        origin: '山野散修',
        personality,
        background: '访山寻道，随缘修行。',
        attributes: generateAttributes(),
        unallocated_attribute_points: getRealmStageUnallocatedAttributeBudget(
          '炼气',
          '初期',
        ),
        playerRace: 'human',
        spiritual_roots: roots,
        pre_heaven_fates: (await FateEngine.generateCandidatePool()).slice(
          0,
          3,
        ),
        inventory: { artifacts: [], consumables: [], materials: [] },
        equipped: { weapon: null, armor: null, accessory: null },
        spirit_stones: 0,
      };
      const created = await executeCultivatorCreationCommand(
        userId,
        character,
        tx,
      );
      const [actor] = await tx
        .insert(npcActors)
        .values({
          cultivatorId: created.cultivatorId,
          userId,
          personality,
          day: npcDay(new Date()),
          createdBy: adminId,
          spawnRequestId: requestId,
          nextActionAt: new Date(Date.now() + i * 60_000),
        })
        .returning({ id: npcActors.id });
      ids.push(actor.id);
    }
    await tx.insert(npcAdminAudit).values({
      adminId,
      action: 'create',
      requestId,
      details: { count, actorIds: ids },
    });
  });
}
