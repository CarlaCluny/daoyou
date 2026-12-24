import { AdminButton } from '@app/routes/admin/_components/AdminButton';
import { apiFetch } from '@app/lib/api/fetch';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AdminDrawer } from '../_components/AdminDrawer';
import { AdminDisclosure, AdminSection } from '../_components/AdminSection';

type Template = { id: string; label: string; realm: string; stage: string };
type Player = {
  id: string;
  userId: string;
  name: string;
  realm: string;
  stage: string;
};
type Preview = {
  cultivatorId: string;
  playerName: string;
  realm: string;
  stage: string;
  previewToken: string;
  sections: {
    title: string;
    rows: { label: string; before: string; after: string }[];
  }[];
  blockers: string[];
  notes: string[];
  products: {
    name: string;
    productType: string;
    quality: string;
    slot: string | null;
  }[];
};
type History = {
  id: string;
  action: string;
  realm: string;
  stage: string;
  createdAt: string;
  actorUserId: string;
  restoredFrom: string | null;
  restoreSupported?: boolean;
  restoreBlockedReason?: string;
};

const equipmentSlotLabels: Record<string, string> = {
  weapon: '法兵',
  head: '冠盔',
  armor: '法衣',
  necklace: '项链',
  belt: '腰带',
  footwear: '靴履',
};

