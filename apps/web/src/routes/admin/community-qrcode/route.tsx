import { Toast } from '@app/components/design-system/toast';
import { InputField } from '@app/components/design-system/input';
import { AdminButton } from '../_components/AdminButton';
import { apiFetch } from '@app/lib/api/fetch';

import { useCallback, useEffect, useState } from 'react';
import { AdminSection } from '../_components/AdminSection';

type LoadState = {
  groupNumber: string;
  customized: boolean;
};

export default function CommunityQqGroupAdminPage() {
  const { add: addToast } = Toast.useToastManager();
  const [groupNumber, setGroupNumber] = useState('');
  const [customized, setCustomized] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    const response = await apiFetch('/api/admin/community-group');
    const data = (await response.json()) as LoadState & { error?: string };
    if (!response.ok) {
      throw new Error(data.error ?? '加载配置失败');
    }
    setGroupNumber(data.groupNumber ?? '');
    setCustomized(Boolean(data.customized));
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        await load();
      } catch (error) {
        if (!cancelled) {
          addToast({
            title: error instanceof Error ? error.message : '加载配置失败',
            type: 'danger',
          });
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [load, addToast]);

  const submit = async () => {
    const trimmed = groupNumber.trim();
    if (!trimmed) {
      addToast({ title: '请填写 QQ 群号', type: 'warning' });
      return;
    }

    setSaving(true);
    try {
      const response = await apiFetch('/api/admin/community-group', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ groupNumber: trimmed }),
      });
      const data = await response.json();
      if (!response.ok) {
        throw new Error(data.error ?? '保存失败');
      }
      setGroupNumber(data.groupNumber ?? trimmed);
      setCustomized(true);
      addToast({ title: '已保存，玩家端将显示新的 QQ 群号', type: 'success' });
      await load();
    } catch (error) {
      addToast({
        title: error instanceof Error ? error.message : '保存失败',
        type: 'danger',
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="admin-form-page">
      <header className="border-ink/15 bg-paper border border-dashed p-6">
        <p className="text-ink-secondary text-xs tracking-[0.22em]">
          COMMUNITY
        </p>
        <h2 className="font-heading text-ink mt-2 text-3xl">QQ 交流群</h2>
        <p className="text-ink-secondary mt-3 max-w-2xl text-sm leading-7">
          在这里维护玩家端展示的 QQ
          群号。保存后即时生效，玩家页会直接读取最新配置；
          若数据库没有配置，则回退为默认群号 `1107586928`。
        </p>
      </header>

      <AdminSection title="交流群设置" icon="users">
        {!customized && !loading ? (
          <p className="text-ink-secondary text-sm">
            尚未自定义群号，玩家端使用默认群号。保存后将使用这里的设置。
          </p>
        ) : null}

        <InputField
          label="QQ 群号"
          value={groupNumber}
          onValueChange={setGroupNumber}
          placeholder="1107586928"
          hint="仅支持 5 到 12 位数字。"
          disabled={loading || saving}
        />

        <div className="admin-form-actions">
          <AdminButton
            type="button"
            variant="primary"
            disabled={loading || saving}
            onClick={() => void submit()}
          >
            {saving ? '保存中…' : '保存'}
          </AdminButton>
          <AdminButton
            type="button"
            variant="secondary"
            disabled={loading || saving}
            onClick={() => void load()}
          >
            重新加载
          </AdminButton>
        </div>
      </AdminSection>
      <AdminSection
        title="展示预览"
        description="显示当前输入的内容，保存后才会对玩家生效。"
      >
        <div className="admin-readout">
          <p className="text-ink-secondary text-xs tracking-[0.16em]">
            QQ 群号
          </p>
          <p className="text-ink mt-2 text-2xl tracking-[0.18em]">
            {groupNumber || '1107586928'}
          </p>
        </div>
      </AdminSection>
    </div>
  );
}
