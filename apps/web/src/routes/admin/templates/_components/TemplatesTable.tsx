import { AdminButton } from '@app/routes/admin/_components/AdminButton';
import { AdminSelect } from '@app/routes/admin/_components/AdminFields';
import { useAdminToast } from '@app/routes/admin/_components/useAdminToast';
import { apiFetch } from '@app/lib/api/fetch';
import { TemplateStatus } from '@daoyou/contracts/admin/broadcast';
import { useEffect, useState } from 'react';

interface TemplateItem {
  id: string;
  channel: 'email' | 'game_mail';
  name: string;
  status: TemplateStatus;
  subjectTemplate: string | null;
  updatedAt: string;
}

export function TemplatesTable() {
  const { pushToast } = useAdminToast();
  const [loading, setLoading] = useState(true);
  const [channel, setChannel] = useState<'all' | 'email' | 'game_mail'>('all');
  const [status, setStatus] = useState<'all' | 'active' | 'disabled'>('all');
  const [items, setItems] = useState<TemplateItem[]>([]);

  const fetchTemplates = async () => {
    setLoading(true);
    try {
      const query = new URLSearchParams();
      if (channel !== 'all') query.set('channel', channel);
      if (status !== 'all') query.set('status', status);
      const res = await apiFetch(`/api/admin/templates?${query.toString()}`);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? '加载模板失败');
      setItems(data.templates ?? []);
    } catch (error) {
      pushToast({
        message: error instanceof Error ? error.message : '加载模板失败',
        tone: 'danger',
      });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    let cancelled = false;

    const loadTemplates = async () => {
      try {
        const query = new URLSearchParams();
        if (channel !== 'all') query.set('channel', channel);
        if (status !== 'all') query.set('status', status);
        const res = await apiFetch(`/api/admin/templates?${query.toString()}`);
        const data = await res.json();
        if (!res.ok) throw new Error(data.error ?? '加载模板失败');
        if (!cancelled) {
          setItems(data.templates ?? []);
        }
      } catch (error) {
        if (cancelled) return;
        pushToast({
          message: error instanceof Error ? error.message : '加载模板失败',
          tone: 'danger',
        });
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    };

    void loadTemplates();

    return () => {
      cancelled = true;
    };
  }, [channel, pushToast, status]);

  const toggleStatus = async (id: string) => {
    try {
      const res = await apiFetch(`/api/admin/templates/${id}/toggle`, {
        method: 'POST',
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? '切换状态失败');
      pushToast({ message: '模板状态已更新', tone: 'success' });
      fetchTemplates();
    } catch (error) {
      pushToast({
        message: error instanceof Error ? error.message : '切换状态失败',
        tone: 'danger',
      });
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <AdminSelect
          label="频道"
          size="sm"
          value={channel}
          onChange={(value) =>
            setChannel(value as 'all' | 'email' | 'game_mail')
          }
        >
          <option value="all">全部频道</option>
          <option value="email">email</option>
          <option value="game_mail">game_mail</option>
        </AdminSelect>
        <AdminSelect
          label="状态"
          size="sm"
          value={status}
          onChange={(value) =>
            setStatus(value as 'all' | 'active' | 'disabled')
          }
        >
          <option value="all">全部状态</option>
          <option value="active">active</option>
          <option value="disabled">disabled</option>
        </AdminSelect>
        <AdminButton href="/admin/templates/new" variant="primary">
          新建模板
        </AdminButton>
      </div>

      <div className="border-ink/15 bg-paper/80 overflow-x-auto border border-dashed">
        <table className="admin-responsive-list w-full min-w-[720px] text-sm">
          <thead className="border-ink/10 text-ink-secondary border-b text-left">
            <tr>
              <th className="px-3 py-2">名称</th>
              <th className="px-3 py-2">频道</th>
              <th className="px-3 py-2">状态</th>
              <th className="px-3 py-2">主题模板</th>
              <th className="px-3 py-2">更新时间</th>
              <th className="px-3 py-2">操作</th>
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr>
                <td className="text-ink-secondary px-3 py-4" colSpan={6}>
                  加载中...
                </td>
              </tr>
            ) : items.length === 0 ? (
              <tr>
                <td className="text-ink-secondary px-3 py-4" colSpan={6}>
                  暂无模板
                </td>
              </tr>
            ) : (
              items.map((item) => (
                <tr key={item.id} className="border-ink/8 border-b">
                  <td data-label="名称" className="text-ink px-3 py-2">
                    {item.name}
                  </td>
                  <td data-label="频道" className="px-3 py-2">
                    {item.channel}
                  </td>
                  <td data-label="状态" className="px-3 py-2">
                    {item.status}
                  </td>
                  <td
                    data-label="主题模板"
                    className="max-w-[260px] truncate px-3 py-2"
                  >
                    {item.subjectTemplate ?? '-'}
                  </td>
                  <td data-label="更新时间" className="px-3 py-2">
                    {new Date(item.updatedAt).toLocaleString()}
                  </td>
                  <td data-label="操作" className="px-3 py-2">
                    <div className="flex gap-2">
                      <AdminButton
                        href={`/admin/templates/${item.id}`}
                        variant="secondary"
                      >
                        编辑
                      </AdminButton>
                      <AdminButton
                        onClick={() => toggleStatus(item.id)}
                        variant="secondary"
                      >
                        {item.status === 'active' ? '停用' : '启用'}
                      </AdminButton>
                    </div>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
