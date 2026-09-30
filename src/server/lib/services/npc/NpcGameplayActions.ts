import { getExecutor } from '@server/lib/drizzle/db';
import {
  cultivators,
  secretRealmRuns,
  secretRealms,
} from '@server/lib/drizzle/schema';
import {
  changeDungeonBattle,
  getDungeonBattle,
} from '@server/lib/dungeon/combatV6';
import { dungeonService } from '@server/lib/dungeon/service_v2';
import type { DungeonState } from '@server/lib/dungeon/types';
import {
  loadPlayerInnRecoveryFacts,
  loadPlayerRetreatFacts,
} from '@server/lib/services/cultivator/CultivatorConditionFactsReader';
import {
  calculateBreakthroughChance,
  getNextStage,
} from '@server/utils/breakthroughCalculator';
import { calculateExpProgress } from '@server/utils/cultivationUtils';
import { getRetreatQiCost, QI_ACTION_COSTS } from '@shared/config/qiSystem';
import {
  secretRealmDay,
  TIANLING_MAP_NODE_ID,
} from '@shared/config/secretRealms';
import type {
  NpcActionPlan,
  NpcActionResult,
  NpcIdentity,
} from '@shared/contracts/npcActors';
import {
  canChallengeDungeonRealm,
  getMapNode,
} from '@shared/lib/game/mapSystem';
import type { RealmType } from '@shared/types/constants';
import { and, eq } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { ConditionService } from '../ConditionService';
import { recoverCultivatorAtInn } from '../CultivatorConditionApplicationService';
import { allocateCultivatorAttributes } from '../CultivatorProfileApplicationService';
import { executeDungeonCommand } from '../DungeonApplicationService';
import { InnRecoveryService } from '../InnRecoveryService';
import { QiService } from '../QiService';
import { executeRetreatCommand } from '../RetreatApplicationService';
import { TaskService } from '../TaskService';
import { executeYieldCommand } from '../YieldApplicationService';
import {
  planNpcManualLearning,
  runNpcBuildInitialization,
  runNpcManualLearning,
} from './NpcBuildActions';

const RealmStepSchema = z.object({
  runId: z.uuid(),
  round: z.number().int().min(1).max(4),
  pendingActionId: z.uuid().nullable().default(null),
  status: z.enum([
    'EXPLORING',
    'WAITING_BATTLE',
    'IN_BATTLE',
    'LOOTING',
    'RECOVERABLE_ERROR',
    'GENERATING_NEXT',
    'SETTLING',
  ]),
});
const RecoverActionSchema = z.enum([
  'retry',
  'retry_continue',
  'retry_settle',
  'safe_retreat',
  'force_quit',
]);
const AttributeAllocationSchema = z
  .object({
    vitality: z.number().int().min(0),
    strength: z.number().int().min(0),
    spirit: z.number().int().min(0),
    endurance: z.number().int().min(0),
    speed: z.number().int().min(0),
    willpower: z.number().int().min(0),
  })
  .strict();

async function readActor(actor: NpcIdentity) {
  const [row] = await getExecutor()
    .select({
      id: cultivators.id,
      realm: cultivators.realm,
      lastYieldAt: cultivators.last_yield_at,
    })
    .from(cultivators)
    .where(
      and(
        eq(cultivators.id, actor.cultivatorId),
        eq(cultivators.userId, actor.userId),
        eq(cultivators.status, 'active'),
      ),
    )
    .limit(1);
  return row ?? null;
}

function active(state: DungeonState | null): state is DungeonState {
  return Boolean(state && !state.isFinished && state.status !== 'FINISHED');
}

