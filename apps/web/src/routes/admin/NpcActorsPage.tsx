import { apiFetch } from '@app/lib/api/fetch';
import { NPC_MAX_ACTORS, NpcCreateSchema, NpcSettingsUpdateSchema, type NpcActionKind, type NpcActorView, type NpcDashboard, type NpcLogView } from '@daoyou/contracts/admin/npc-actors';
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
} from 'react';
import { AdminButton } from './_components/AdminButton';
import { AdminDrawer } from './_components/AdminDrawer';
import { AdminDisclosure, AdminSection } from './_components/AdminSection';

const API = '/api/admin/npc-actors';
const actionNames: Record<NpcActionKind, string> = {
  cultivate: '修炼',
  breakthrough: '突破',
  yield: '云游',
  realm_start: '秘境入场',
  realm_action: '迎战守卫',
  realm_battle: '秘境战斗',
  realm_continue: '秘境推进',
  realm_wait: '秘境等待',
  mail: '领取奖励',
  auction: '拍卖寄售',
  ranking: '天骄榜',
  ranking_recover: '天骄榜结算',
  sect_join: '拜入宗门',
  rest: '调息',
};

type SettingsDraft = NpcDashboard['settings'];
type Panel =
  | { kind: 'settings' }
  | { kind: 'create' }
  | { kind: 'actor'; id: string }
  | { kind: 'confirm'; action: 'global' | 'tick'; enabled?: boolean }
  | { kind: 'confirm'; action: 'actor'; id: string; enabled: boolean }
  | null;

class RequestError extends Error {
  constructor(
    message: string,
    readonly status = 0,
  ) {
    super(message);
  }
}

function moment(value: string | null) {
  if (!value) return '尚无记录';
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return '待安排';
  return new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).format(date);
}

function needsReview(actor: NpcActorView) {
  return (
    [
      'uncertain',
      'ambiguous',
      'needs_review',
      'review_required',
      'paused_uncertain',
    ].includes(actor.state) || Boolean(actor.lastError && !actor.enabled)
  );
}

function actorStatus(actor: NpcActorView, globallyEnabled: boolean) {
  if (actor.state === '道身已逝') return actor.state;
  if (needsReview(actor)) return '待核对';
  if (!actor.enabled) return '已暂停';
  if (!globallyEnabled) return '总控暂停';
  if (
    ['行动处理中', 'running', 'processing', 'executing'].includes(actor.state)
  )
    return '行动中';
  return '待调度';
}

function logStatus(status: string) {
  if (status === 'interrupted') return '已中断';
  if (['succeeded', 'success', 'completed', 'done'].includes(status))
    return '已完成';
  if (['failed', 'error'].includes(status)) return '未完成';
  if (['uncertain', 'ambiguous', 'needs_review', 'unknown'].includes(status))
    return '待核对';
  if (['running', 'processing', 'started'].includes(status)) return '处理中';
  if (['skipped', 'cancelled'].includes(status)) return '已跳过';
  return '待处理';
}

function ActionLog({ logs }: { logs: NpcLogView[] }) {
  return logs.length === 0 ? (
    <p className="admin-empty">
      暂无行动记录。系统启用并完成调度后，记录会显示在这里。
    </p>
  ) : (
    <ol className="grid min-w-0 gap-3" aria-label="行动记录">
      {logs.map((log) => (
        <li key={log.id} className="admin-readout min-w-0">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <strong className="break-words">
              {log.actorName} · {actionNames[log.kind] ?? '修行'}
            </strong>
            <span className="admin-status-badge">{logStatus(log.status)}</span>
          </div>
          <p className="mt-2 text-sm leading-relaxed break-words">
            {log.summary}
          </p>
          <time
            dateTime={log.createdAt}
            className="mt-2 block text-xs text-[var(--admin-muted)]"
          >
            {moment(log.createdAt)}
          </time>
        </li>
      ))}
    </ol>
  );
}

function RequestNotice({ message }: { message: string }) {
  return (
    <div
      role="alert"
      className="admin-readout text-sm leading-relaxed break-words"
    >
      {message}
    </div>
  );
}

