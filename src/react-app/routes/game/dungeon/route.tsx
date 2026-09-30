import { useCultivatorDisplayProjection } from '@app/components/feature/cultivator/useCultivatorDisplayProjection';
import { SecretRealmPanel } from '@app/components/feature/secret-realm/SecretRealmPanel';
import { GameSceneLoading } from '@app/components/game-shell';
import { InkButton } from '@app/components/ui/InkButton';
import { InkNotice } from '@app/components/ui/InkNotice';
import { useDungeonViewModel } from '@app/lib/hooks/dungeon/useDungeonViewModel';
import { useTaskList } from '@app/lib/hooks/useTaskList';
import { TIANLING_MAP_NODE_ID } from '@shared/config/secretRealms';
import { projectBattleUnitEntryState } from '@shared/engine/battle-v5/setup/BattleStateStrategy';
import { buildConditionBattleUnitInitFragment } from '@shared/lib/conditionBattle';
import { Suspense, useCallback, useMemo } from 'react';
import { Navigate, useNavigate, useSearchParams } from 'react-router';
import { DungeonViewRenderer } from './components/DungeonViewRenderer';
import { DungeonSceneScreen } from './dungeonScene';
import { resolveDungeonSceneDescriptor } from './dungeonSceneRegistry';

/**
 * 副本主页面内容组件
 *
 * 重构后的设计原则：
 * 1. 单一职责：仅负责数据获取和视图渲染协调
 * 2. 状态管理：使用 ViewModel Hook 统一管理所有状态
 * 3. 视图渲染：委托给 DungeonViewRenderer 处理
 */
export function DungeonContent({ tianling = false }: { tianling?: boolean }) {
  const projection = useCultivatorDisplayProjection();
  const cultivator = projection.data?.cultivator ?? null;
  const battleEntryResources = useMemo(() => {
    const data = projection.data;
    if (!data) return undefined;
    const entry = projectBattleUnitEntryState({
      cultivator: data.cultivator,
      state: {
        resources: {
          kind: 'absolute',
          hp: data.projectedCondition.resources.hp.current,
          mp: data.projectedCondition.resources.mp.current,
        },
        fragment: buildConditionBattleUnitInitFragment(
          data.projectedCondition,
          data.now,
        ),
      },
    });
    return {
      hp: entry.hp,
      mp: entry.mp,
    };
  }, [projection.data]);
  const isCultivatorLoading = projection.loading;
  const { tasks, loading: tasksLoading } = useTaskList(cultivator?.id);
  const [searchParams] = useSearchParams();
  const preSelectedNodeId = tianling
    ? TIANLING_MAP_NODE_ID
    : searchParams.get('nodeId');
  const navigate = useNavigate();

  // 使用 ViewModel Hook 管理所有业务逻辑和状态
  const {
    viewState,
    state,
    stateError,
    refreshState,
    dismissSettlement,
    processing,
    actions,
  } = useDungeonViewModel(!!cultivator, cultivator?.id, preSelectedNodeId);

  // 结算确认回调：刷新库存后跳转首页
  const handleSettlementConfirm = useCallback(() => {
    if (tianling) {
      dismissSettlement();
    } else {
      navigate('/game');
    }
  }, [navigate, tianling, dismissSettlement]);

  // 修正加载状态：ViewModel 内部已经处理了副本状态的加载
  // 这里只需要处理用户信息的加载
  if (
    (isCultivatorLoading && !cultivator) ||
    (!tianling && (tasksLoading || !tasks))
  ) {
    const descriptor = resolveDungeonSceneDescriptor('loading');
    return (
      <DungeonSceneScreen descriptor={descriptor}>
        <GameSceneLoading message={descriptor.loadingMessage} />
      </DungeonSceneScreen>
    );
  }

  const isTianlingRun = state?.mapNodeId === TIANLING_MAP_NODE_ID;
  if (
    !tianling &&
    (isTianlingRun || preSelectedNodeId === TIANLING_MAP_NODE_ID)
  ) {
    return <Navigate to="/game/secret-realms/tianling" replace />;
  }
  const entranceDescriptor = {
    ...resolveDungeonSceneDescriptor('map_selection'),
    sceneLabel: '天灵秘境',
    subtitle: '灵气深处，守境之灵静候来者。',
    density: 'card' as const,
  };
  if (stateError) {
    return (
      <DungeonSceneScreen
        descriptor={
          tianling
            ? entranceDescriptor
            : resolveDungeonSceneDescriptor('map_selection')
        }
      >
        <InkNotice tone="warning">{stateError}</InkNotice>
        <InkButton className="mt-4" onClick={refreshState}>
          重新同步进度
        </InkButton>
      </DungeonSceneScreen>
    );
  }
  if (
    tianling &&
    viewState.type !== 'loading' &&
    viewState.type !== 'not_authenticated'
  ) {
    if (state && !isTianlingRun) {
      return (
        <DungeonSceneScreen descriptor={entranceDescriptor}>
          <InkNotice tone="warning">
            你还有一段云游历练尚未处理，请先返回原历练继续或结束，再进入天灵秘境。
          </InkNotice>
          <InkButton className="mt-4" href="/game/dungeon" variant="primary">
            返回当前历练
          </InkButton>
        </DungeonSceneScreen>
      );
    }
    if (viewState.type === 'map_selection') {
      return (
        <DungeonSceneScreen descriptor={entranceDescriptor}>
          <SecretRealmPanel
            onStart={actions.startDungeon}
            isStarting={processing}
          />
        </DungeonSceneScreen>
      );
    }
  }

  // 委托给视图渲染器
  return (
    <DungeonViewRenderer
      viewState={viewState}
      cultivator={cultivator}
      displayResources={battleEntryResources}
      tasks={tasks ?? []}
      processing={processing}
      actions={actions}
      onSettlementConfirm={handleSettlementConfirm}
    />
  );
}

export default function DungeonPage() {
  const descriptor = resolveDungeonSceneDescriptor('loading');

  return (
    <Suspense
      fallback={
        <DungeonSceneScreen descriptor={descriptor}>
          <GameSceneLoading message={descriptor.loadingMessage} />
        </DungeonSceneScreen>
      }
    >
      <DungeonContent />
    </Suspense>
  );
}