async function recoveryPlan(actor: NpcIdentity): Promise<{
  needed: boolean;
  plan: NpcActionPlan | null;
}> {
  const facts = await loadPlayerInnRecoveryFacts(
    actor.userId,
    actor.cultivatorId,
  );
  if (!facts) return { needed: true, plan: null };
  const condition = ConditionService.normalizeCondition(facts, facts.condition);
  const { maxHp, maxMp } = ConditionService.getMaxResources(facts);
  const needed =
    condition.resources.hp.current < maxHp * 0.8 ||
    condition.resources.mp.current < maxMp * 0.8;
  if (!needed) return { needed: false, plan: null };
  // Only the deterministic price is inspected here. The real service rolls the
  // normal cultivation loss when this immutable action is dispatched.
  const recovery = InnRecoveryService.buildRecoveryResult(
    facts,
    new Date(),
    () => 0,
  );
  return {
    needed,
    plan:
      facts.spirit_stones >= recovery.spiritStoneCost
        ? {
            kind: 'rest',
            summary: '前往灵眼之泉调息',
            payload: { operation: 'inn' },
          }
        : null,
  };
}

function continueRealmPlan(state: DungeonState): NpcActionPlan | null {
  if (state.mapNodeId !== TIANLING_MAP_NODE_ID || !state.runId) return null;
  const payload = {
    runId: state.runId,
    round: state.currentRound,
    status: state.status,
    pendingActionId: state.pendingAction?.actionId ?? null,
  };
  switch (state.status) {
    case 'EXPLORING': {
      const choice = state.currentOptions?.find((option) =>
        option.costs?.some((cost) => cost.type === 'battle'),
      );
      return choice
        ? {
            kind: 'realm_action',
            summary: `迎战天灵秘境第 ${state.currentRound} 关`,
            payload: {
              ...payload,
              choiceId: choice.id,
              actionId: randomUUID(),
            },
          }
        : { kind: 'realm_wait', summary: '等待秘境行动恢复', payload };
    }
    case 'WAITING_BATTLE':
      return state.encounter?.id
        ? {
            kind: 'realm_battle',
            summary: `迎战天灵秘境第 ${state.currentRound} 关`,
            payload: {
              ...payload,
              operation: 'begin',
              encounterId: state.encounter.id,
            },
          }
        : { kind: 'realm_wait', summary: '等待秘境遭遇恢复', payload };
    case 'IN_BATTLE':
      return state.activeBattleId
        ? {
            kind: 'realm_battle',
            summary: `进行天灵秘境第 ${state.currentRound} 关战斗`,
            payload: {
              ...payload,
              battleId: state.activeBattleId,
              requestId: randomUUID(),
            },
          }
        : { kind: 'realm_wait', summary: '等待秘境战斗恢复', payload };
    case 'LOOTING':
      return {
        kind: 'realm_continue',
        summary: '整理战果并继续天灵秘境',
        payload,
      };
    case 'RECOVERABLE_ERROR': {
      const recoverAction = (
        ['retry_continue', 'retry_settle', 'retry', 'safe_retreat'] as const
      ).find((action) => state.recoverableActions?.includes(action));
      return recoverAction
        ? {
            kind: 'realm_continue',
            summary: '恢复天灵秘境进程',
            payload: { ...payload, recoverAction },
          }
        : { kind: 'realm_wait', summary: '秘境进程等待恢复', payload };
    }
    default:
      return { kind: 'realm_wait', summary: '等待秘境处理完成', payload };
  }
}

async function planCultivation(
  actor: NpcIdentity,
): Promise<NpcActionPlan | null> {
  const facts = await loadPlayerRetreatFacts(actor.userId, actor.cultivatorId);
  if (!facts) return null;
  const points = Math.floor(facts.unallocated_attribute_points ?? 0);
  if (points > 0) {
    const delta = {
      vitality: 0,
      strength: 0,
      spirit: 0,
      endurance: 0,
      speed: 0,
      willpower: 0,
    };
    const keys = Object.keys(delta) as Array<keyof typeof delta>;
    const each = Math.floor(points / keys.length);
    for (const [index, key] of keys.entries())
      delta[key] = each + (index < points % keys.length ? 1 : 0);
    return {
      kind: 'cultivate',
      summary: '分配修行所得的属性点',
      payload: { operation: 'allocate', delta },
    };
  }

  const next = getNextStage(facts.realm, facts.realm_stage);
  if (!next) return null;
  const qi = await QiService.getQiState(actor.cultivatorId);
  if (calculateExpProgress(facts.cultivation_progress) >= 100) {
    if (
      qi.current < QI_ACTION_COSTS.breakthrough_attempt ||
      !calculateBreakthroughChance(facts).canAttempt
    )
      return null;
    const gate = await TaskService.getMajorBreakthroughGate(actor.cultivatorId);
    if (gate.blocked) return null;
    return {
      kind: 'breakthrough',
      summary: '尝试突破当前境界',
      payload: { realm: facts.realm, realmStage: facts.realm_stage },
    };
  }

  // Slow, real progression: one year per action, with a lifespan safety margin.
  if (facts.lifespan - facts.age <= 1 || qi.current < getRetreatQiCost(1))
    return null;
  return {
    kind: 'cultivate',
    summary: '闭关修炼一年',
    payload: { operation: 'retreat', years: 1 },
  };
}