async function request<T>(path: string, body?: unknown): Promise<T> {
  const response = await apiFetch(`/api/admin/power-templates${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    credentials: 'same-origin',
    cache: 'no-store',
    signal: AbortSignal.timeout(90_000),
    ...(body === undefined
      ? {}
      : {
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        }),
  });
  if (response.status === 401 || response.status === 403)
    throw new Error('登录已过期或无管理权限，请重新登录管理员账号。');
  const result = (await response.json()) as {
    success: boolean;
    data: T;
    error?: string;
  };
  if (!response.ok || !result.success)
    throw new Error(result.error || '操作未完成，请重试。');
  return result.data;
}

function messageOf(error: unknown) {
  if (error instanceof DOMException && error.name === 'TimeoutError')
    return '请求超时。写入结果可能尚未返回，请先刷新操作记录；重试会沿用同一操作编号。';
  return error instanceof Error ? error.message : '操作失败，请重试。';
}

export default function PowerTemplatesAdminPage() {
  const [templates, setTemplates] = useState<Template[]>([]);
  const [notes, setNotes] = useState<string[]>([]);
  const [query, setQuery] = useState('');
  const [players, setPlayers] = useState<Player[] | null>(null);
  const [player, setPlayer] = useState<Player | null>(null);
  const [templateId, setTemplateId] = useState('');
  const [preview, setPreview] = useState<Preview | null>(null);
  const [history, setHistory] = useState<History[]>([]);
  const [historyError, setHistoryError] = useState('');
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const mounted = useRef(false);
  const locked = useRef(false);
  const operationIds = useRef(new Map<string, string>());
  const historyRequest = useRef(0);
  const selected = templates.find((entry) => entry.id === templateId);

  const run = useCallback(async (label: string, task: () => Promise<void>) => {
    if (locked.current) return;
    locked.current = true;
    setBusy(label);
    setError('');
    setSuccess('');
    try {
      await task();
    } catch (cause) {
      if (mounted.current) setError(messageOf(cause));
    } finally {
      locked.current = false;
      if (mounted.current) setBusy('');
    }
  }, []);

  const loadCatalog = useCallback(
    () =>
      run('catalog', async () => {
        const data = await request<{ templates: Template[]; notes: string[] }>(
          '/catalog',
        );
        if (!mounted.current) return;
        setTemplates(data.templates);
        setNotes(data.notes);
        setTemplateId((current) => current || data.templates[0]?.id || '');
      }),
    [run],
  );

  useEffect(() => {
    mounted.current = true;
    const timer = window.setTimeout(() => {
      void loadCatalog();
    }, 0);
    return () => {
      mounted.current = false;
      window.clearTimeout(timer);
    };
  }, [loadCatalog]);

  async function loadHistory(id: string) {
    const sequence = ++historyRequest.current;
    setHistoryError('');
    try {
      const data = await request<{ history: History[] }>(
        `/history?cultivatorId=${encodeURIComponent(id)}`,
      );
      if (mounted.current && sequence === historyRequest.current)
        setHistory(data.history);
    } catch (cause) {
      if (mounted.current && sequence === historyRequest.current)
        setHistoryError(messageOf(cause));
    }
  }

  function operationId(key: string) {
    const current = operationIds.current.get(key) || crypto.randomUUID();
    operationIds.current.set(key, current);
    return current;
  }

  async function apply() {
    if (!preview || preview.blockers.length) return;
    await run('apply', async () => {
      await request('/apply', {
        cultivatorId: preview.cultivatorId,
        realm: preview.realm,
        stage: preview.stage,
        previewToken: preview.previewToken,
        requestId: operationId(`apply:${preview.previewToken}`),
      });
      if (!mounted.current) return;
      setSuccess(
        `${preview.playerName}已套用${preview.realm}·${preview.stage}模板。`,
      );
      setPreview(null);
      setPlayer((current) =>
        current
          ? { ...current, realm: preview.realm, stage: preview.stage }
          : null,
      );
      await loadHistory(preview.cultivatorId);
    });
  }

  return (
    <div className="admin-form-page">
      <header>
        <h1 className="text-xl font-semibold">战力模板</h1>
        <p className="text-ink-secondary mt-2 text-sm">
          按当前规则生成境界修炼，先预览，再套用。
        </p>
      </header>
      {error && (
        <p
          role="alert"
          className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900"
        >
          {error}
        </p>
      )}
      {success && (
        <p
          role="status"
          className="rounded-lg border border-emerald-300 bg-emerald-50 p-3 text-sm text-emerald-900"
        >
          {success}
        </p>
      )}
      <AdminSection
        title="选择玩家"
        icon="users"
        description="搜索角色名称或角色编号。"
      >
        <form
          className="flex flex-wrap gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            void run('search', async () => {
              const data = await request<{ players: Player[] }>(
                `/players?q=${encodeURIComponent(query.trim())}`,
              );
              if (mounted.current) setPlayers(data.players);
            });
          }}
        >
          <label className="min-w-0 flex-1">
            <span className="sr-only">玩家搜索</span>
            <input
              className="w-full rounded-lg border p-3"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="角色名称或编号"
              maxLength={100}
              disabled={Boolean(busy)}
            />
          </label>
          <AdminButton
            type="submit"
            disabled={Boolean(busy)}
            pending={busy === 'search'}
          >
            搜索玩家
          </AdminButton>
        </form>
        {players?.length === 0 && (
          <p className="mt-3 text-sm">没有找到符合条件的活跃角色。</p>
        )}
        {players && players.length > 0 && (
          <div className="mt-3 grid gap-2 sm:grid-cols-2">
            {players.map((entry) => (
              <button
                type="button"
                key={entry.id}
                disabled={Boolean(busy)}
                aria-pressed={player?.id === entry.id}
                className={`rounded-lg border p-3 text-left ${player?.id === entry.id ? 'border-emerald-700 bg-emerald-50' : ''}`}
                onClick={() => {
                  setPlayer(entry);
                  setPreview(null);
                  setHistory([]);
                  void loadHistory(entry.id);
                }}
              >
                <strong>{entry.name}</strong>
                <span className="ml-2 text-sm">
                  {entry.realm}·{entry.stage}
                </span>
                <span className="text-ink-secondary mt-1 block text-xs break-all">
                  {entry.id}
                </span>
              </button>
            ))}
          </div>
        )}
        {player && (
          <p className="mt-3 text-sm">
            已选：<strong>{player.name}</strong> · {player.realm}
            {player.stage}
          </p>
        )}
      </AdminSection>
      <AdminSection
        title="选择境界模板"
        icon="game"
        description="炼体、洗髓及其他成长按目标境界的合法上限计算。"
      >
        {templates.length === 0 ? (
          <div>
            <p role="status">
              {busy === 'catalog' ? '正在读取模板规则……' : '尚未取得模板列表。'}
            </p>
            <AdminButton
              onClick={() => void loadCatalog()}
              disabled={Boolean(busy)}
            >
              重新加载
            </AdminButton>
          </div>
        ) : (
          <>
            <label className="block">
              <span className="mb-2 block text-sm">目标境界与阶段</span>
              <select
                className="w-full rounded-lg border p-3"
                value={templateId}
                disabled={Boolean(busy)}
                onChange={(event) => {
                  setTemplateId(event.target.value);
                  setPreview(null);
                }}
              >
                {templates.map((entry) => (
                  <option key={entry.id} value={entry.id}>
                    {entry.label}
                  </option>
                ))}
              </select>
            </label>
            <div className="admin-form-actions">
              <AdminButton
                variant="primary"
                disabled={!player || !selected || Boolean(busy)}
                pending={busy === 'preview'}
                pendingLabel="生成预览……"
                onClick={() => {
                  if (!player || !selected) return;
                  void run('preview', async () => {
                    const data = await request<Preview>('/preview', {
                      cultivatorId: player.id,
                      realm: selected.realm,
                      stage: selected.stage,
                    });
                    if (mounted.current) setPreview(data);
                  });
                }}
              >
                预览修炼方案
              </AdminButton>
            </div>
          </>
        )}
        {notes.length > 0 && (
          <ul className="text-ink-secondary mt-3 space-y-2 text-sm">
            {notes.map((note) => (
              <li key={note}>{note}</li>
            ))}
          </ul>
        )}
      </AdminSection>
      <AdminDisclosure
        title="操作记录与恢复"
        description="查看当前玩家的模板操作；恢复前会检查数据是否已发生变化。"
        icon="monitor"
      >
        {!player ? (
          <p>请先选择玩家。</p>
        ) : (
          <>
            <AdminButton
              disabled={Boolean(busy)}
              onClick={() => void loadHistory(player.id)}
            >
              刷新记录
            </AdminButton>
            {historyError && (
              <p role="alert" className="mt-3 text-sm">
                {historyError}
              </p>
            )}
            {!historyError && history.length === 0 && (
              <p className="mt-3 text-sm">暂无操作记录。</p>
            )}
            <div className="mt-3 space-y-3">
              {history.map((entry) => (
                <div key={entry.id} className="rounded-lg border p-3">
                  <p className="font-medium">
                    {entry.action === 'restore' ? '恢复配置' : '套用模板'} ·{' '}
                    {entry.realm}
                    {entry.stage}
                  </p>
                  <p className="text-ink-secondary my-2 text-xs">
                    {new Date(entry.createdAt).toLocaleString()}
                  </p>
                  {entry.restoreBlockedReason && (
                    <p className="text-ink-secondary mb-3 text-xs">
                      {entry.restoreBlockedReason}
                    </p>
                  )}
                  {entry.action === 'apply' && (
                    <AdminButton
                      disabled={
                        Boolean(busy) || entry.restoreSupported === false
                      }
                      pending={busy === entry.id}
                      onClick={() => {
                        if (
                          !window.confirm(
                            `恢复“${player.name}”套用此模板前的配置？数据变化冲突时系统会拒绝恢复。`,
                          )
                        )
                          return;
                        void run(entry.id, async () => {
                          await request('/restore', {
                            historyId: entry.id,
                            requestId: operationId(`restore:${entry.id}`),
                          });
                          if (!mounted.current) return;
                          setPreview(null);
                          setSuccess('原配置已恢复，请刷新玩家信息。');
                          await loadHistory(player.id);
                        });
                      }}
                    >
                      恢复此操作前配置
                    </AdminButton>
                  )}
                </div>
              ))}
            </div>
          </>
        )}
      </AdminDisclosure>
      <AdminDrawer
        isOpen={preview !== null}
        onClose={() => {
          if (!busy) setPreview(null);
        }}
        busy={Boolean(busy)}
        title="确认修炼方案"
        footer={
          <div className="flex flex-wrap gap-3">
            <AdminButton
              disabled={Boolean(busy)}
              onClick={() => setPreview(null)}
            >
              返回调整
            </AdminButton>
            <AdminButton
              variant="primary"
              pending={busy === 'apply'}
              disabled={
                !preview || preview.blockers.length > 0 || Boolean(busy)
              }
              onClick={() => void apply()}
            >
              确认套用
            </AdminButton>
          </div>
        }
      >
        {preview && (
          <div className="space-y-4">
            <p className="text-lg font-semibold">
              {preview.playerName} → {preview.realm}·{preview.stage}
            </p>
            {error && (
              <p
                role="alert"
                className="rounded-lg bg-amber-50 p-3 text-sm text-amber-900"
              >
                {error}
              </p>
            )}
            {preview.blockers.map((blocker) => (
              <p
                key={blocker}
                role="alert"
                className="rounded-lg border border-amber-300 p-3 text-sm"
              >
                {blocker}
              </p>
            ))}
            {preview.sections.map((section, index) => (
              <AdminDisclosure
                key={section.title}
                title={section.title}
                defaultOpen={index === 0}
              >
                <div className="space-y-3">
                  {section.rows.map((row) => (
                    <div key={row.label} className="border-b pb-2 text-sm">
                      <p className="font-medium">{row.label}</p>
                      <p className="text-ink-secondary mt-1 break-words">
                        原：{row.before}
                      </p>
                      <p className="mt-1 break-words">新：{row.after}</p>
                    </div>
                  ))}
                </div>
              </AdminDisclosure>
            ))}
            <AdminDisclosure title="配套功法与装备">
              <ul className="space-y-3 text-sm">
                {preview.products.map((product, index) => (
                  <li
                    key={`${product.name}:${index}`}
                    className="rounded-lg border p-3"
                  >
                    <strong>{product.name}</strong>
                    <span className="ml-2">{product.quality}</span>
                    <p className="text-ink-secondary mt-1">
                      {product.productType === 'gongfa'
                        ? '功法'
                        : (equipmentSlotLabels[product.slot ?? ''] ?? '道装')}
                    </p>
                  </li>
                ))}
              </ul>
            </AdminDisclosure>
            {preview.notes.map((note) => (
              <p className="text-ink-secondary text-sm" key={note}>
                {note}
              </p>
            ))}
          </div>
        )}
      </AdminDrawer>
    </div>
  );
}
