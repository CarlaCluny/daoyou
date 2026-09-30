import { BreakthroughTaskCard } from '@app/components/feature/tasks/BreakthroughTaskCard';
import { TutorialTaskCard } from '@app/components/feature/tasks/TutorialTaskCard';
import {
  GameLoadingState,
  GameSceneFrame,
  GameSceneLoading,
  GameSceneSection,
} from '@app/components/game-shell';
import { InkButton, InkNotice } from '@app/components/ui';
import { useTaskList } from '@app/lib/hooks/useTaskList';
import { usePlayerSession } from '@app/lib/resources/player';
import { findNextTutorialTask } from '@app/lib/tasks/taskClient';

export function TasksView() {
  const session = usePlayerSession();
  const cultivator = session.data?.activeCultivator;
  const isLoading = session.loading;
  const { tasks, loading, error, reload } = useTaskList(cultivator?.id);

  if (isLoading && !cultivator) {
    return <GameSceneLoading message="卷宗尚在归档……" />;
  }

  if (!cultivator) {
    return (
      <div className="flex h-full items-center justify-center px-4">
        <InkNotice>当前没有活跃角色，无法查看任务。</InkNotice>
      </div>
    );
  }

  const breakthroughTasks = tasks?.filter(
    (task) => task.category === 'breakthrough_major',
  );
  const nextTutorialTask = tasks ? findNextTutorialTask(tasks) : null;

  return (
    <GameSceneFrame
      title="任务中心"
      description="入门引导与破境卷宗归在此处。宗门勤务已经移交执事堂，不再与通用任务混列。"
    >
      {error ? (
        <InkNotice>
          任务加载失败，请稍后重试。{tasks ? '当前显示上次获取的数据。' : ''}
          <InkButton
            disabled={loading}
            onClick={() => void reload()}
            className="ml-2 min-h-11"
          >
            重试任务
          </InkButton>
        </InkNotice>
      ) : loading && tasks ? (
        <p role="status">正在更新任务……</p>
      ) : null}
      <GameSceneSection title="入门卷宗">
        {loading && !tasks && !error ? (
          <GameLoadingState message="正在整理入门卷宗……" variant="inline" />
        ) : tasks ? (
          <div className="space-y-4">
            {nextTutorialTask ? (
              <TutorialTaskCard
                key={nextTutorialTask.id}
                task={nextTutorialTask}
              />
            ) : null}
            {!nextTutorialTask ? (
              <p className="text-ink-secondary text-sm leading-7">
                入门卷宗已办妥。之后可按破境卷宗、宗门执事堂与洞府状态推进。
              </p>
            ) : null}
          </div>
        ) : null}
      </GameSceneSection>

      {breakthroughTasks ? (
        <GameSceneSection title="破境卷宗">
          {breakthroughTasks.length === 0 ? (
            <p className="text-ink-secondary text-sm leading-7">
              眼前没有待办的破境卷宗。若已临大境界圆满，回静室或稍后刷新即可整理新卷。
            </p>
          ) : (
            <div className="space-y-4">
              {breakthroughTasks.map((task) => (
                <BreakthroughTaskCard key={task.id} task={task} />
              ))}
            </div>
          )}
        </GameSceneSection>
      ) : null}
    </GameSceneFrame>
  );
}