/** Plans are persisted by the scheduler before dispatch. Never run an ambiguous
 * action again: the underlying player services do not all offer request replay. */
export async function planNpcGameplayAction(
  actor: NpcIdentity,
  preference: 'continue' | 'cultivate' | 'yield' | 'secret_realm',
): Promise<NpcActionPlan | null> {
  const current = await readActor(actor);
  if (!current) return null;
  const state = await dungeonService.getState(actor.cultivatorId);
  if (preference === 'continue')
    return active(state) ? continueRealmPlan(state) : null;
  // Neither cultivation nor another run may take over an active dungeon.
  if (active(state)) return null;
  if (preference === 'cultivate')
    return (await planNpcManualLearning(actor)) ?? planCultivation(actor);
  if (preference === 'yield') {
    const elapsed = current.lastYieldAt
      ? Date.now() - current.lastYieldAt.getTime()
      : 0;
    return elapsed >= 3 * 60 * 60 * 1000
      ? { kind: 'yield', summary: '领取云游历练所得', payload: {} }
      : null;
  }

  const mapNode = getMapNode(TIANLING_MAP_NODE_ID);
  if (
    !mapNode ||
    !('realm_requirement' in mapNode) ||
    !canChallengeDungeonRealm(
      current.realm as RealmType,
      mapNode.realm_requirement,
    )
  )
    return null;
  const [setting] = await getExecutor()
    .select({ enabled: secretRealms.enabled })
    .from(secretRealms)
    .where(eq(secretRealms.id, 'tianling'))
    .limit(1);
  if (!setting?.enabled) return null;
  const [used] = await getExecutor()
    .select({ id: secretRealmRuns.id })
    .from(secretRealmRuns)
    .where(
      and(
        eq(secretRealmRuns.cultivatorId, actor.cultivatorId),
        eq(secretRealmRuns.realmId, 'tianling'),
        eq(secretRealmRuns.entryDay, secretRealmDay(new Date())),
      ),
    )
    .limit(1);
  if (
    used ||
    (await QiService.getQiState(actor.cultivatorId)).current <
      QI_ACTION_COSTS.dungeon_start
  )
    return null;
  const recovery = await recoveryPlan(actor);
  if (recovery.needed) return recovery.plan;
  return {
    kind: 'realm_start',
    summary: '进入天灵秘境',
    payload: {
      mapNodeId: TIANLING_MAP_NODE_ID,
      entryDay: secretRealmDay(new Date()),
    },
  };
}