export default function NpcActorsPage() {
  const [data, setData] = useState<NpcDashboard | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [online, setOnline] = useState(() => navigator.onLine);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [loadedAt, setLoadedAt] = useState<string | null>(null);
  const [panel, setPanel] = useState<Panel>(null);
  const [draft, setDraft] = useState<SettingsDraft | null>(null);
  const [createCount, setCreateCount] = useState(3);
  const [createRequestId, setCreateRequestId] = useState('');
  const [search, setSearch] = useState('');
  const mounted = useRef(true);
  const busyRef = useRef(false);
  const reading = useRef<AbortController | null>(null);
  const mutation = useRef<AbortController | null>(null);
  const blocked = busy || !online || !data || Boolean(error);
  const maxActors = data?.maxActors ?? NPC_MAX_ACTORS;
  const remaining = Math.max(0, maxActors - (data?.actors.length ?? 0));

  const load = useCallback(async () => {
    reading.current?.abort();
    const controller = new AbortController();
    reading.current = controller;
    let timedOut = false;
    const timer = window.setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, 20_000);
    if (mounted.current) setLoading(true);
    try {
      const response = await apiFetch(API, {
        signal: controller.signal,
        cache: 'no-store',
      });
      if (!response.ok)
        throw new RequestError(
          response.status === 401
            ? '登录已过期，请重新登录后台。'
            : response.status === 403
              ? '当前账号没有管理游历修士的权限。'
              : response.status === 503
                ? '服务器暂时繁忙，请稍后刷新。'
                : '读取游历修士失败，请重试。',
          response.status,
        );
      const result = (await response.json()) as NpcDashboard;
      if (
        !result ||
        !Array.isArray(result.actors) ||
        !Array.isArray(result.logs) ||
        !result.settings
      ) {
        throw new RequestError('服务器返回的数据不完整，请稍后重试。');
      }
      if (mounted.current && reading.current === controller) {
        setData(result);
        setLoadedAt(new Date().toISOString());
        setError('');
      }
    } catch (cause) {
      if (
        !mounted.current ||
        reading.current !== controller ||
        (controller.signal.aborted && !timedOut)
      )
        return;
      if (cause instanceof RequestError && [401, 403].includes(cause.status)) {
        setData(null);
        setPanel(null);
      }
      setError(
        timedOut
          ? '读取超时，当前显示的数据可能已过期，请刷新重试。'
          : !navigator.onLine
            ? '网络已断开，连接恢复后将重新读取。'
            : cause instanceof RequestError
              ? cause.message
              : '暂时无法连接服务器，请刷新重试。',
      );
    } finally {
      window.clearTimeout(timer);
      if (mounted.current && reading.current === controller) {
        reading.current = null;
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    mounted.current = true;
    const initialLoad = window.setTimeout(() => void load(), 0);
    const reconnect = () => {
      setOnline(true);
      void load();
    };
    const disconnect = () => {
      setOnline(false);
    };
    const visible = () => {
      if (
        document.visibilityState === 'visible' &&
        navigator.onLine &&
        !busyRef.current &&
        !reading.current
      )
        void load();
    };
    window.addEventListener('online', reconnect);
    window.addEventListener('offline', disconnect);
    document.addEventListener('visibilitychange', visible);
    const timer = window.setInterval(visible, 20_000);
    return () => {
      mounted.current = false;
      window.clearTimeout(initialLoad);
      window.clearInterval(timer);
      window.removeEventListener('online', reconnect);
      window.removeEventListener('offline', disconnect);
      document.removeEventListener('visibilitychange', visible);
      reading.current?.abort();
      mutation.current?.abort();
    };
  }, [load]);

  async function mutate(
    path: string,
    method: 'POST' | 'PATCH',
    body: unknown,
    success: string,
  ) {
    if (busyRef.current || !navigator.onLine) return;
    busyRef.current = true;
    setBusy(true);
    setError('');
    setNotice('');
    reading.current?.abort();
    const controller = new AbortController();
    mutation.current = controller;
    const timer = window.setTimeout(() => controller.abort(), 45_000);
    try {
      const response = await apiFetch(API + path, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      if (!response.ok) {
        const result = (await response.json().catch(() => ({}))) as {
          error?: unknown;
        };
        const message =
          response.status === 401
            ? '登录已过期，请重新登录后台。'
            : response.status === 403
              ? '当前账号没有执行此操作的权限。'
              : response.status === 409
                ? '数据已发生变化，已重新加载。请核对后重新操作。'
                : response.status === 503
                  ? '服务器暂时繁忙，本次请求未获确认，请先刷新查看结果。'
                  : typeof result.error === 'string' &&
                      /[\u4e00-\u9fff]/u.test(result.error)
                    ? result.error.slice(0, 200)
                    : '操作未能完成，请检查设置后重试。';
        throw new RequestError(message, response.status);
      }
      if (!mounted.current) return;
      setPanel(null);
      setNotice(success);
      await load();
    } catch (cause) {
      if (!mounted.current) return;
      if (
        cause instanceof RequestError &&
        [401, 403, 409].includes(cause.status)
      ) {
        setPanel(null);
        await load();
      }
      if (cause instanceof RequestError && cause.status === 409) {
        setNotice(cause.message);
        return;
      }
      setError(
        cause instanceof RequestError
          ? cause.message
          : '请求结果尚未确认，请先刷新核对记录。生成修士再次提交时会使用同一请求编号。',
      );
    } finally {
      window.clearTimeout(timer);
      busyRef.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  function openSettings() {
    if (!data) return;
    setDraft({ ...data.settings });
    setNotice('');
    setPanel({ kind: 'settings' });
  }
  function openCreate() {
    setCreateCount(Math.min(3, remaining, 10));
    setCreateRequestId(crypto.randomUUID());
    setNotice('');
    setPanel({ kind: 'create' });
  }
  function saveSettings(event: FormEvent) {
    event.preventDefault();
    const parsed = NpcSettingsUpdateSchema.safeParse(draft);
    if (!parsed.success) {
      setError(
        '请检查数值：间隔 5～180 分钟，每日行动 1～48 次，寄售和挑战各 0～5 次。',
      );
      return;
    }
    void mutate('/settings', 'PATCH', parsed.data, '自动行动设置已保存。');
  }
  function createActors(event: FormEvent) {
    event.preventDefault();
    const parsed = NpcCreateSchema.safeParse({
      count: createCount,
      requestId: createRequestId,
    });
    if (!parsed.success || createCount > remaining) {
      setError('请填写剩余名额内的数量，每次最多生成 10 名。');
      return;
    }
    void mutate('', 'POST', parsed.data, '游历修士已生成，可在列表中查看。');
  }
  function confirmAction() {
    if (!data || panel?.kind !== 'confirm') return;
    if (panel.action === 'global') {
      void mutate(
        '/settings',
        'PATCH',
        { ...data.settings, enabled: panel.enabled },
        panel.enabled
          ? '自动行动已启用。'
          : '自动调度已暂停，正在执行的行动会安全结束。',
      );
    } else if (panel.action === 'tick') {
      void mutate(
        '/tick',
        'POST',
        {},
        '本次调度已排入队列，请稍后刷新查看行动记录。',
      );
    } else if (panel.action === 'actor') {
      const actorId = panel.id;
      const actor = data.actors.find((item) => item.id === actorId);
      if (!actor) {
        setPanel(null);
        void load();
        return;
      }
      void mutate(
        '/' + encodeURIComponent(actor.id),
        'PATCH',
        { enabled: panel.enabled, version: actor.version },
        panel.enabled
          ? '该修士已恢复后续调度，旧的未确认行动不会重放。'
          : '该修士已暂停后续调度。',
      );
    }
  }

  const selected =
    panel?.kind === 'actor'
      ? data?.actors.find((actor) => actor.id === panel.id)
      : null;
  const confirmationActor =
    panel?.kind === 'confirm' && panel.action === 'actor'
      ? data?.actors.find((actor) => actor.id === panel.id)
      : null;
  const filteredActors =
    data?.actors.filter((actor) => actor.name.includes(search.trim())) ?? [];
  const panelTitle =
    panel?.kind === 'settings'
      ? '自动行动设置'
      : panel?.kind === 'create'
        ? '生成游历修士'
        : panel?.kind === 'actor'
          ? (selected?.name ?? '修士详情')
          : panel?.kind === 'confirm' && panel.action === 'tick'
            ? '立即调度一次'
            : panel?.kind === 'confirm' && panel.enabled
              ? '确认启用后续行动'
              : '确认暂停后续行动';

  return (
    <div className="admin-form-page min-w-0">
      <header className="admin-page-heading">
        <h2>游历修士</h2>
        <p>管理系统修士的修炼、云游、秘境、天骄榜与拍卖寄售。</p>
      </header>
      {!online && (
        <RequestNotice message="当前网络已断开，操作已暂停。恢复连接后将自动刷新。" />
      )}
      {error && (
        <div className="grid gap-3">
          <RequestNotice message={error} />
          <div>
            <AdminButton
              onClick={() => void load()}
              disabled={busy || !online}
              pending={loading}
            >
              刷新核对
            </AdminButton>
          </div>
        </div>
      )}
      {notice && (
        <div
          role="status"
          className="admin-readout text-sm leading-relaxed break-words"
        >
          {notice}
        </div>
      )}
      <AdminSection
        title="调度总控"
        icon="game"
        description="这是系统修士管理，不计入真人在线人数。每日额度按北京时间重置。"
        actions={
          <div className="flex flex-wrap gap-2">
            <AdminButton onClick={openSettings} disabled={blocked}>
              配置行动
            </AdminButton>
            <AdminButton
              variant={data?.settings.enabled ? 'danger' : 'primary'}
              disabled={blocked}
              onClick={() =>
                setPanel({
                  kind: 'confirm',
                  action: 'global',
                  enabled: !data?.settings.enabled,
                })
              }
            >
              {data?.settings.enabled ? '暂停全部' : '启用自动行动'}
            </AdminButton>
          </div>
        }
      >
        <div
          className="grid min-w-0 grid-cols-2 gap-3 lg:grid-cols-4"
          aria-busy={loading}
        >
          {[
            [
              '自动行动',
              data ? (data.settings.enabled ? '已启用' : '已暂停') : '—',
            ],
            ['修士名额', data ? `${data.actors.length} / ${maxActors}` : '—'],
            [
              '已启用修士',
              data
                ? String(data.actors.filter((actor) => actor.enabled).length)
                : '—',
            ],
            [
              '待核对',
              data ? String(data.actors.filter(needsReview).length) : '—',
            ],
          ].map(([label, value]) => (
            <div key={label} className="admin-readout min-w-0">
              <span className="block text-xs text-[var(--admin-muted)]">
                {label}
              </span>
              <strong className="mt-2 block text-lg break-words">
                {value}
              </strong>
            </div>
          ))}
        </div>
        {data && (
          <p className="mt-4 text-sm leading-relaxed text-[var(--admin-muted)]">
            每 {data.settings.intervalMinutes} 分钟安排 · 每名每日最多{' '}
            {data.settings.actionsPerDay} 次行动、
            {data.settings.listingsPerDay} 次寄售、
            {data.settings.rankingChallengesPerDay} 次榜单挑战。
          </p>
        )}
        <div className="admin-form-actions">
          <AdminButton
            disabled={blocked || remaining === 0}
            onClick={openCreate}
          >
            生成修士
          </AdminButton>
          <AdminButton
            disabled={
              blocked ||
              !data?.settings.enabled ||
              !data.actors.some((actor) => actor.enabled)
            }
            onClick={() => setPanel({ kind: 'confirm', action: 'tick' })}
          >
            立即调度一次
          </AdminButton>
          <AdminButton
            disabled={busy || !online}
            pending={loading}
            pendingLabel="刷新中…"
            onClick={() => void load()}
          >
            刷新
          </AdminButton>
        </div>
        <p className="mt-3 text-xs leading-relaxed text-[var(--admin-muted)]">
          {loadedAt
            ? `更新于 ${moment(loadedAt)} · 不补跑错过的历史行动。`
            : '正在读取调度状态…'}
        </p>
      </AdminSection>

      <AdminSection
        title="修士名册"
        icon="users"
        description="按姓名查找，打开详情查看状态与行动记录。"
      >
        <label className="mb-5 grid max-w-md gap-2">
          <span>搜索修士名称</span>
          <input
            type="search"
            maxLength={100}
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="输入姓名筛选"
          />
        </label>
        {!data && (
          <p role="status" className="admin-empty">
            {loading ? '正在加载修士…' : '数据暂不可用，请刷新重试。'}
          </p>
        )}
        {data && filteredActors.length === 0 && (
          <p className="admin-empty">
            {search.trim()
              ? '没有找到匹配的修士，请换个名称。'
              : '还没有游历修士。先生成少量角色，再按需启用自动行动。'}
          </p>
        )}
        <div className="grid min-w-0 gap-4 xl:grid-cols-2">
          {filteredActors.map((actor) => (
            <article className="admin-readout min-w-0" key={actor.id}>
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <h3 className="break-words">{actor.name}</h3>
                  <p className="text-xs text-[var(--admin-muted)]">
                    {actor.realm} · {actor.realmStage}
                  </p>
                </div>
                <span
                  className={`admin-status-badge ${actor.enabled && data?.settings.enabled && !needsReview(actor) ? 'is-enabled' : ''}`}
                >
                  {actorStatus(actor, data?.settings.enabled ?? false)}
                </span>
              </div>
              <dl className="mt-4 grid min-w-0 grid-cols-3 gap-2 text-sm">
                {[
                  ['今日行动', actor.actionsToday],
                  ['今日寄售', actor.listingsToday],
                  ['榜单挑战', actor.rankingsToday],
                ].map(([name, value]) => (
                  <div key={name} className="min-w-0">
                    <dt className="text-xs text-[var(--admin-muted)]">
                      {name}
                    </dt>
                    <dd className="mt-1 font-semibold">{value}</dd>
                  </div>
                ))}
              </dl>
              <p className="mt-4 text-sm leading-relaxed break-words">
                {actor.lastSummary || '尚未开始自动行动'}
              </p>
              <p className="mt-2 text-xs leading-relaxed text-[var(--admin-muted)]">
                {actor.enabled && data?.settings.enabled
                  ? '下次安排：' + moment(actor.nextActionAt)
                  : '后续调度已暂停'}
              </p>
              {needsReview(actor) && (
                <p className="mt-3 text-sm leading-relaxed">
                  有未确认的行动，请先查看记录，再决定是否恢复。
                </p>
              )}
              <div className="mt-4 flex flex-wrap gap-2">
                <AdminButton
                  onClick={() => setPanel({ kind: 'actor', id: actor.id })}
                >
                  查看详情
                </AdminButton>
                <AdminButton
                  disabled={blocked || actor.state === '道身已逝'}
                  onClick={() =>
                    setPanel({
                      kind: 'confirm',
                      action: 'actor',
                      id: actor.id,
                      enabled: !actor.enabled,
                    })
                  }
                >
                  {actor.enabled ? '暂停' : '核对并恢复'}
                </AdminButton>
              </div>
            </article>
          ))}
        </div>
      </AdminSection>

      <AdminDisclosure
        title="最近行动记录"
        icon="monitor"
        description="保留本页最新 50 条记录；展开查看实际执行结果。"
      >
        <ActionLog logs={data?.logs.slice(0, 50) ?? []} />
      </AdminDisclosure>

      <AdminDrawer
        isOpen={panel !== null}
        onClose={() => setPanel(null)}
        title={panelTitle}
        busy={busy}
        className="admin-form-surface"
      >
        <div className="admin-form-surface grid min-w-0 gap-5">
          {error && <RequestNotice message={error} />}
          {!online && (
            <RequestNotice message="网络已断开，请恢复连接后再提交。" />
          )}
          {panel?.kind === 'settings' && draft && (
            <form onSubmit={saveSettings} className="grid min-w-0 gap-5">
              <fieldset
                className="admin-field-group"
                disabled={busy || !online}
              >
                <legend>调度与额度</legend>
                <div className="grid gap-4">
                  <label className="flex min-h-11 items-center gap-3">
                    <input
                      type="checkbox"
                      checked={draft.enabled}
                      onChange={(event) =>
                        setDraft({ ...draft, enabled: event.target.checked })
                      }
                    />
                    <span>启用自动行动</span>
                  </label>
                  <div className="admin-form-grid">
                    {(
                      [
                        ['intervalMinutes', '行动间隔（分钟）', 5, 180],
                        ['actionsPerDay', '每名每日行动上限', 1, 48],
                        ['listingsPerDay', '每名每日寄售上限', 0, 5],
                        [
                          'rankingChallengesPerDay',
                          '每名每日榜单挑战上限',
                          0,
                          5,
                        ],
                      ] as const
                    ).map(([key, label, min, max]) => (
                      <label key={key} className="grid gap-2">
                        <span>{label}</span>
                        <input
                          type="number"
                          inputMode="numeric"
                          min={min}
                          max={max}
                          step={1}
                          required
                          value={Number.isFinite(draft[key]) ? draft[key] : ''}
                          onChange={(event) =>
                            setDraft({
                              ...draft,
                              [key]: event.target.valueAsNumber,
                            })
                          }
                        />
                      </label>
                    ))}
                  </div>
                </div>
              </fieldset>
              <fieldset
                className="admin-field-group"
                disabled={busy || !online}
              >
                <legend>允许的玩法</legend>
                <div className="grid gap-2">
                  {(
                    [
                      [
                        'explorationEnabled',
                        '云游历练',
                        '累积历练所得，按原规则领取灵石、修为与材料。',
                      ],
                      [
                        'secretRealmEnabled',
                        '天灵秘境',
                        '遵守开放状态、入场消耗与每日限制，实际击败守卫后结算。',
                      ],
                      [
                        'auctionEnabled',
                        '拍卖寄售',
                        '仅寄售自己库存中的物品，受每日寄售额度约束。',
                      ],
                      [
                        'rankingEnabled',
                        '天骄榜挑战',
                        '沿用游戏战斗与榜单规则，结果可能成功或失败。',
                      ],
                    ] as const
                  ).map(([key, label, hint]) => (
                    <label
                      key={key}
                      className="flex min-h-11 items-start gap-3 py-2"
                    >
                      <input
                        className="mt-1"
                        type="checkbox"
                        checked={draft[key]}
                        onChange={(event) =>
                          setDraft({ ...draft, [key]: event.target.checked })
                        }
                      />
                      <span className="min-w-0">
                        <strong className="block">{label}</strong>
                        <small className="mt-1 block leading-relaxed text-[var(--admin-muted)]">
                          {hint}
                        </small>
                      </span>
                    </label>
                  ))}
                </div>
              </fieldset>
              <p className="text-sm leading-relaxed text-[var(--admin-muted)]">
                关闭总开关会停止安排新行动；已开始的操作会安全结束。每次仅执行一个动作，不因停机补发收益。
              </p>
              <div className="admin-form-actions">
                <AdminButton
                  type="submit"
                  variant="primary"
                  pending={busy}
                  disabled={!online}
                >
                  {draft.enabled ? '确认保存并启用' : '确认保存设置'}
                </AdminButton>
                <AdminButton disabled={busy} onClick={() => setPanel(null)}>
                  取消
                </AdminButton>
              </div>
            </form>
          )}
          {panel?.kind === 'create' && (
            <form onSubmit={createActors} className="grid gap-5">
              <div className="admin-readout">
                <strong>生成普通修行角色</strong>
                <p className="mt-2 text-sm leading-relaxed">
                  随机姓名与修行倾向，按现有规则积累成长。当前可用名额{' '}
                  {remaining} 名，总上限 {maxActors} 名。
                </p>
              </div>
              <label className="grid gap-2">
                <span>生成数量</span>
                <input
                  type="number"
                  inputMode="numeric"
                  min={1}
                  max={Math.min(10, remaining)}
                  step={1}
                  required
                  disabled={busy || !online || remaining === 0}
                  value={Number.isFinite(createCount) ? createCount : ''}
                  onChange={(event) =>
                    setCreateCount(event.target.valueAsNumber)
                  }
                />
              </label>
              <p className="text-sm leading-relaxed text-[var(--admin-muted)]">
                建议先少量启用，观察资源产出和寄售情况后再增加。生成角色不会伪造真人在线人数。
              </p>
              <div className="admin-form-actions">
                <AdminButton
                  type="submit"
                  variant="primary"
                  pending={busy}
                  pendingLabel="生成中…"
                  disabled={!online || remaining === 0}
                >
                  确认生成
                </AdminButton>
                <AdminButton disabled={busy} onClick={() => setPanel(null)}>
                  取消
                </AdminButton>
              </div>
            </form>
          )}
          {panel?.kind === 'actor' && selected && (
            <>
              <div className="admin-readout">
                <h3>{selected.name}</h3>
                <p className="text-sm">
                  {selected.realm} · {selected.realmStage} ·{' '}
                  {actorStatus(selected, data?.settings.enabled ?? false)}
                </p>
                <p className="mt-2 text-sm leading-relaxed break-words">
                  {selected.personality || '修行倾向暂无记录'}
                </p>
                <dl className="mt-4 grid gap-3 text-sm">
                  <div>
                    <dt className="text-[var(--admin-muted)]">最近行动</dt>
                    <dd className="mt-1 break-words">
                      {selected.lastSummary || '暂无'} ·{' '}
                      {moment(selected.lastActionAt)}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-[var(--admin-muted)]">下次安排</dt>
                    <dd className="mt-1">
                      {selected.enabled && data?.settings.enabled
                        ? moment(selected.nextActionAt)
                        : '已暂停'}
                    </dd>
                  </div>
                </dl>
              </div>
              {selected.lastError && (
                <RequestNotice message={selected.lastError} />
              )}
              {needsReview(selected) && (
                <div className="admin-readout text-sm leading-relaxed">
                  该修士有结果未确认的行动，已暂停后续调度。请核对角色资源和下方记录后再恢复；恢复只安排新行动，不会重新执行旧计划。
                </div>
              )}
              <div>
                <AdminButton
                  disabled={blocked || selected.state === '道身已逝'}
                  variant={selected.enabled ? 'default' : 'primary'}
                  onClick={() =>
                    setPanel({
                      kind: 'confirm',
                      action: 'actor',
                      id: selected.id,
                      enabled: !selected.enabled,
                    })
                  }
                >
                  {selected.enabled
                    ? '暂停这名修士'
                    : '已核对记录，恢复后续调度'}
                </AdminButton>
              </div>
              <h3 className="text-sm font-semibold">该修士最近行动</h3>
              <p className="text-xs leading-relaxed text-[var(--admin-muted)]">
                以下为全局最新 50 条记录中属于该修士的记录。
              </p>
              <ActionLog
                logs={
                  data?.logs
                    .filter((log) => log.actorName === selected.name)
                    .slice(0, 50) ?? []
                }
              />
            </>
          )}
          {panel?.kind === 'actor' && !selected && (
            <p className="admin-empty">该修士已不存在，请关闭面板后刷新。</p>
          )}
          {panel?.kind === 'confirm' && (
            <>
              <div className="admin-readout text-sm leading-relaxed">
                {panel.action === 'tick'
                  ? '立即安排一次调度，仍遵守行动间隔、每日额度和玩法开关。提交后查看最新行动记录即可。'
                  : panel.action === 'global'
                    ? panel.enabled
                      ? '确认启用已开放的系统修士行动？启用后会按设置执行真实修炼、战斗及寄售。'
                      : '暂停安排所有新的自动行动。已经开始的行动会继续到安全结束。'
                    : panel.enabled
                      ? `确认已核对「${confirmationActor?.name ?? '该修士'}」的记录并恢复后续调度？结果未确认的旧行动不会重放。`
                      : `确认暂停「${confirmationActor?.name ?? '该修士'}」的后续调度？`}
              </div>
              <div className="admin-form-actions">
                <AdminButton
                  variant={
                    panel.action !== 'tick' && !panel.enabled
                      ? 'danger'
                      : 'primary'
                  }
                  pending={busy}
                  disabled={!online || !data}
                  onClick={confirmAction}
                >
                  {panel.action === 'tick'
                    ? '确认调度一次'
                    : panel.enabled
                      ? '确认启用'
                      : '确认暂停'}
                </AdminButton>
                <AdminButton disabled={busy} onClick={() => setPanel(null)}>
                  取消
                </AdminButton>
              </div>
            </>
          )}
        </div>
      </AdminDrawer>
    </div>
  );
}
