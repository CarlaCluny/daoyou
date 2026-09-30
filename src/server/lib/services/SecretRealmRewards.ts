import type { DbExecutor, DbTransaction } from '@server/lib/drizzle/db';
import { cultivators } from '@server/lib/drizzle/schema';
import { findPublishedItemLibraryByItemIds } from '@server/lib/repositories/itemLibraryRepository';
import { QI_OVERFLOW_MAX } from '@shared/config/qiSystem';
import { TIANLING_PILL } from '@shared/config/secretRealmPill';
import {
  DEFAULT_SECRET_REALM_REWARDS,
  SECRET_REALM_ATTRIBUTE_LABELS,
  SecretRealmAttributeSchema,
  SecretRealmRewardsSchema,
  type SecretRealmRewardPreview,
} from '@shared/contracts/secretRealmRewards';
import type {
  ResourceOperation,
  ResourceOperationResult,
} from '@shared/engine/resource/types';
import {
  attachmentsToResourceOperations,
  buildAttachmentFromItemLibraryEntry,
} from '@shared/lib/itemLibrary';
import { and, eq } from 'drizzle-orm';
import { QiService } from './QiService';
import { resourceEngine } from './resource/ResourceEngine';

export async function compileSecretRealmRewards(
  input: unknown,
  tx?: DbExecutor,
) {
  const rewards = SecretRealmRewardsSchema.parse(
    input ?? DEFAULT_SECRET_REALM_REWARDS,
  );
  const entries = await findPublishedItemLibraryByItemIds(
    rewards.flatMap((r) => (r.type === 'item' ? [r.itemId] : [])),
    tx,
  );
  const operations: ResourceOperation[] = [];
  const previews: SecretRealmRewardPreview[] = [];
  for (const reward of rewards) {
    if (reward.type === 'item') {
      const entry = entries.find((e) => e.itemId === reward.itemId);
      if (!entry) throw new Error('奖励道具不存在或已下架：' + reward.itemId);
      if (entry.type === 'artifact' && reward.quantity > 10)
        throw new Error('单项法宝奖励最多10件');
      const attachment = buildAttachmentFromItemLibraryEntry(
        entry,
        reward.quantity,
      );
      operations.push(...attachmentsToResourceOperations([attachment]));
      previews.push({
        type: entry.type,
        name: attachment.name,
        quantity: reward.quantity,
        description: entry.description ?? undefined,
      });
    } else if (reward.type === 'tianling_pill') {
      operations.push({
        type: 'consumable',
        value: reward.quantity,
        name: '天灵丹',
        data: structuredClone(TIANLING_PILL),
      });
      previews.push({
        type: reward.type,
        name: '天灵丹',
        quantity: reward.quantity,
        description: '服用后补满个人天地灵气。',
      });
    } else if (reward.type === 'attribute') {
      operations.push({
        type: 'attribute',
        value: reward.quantity,
        name: SECRET_REALM_ATTRIBUTE_LABELS[reward.attribute],
        metadata: { attribute: reward.attribute },
      });
      previews.push({
        type: reward.type,
        name: SECRET_REALM_ATTRIBUTE_LABELS[reward.attribute],
        quantity: reward.quantity,
        description: '增加基础属性',
      });
    } else {
      const name = {
        qi: '天地灵气',
        spirit_stones: '灵石',
        cultivation_exp: '修为',
        reputation: '声望',
      }[reward.type];
      operations.push({ type: reward.type, value: reward.quantity, name });
      previews.push({
        type: reward.type,
        name,
        quantity: reward.quantity,
        description:
          reward.type === 'qi'
            ? '按现有天地灵气上限补充，超出部分不再增加。'
            : undefined,
      });
    }
  }
  return { rewards, operations, previews };
}

// Called only under the existing dungeon/player command transaction and run guard.
export async function applySecretRealmGains(args: {
  userId: string;
  cultivatorId: string;
  gain: ResourceOperation[];
  tx: DbTransaction;
}): Promise<ResourceOperationResult> {
  const [before] = await args.tx
    .select()
    .from(cultivators)
    .where(
      and(
        eq(cultivators.id, args.cultivatorId),
        eq(cultivators.userId, args.userId),
        eq(cultivators.status, 'active'),
      ),
    )
    .for('update');
  if (!before) throw new Error('角色不存在或无权限');
  const ordinary = args.gain.filter(
    (r) => r.type !== 'qi' && r.type !== 'attribute',
  );
  const result = await resourceEngine.applyInTransaction({
    ...args,
    gain: ordinary,
  });
  if (!result.success)
    throw new Error(result.errors?.join('; ') ?? '奖励发放失败');
  const remaining: Partial<Record<ResourceOperation['type'], number>> = {
    spirit_stones:
      result.settlement!.spiritStones !== undefined
        ? result.settlement!.spiritStones - before.spirit_stones
        : 0,
    reputation:
      result.settlement!.reputation !== undefined
        ? result.settlement!.reputation - (before.reputation ?? 0)
        : 0,
    cultivation_exp: result.settlement!.cultivationProgress
      ? result.settlement!.cultivationProgress.cultivation_exp -
        ((before.cultivation_progress as {cultivation_exp?:number}|null)?.cultivation_exp ?? 0)
      : 0,
  };
  for (const operation of args.gain) {
    if (operation.type in remaining) {
      const actual = Math.max(
        0,
        Math.min(operation.value, remaining[operation.type] ?? 0),
      );
      remaining[operation.type] = (remaining[operation.type] ?? 0) - actual;
      operation.value = actual;
    }
    if (operation.type !== 'qi' && operation.type !== 'attribute') continue;
    if (!Number.isSafeInteger(operation.value) || operation.value < 1)
      throw new Error('秘境奖励数量无效');
    const [row] = await args.tx
      .select()
      .from(cultivators)
      .where(
        and(
          eq(cultivators.id, args.cultivatorId),
          eq(cultivators.userId, args.userId),
          eq(cultivators.status, 'active'),
        ),
      )
      .for('update');
    if (!row) throw new Error('角色不存在或无权限');
    if (operation.type === 'qi') {
      if (operation.value > 300) throw new Error('天地灵气奖励超出限制');
      if (row.qi >= QI_OVERFLOW_MAX) {
        result.settlement!.qi = row.qi;
        operation.value = 0;
        continue;
      }
      const restored = await QiService.restoreQi({
        cultivatorId: args.cultivatorId,
        amount: operation.value,
        source: 'compensation',
        actionInstanceId: crypto.randomUUID(),
        metadata: { source: 'secret_realm' },
        tx: args.tx,
      });
      operation.value = restored.restored;
      result.settlement!.qi = restored.qiAfter;
      result.settlement!.qiLastRefreshedAt = restored.qiLastRefreshedAt;
    } else {
      if (operation.value > 1000) throw new Error('属性奖励超出限制');
      const key = SecretRealmAttributeSchema.parse(
        operation.metadata?.attribute,
      );
      const next = row[key] + operation.value;
      if (!Number.isSafeInteger(next) || next > 2_147_483_647)
        throw new Error('属性已达数值上限');
      await args.tx
        .update(cultivators)
        .set({ [key]: next })
        .where(eq(cultivators.id, args.cultivatorId));
      result.settlement!.attributes = {
        ...(result.settlement!.attributes ?? {
          vitality: row.vitality,
          strength: row.strength,
          spirit: row.spirit,
          endurance: row.endurance,
          speed: row.speed,
          willpower: row.willpower,
        }),
        [key]: next,
      };
    }
  }
  return { ...result, operations: args.gain };
}