function object(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

async function runRealmStep(
  actor: NpcIdentity,
  plan: NpcActionPlan,
): Promise<NpcActionResult> {
  const expected = RealmStepSchema.parse(plan.payload);
  const state = await dungeonService.getState(actor.cultivatorId);
  if (
    !active(state) ||
    state.mapNodeId !== TIANLING_MAP_NODE_ID ||
    state.runId !== expected.runId ||
    state.currentRound !== expected.round ||
    state.status !== expected.status ||
    (state.pendingAction?.actionId ?? null) !== expected.pendingActionId
  ) {
    return { summary: '秘境进度已变化，本次行动跳过' };
  }
  if (plan.kind === 'realm_wait') return { summary: '秘境进程仍在等待恢复' };
  let command: Parameters<typeof executeDungeonCommand>[0]['command'];
  let battleOutcome: string | undefined;
  if (plan.kind === 'realm_action') {
    const { choiceId, actionId } = z
      .object({ choiceId: z.number().int(), actionId: z.uuid() })
      .parse(plan.payload);
    if (
      state.status !== 'EXPLORING' ||
      !state.currentOptions?.some(
        (option) =>
          option.id === choiceId &&
          option.costs?.some((cost) => cost.type === 'battle'),
      )
    ) {
      return { summary: '秘境交互已变化，本次行动跳过' };
    }
    command = {
      kind: 'action',
      choiceId,
      actionId,
      runId: expected.runId,
      round: expected.round,
      materialSelections: [],
    };
  } else if (plan.kind === 'realm_battle') {
    if (plan.payload.operation === 'begin') {
      const { encounterId } = z
        .object({ encounterId: z.uuid() })
        .parse(plan.payload);
      if (
        state.status !== 'WAITING_BATTLE' ||
        state.encounter?.id !== encounterId
      )
        return { summary: '秘境遭遇已变化，本次迎战跳过' };
      await executeDungeonCommand({
        ...actor,
        command: { kind: 'battle-begin', encounterId },
      });
      return { summary: `已迎战天灵秘境第 ${expected.round} 关` };
    }
    const { battleId, requestId } = z
      .object({ battleId: z.uuid(), requestId: z.uuid() })
      .parse(plan.payload);
    if (state.status !== 'IN_BATTLE' || state.activeBattleId !== battleId)
      return { summary: '秘境战斗已变化，本次行动跳过' };
    let battle = await getDungeonBattle(actor.cultivatorId, battleId);
    if (!battle) throw new Error('秘境战斗数据缺失，需核对后恢复');
    // Each round goes through the real V6 CAS, ownership and settlement service.
    // Bound dispatch work; long battles resume from persisted revisions next tick.
    const deadline = Date.now() + 20_000;
    for (
      let round = 0;
      round < 12 && !battle.outcome && Date.now() < deadline;
      round++
    ) {
      battle = await changeDungeonBattle(
        actor,
        battleId,
        battle.revision,
        undefined,
        battle.round,
      );
    }
    if (!battle.outcome)
      return {
        summary: `天灵秘境第 ${expected.round} 关战至 ${battle.round} 回合`,
        detail: { battleId, revision: battle.revision, round: battle.round },
      };
    battleOutcome = battle.outcome;
    command = { kind: 'battle-execute', battleId, requestId };
  } else if (plan.payload.recoverAction !== undefined) {
    const action = RecoverActionSchema.parse(plan.payload.recoverAction);
    if (
      state.status !== 'RECOVERABLE_ERROR' ||
      !state.recoverableActions?.includes(action)
    ) {
      return { summary: '秘境恢复状态已变化，本次行动跳过' };
    }
    command = { kind: 'recover', action, expected };
  } else {
    if (state.status !== 'LOOTING')
      return { summary: '秘境尚不可继续，本次行动跳过' };
    command = { kind: 'looting-continue', expected };
  }
  const response = await executeDungeonCommand({ ...actor, command });
  const data = object(object(response).data);
  const callback = object(data.callbackData);
  if (battleOutcome) {
    const won = battleOutcome === 'victory';
    return {
      summary: won
        ? `击败天灵秘境第 ${expected.round} 关对手`
        : `天灵秘境第 ${expected.round} 关挑战结束`,
      detail: { round: expected.round, won, outcome: battleOutcome },
    };
  }
  return {
    summary:
      data.isFinished === true || callback.isFinished === true
        ? '天灵秘境本次挑战已结算'
        : '天灵秘境进程已推进',
    detail: { round: expected.round },
  };
}

export async function runNpcGameplayAction(
  actor: NpcIdentity,
  plan: NpcActionPlan,
  actionId = randomUUID(),
): Promise<NpcActionResult> {
  if (!(await readActor(actor)))
    throw new Error('角色状态已变化，暂停自动行动');
  if (
    ['realm_action', 'realm_battle', 'realm_continue', 'realm_wait'].includes(
      plan.kind,
    )
  ) {
    return runRealmStep(actor, plan);
  }
  if (active(await dungeonService.getState(actor.cultivatorId))) {
    return { summary: '当前有未完成秘境，本次行动跳过' };
  }

  z.uuid().parse(actionId);
  switch (plan.kind) {
    case 'sect_join':
      return runNpcBuildInitialization(actor, plan, actionId);
    case 'yield': {
      if (!(await planNpcGameplayAction(actor, 'yield')))
        return { summary: '云游历练时间尚不足' };
      const result = await executeYieldCommand({
        ...actor,
        requestId: actionId,
      });
      return {
        summary: `云游归来，获得 ${result.result.amount} 灵石`,
        detail: {
          spiritStones: result.result.amount,
          materialCount: result.result.materialCount,
        },
      };
    }
    case 'cultivate': {
      if (plan.payload.operation === 'manual')
        return runNpcManualLearning(actor, plan);
      if (plan.payload.operation === 'allocate') {
        const delta = AttributeAllocationSchema.parse(plan.payload.delta);
        await allocateCultivatorAttributes({ actor, delta });
        return { summary: '已分配修行所得的属性点' };
      }
      const { years } = z.object({ years: z.literal(1) }).parse(plan.payload);
      const eligible = await planCultivation(actor);
      if (
        !eligible ||
        eligible.kind !== 'cultivate' ||
        eligible.payload.operation !== 'retreat'
      ) {
        return { summary: '修行条件已变化，本次闭关跳过' };
      }
      const execution = await executeRetreatCommand({
        ...actor,
        action: 'cultivate',
        years,
        requestId: actionId,
      });
      await execution.onStoryComplete?.('');
      return { summary: '完成一年闭关修炼' };
    }
    case 'breakthrough': {
      const eligible = await planCultivation(actor);
      if (
        !eligible ||
        eligible.kind !== 'breakthrough' ||
        eligible.payload.realm !== plan.payload.realm ||
        eligible.payload.realmStage !== plan.payload.realmStage
      ) {
        return { summary: '破境条件尚未满足，本次行动跳过' };
      }
      const execution = await executeRetreatCommand({
        ...actor,
        action: 'breakthrough',
        years: 0,
        requestId: actionId,
      });
      await execution.onStoryComplete?.('');
      const summary = object(execution.committed.result.summary);
      return {
        summary:
          summary.success === true
            ? `突破成功，踏入${summary.toRealm ?? ''}${summary.toStage ?? ''}`
            : '此次突破未成，继续积累修为',
        detail: { success: summary.success === true },
      };
    }
    case 'rest': {
      if (plan.payload.operation !== 'inn')
        return { summary: '静候下一次修行时机' };
      const recovery = await recoveryPlan(actor);
      if (!recovery.plan) return { summary: '本次无需调息或灵石不足' };
      const result = await recoverCultivatorAtInn({ actor });
      return {
        summary: '完成调息，气血法力已恢复',
        detail: { spiritStoneCost: result.result.spiritStoneCost },
      };
    }
    case 'realm_start': {
      if (
        plan.payload.mapNodeId !== TIANLING_MAP_NODE_ID ||
        plan.payload.entryDay !== secretRealmDay(new Date())
      ) {
        return { summary: '秘境入场计划已过期' };
      }
      const eligible = await planNpcGameplayAction(actor, 'secret_realm');
      if (eligible?.kind !== 'realm_start')
        return { summary: '当前条件尚不适合进入天灵秘境' };
      await executeDungeonCommand({
        ...actor,
        command: { kind: 'start', mapNodeId: TIANLING_MAP_NODE_ID },
      });
      return { summary: '已进入天灵秘境，准备挑战守卫' };
    }
    default:
      throw new Error('不支持的自动修行行动');
  }
}
