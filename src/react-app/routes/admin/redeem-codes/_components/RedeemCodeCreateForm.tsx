import { useInkUI } from '@app/components/providers/InkUIProvider';
import { InkInput } from '@app/components/ui/InkInput';
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { AdminButton } from '../../_components/AdminButton';
import { AdminSection } from '../../_components/AdminSection';
import { RewardSelectionEditor } from '../../_components/RewardSelectionEditor';
import {
  createSpiritStoneDraft,
  parseRewardSelectionDrafts,
  type RewardSelectionDraft,
} from '../../_components/RewardSelectionEditor.helpers';

export function RedeemCodeCreateForm() {
  const { pushToast } = useInkUI();
  const navigate = useNavigate();

  const [code, setCode] = useState('');
  const [rewardSelections, setRewardSelections] = useState<
    RewardSelectionDraft[]
  >([createSpiritStoneDraft()]);
  const [mailTitle, setMailTitle] = useState('');
  const [mailContent, setMailContent] = useState('');
  const [totalLimit, setTotalLimit] = useState('');
  const [startsAt, setStartsAt] = useState('');
  const [endsAt, setEndsAt] = useState('');
  const [loading, setLoading] = useState(false);
  const [createdCode, setCreatedCode] = useState('');

  const submit = async () => {
    if (!mailTitle.trim() || !mailContent.trim()) {
      pushToast({ message: '请填写邮件标题与正文', tone: 'warning' });
      return;
    }

    let parsedRewardSelections;
    try {
      parsedRewardSelections = parseRewardSelectionDrafts(rewardSelections);
    } catch (error) {
      pushToast({
        message: error instanceof Error ? error.message : '奖励配置错误',
        tone: 'warning',
      });
      return;
    }

    setLoading(true);
    try {
      const payload = {
        code: code.trim() || undefined,
        rewardSelections: parsedRewardSelections,
        mailTitle: mailTitle.trim(),
        mailContent: mailContent.trim(),
        totalLimit: totalLimit.trim() ? Number(totalLimit.trim()) : null,
        startsAt: startsAt || undefined,
        endsAt: endsAt || undefined,
      };

      const response = await fetch('/api/admin/redeem-codes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await response.json();
      if (!response.ok) {
        throw new Error(data.error ?? '创建兑换码失败');
      }

      const finalCode = data.redeemCode?.code || '';
      setCreatedCode(finalCode);
      pushToast({
        message: finalCode ? `创建成功：${finalCode}` : '兑换码创建成功',
        tone: 'success',
      });
      navigate('/admin/redeem-codes');
    } catch (error) {
      pushToast({
        message: error instanceof Error ? error.message : '创建兑换码失败',
        tone: 'danger',
      });
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="admin-form-stack">
      <AdminSection
        title="基本设置"
        description="设置兑换码和领取奖励时收到的邮件。"
      >
        <InkInput
          label="兑换码（可选，留空自动生成）"
          value={code}
          onChange={(value) => setCode(value.toUpperCase())}
          placeholder="例如：SPRING2026"
          disabled={loading}
        />
        <InkInput
          label="邮件标题"
          value={mailTitle}
          onChange={setMailTitle}
          placeholder="例如：活动兑换奖励"
          disabled={loading}
        />
        <InkInput
          label="邮件正文"
          value={mailContent}
          onChange={setMailContent}
          placeholder="请输入奖励邮件正文"
          multiline
          rows={6}
          disabled={loading}
        />
      </AdminSection>

      <AdminSection title="使用限制" description="设置可兑换次数和有效时间。">
        <InkInput
          label="总次数（可选，留空=不限）"
          value={totalLimit}
          onChange={setTotalLimit}
          placeholder="例如：100"
          disabled={loading}
        />
        <div className="admin-form-grid">
          <InkInput
            label="生效时间（可选）"
            type="datetime-local"
            value={startsAt}
            onChange={(value) => setStartsAt(value)}
            disabled={loading}
          />
          <InkInput
            label="结束时间（可选）"
            type="datetime-local"
            value={endsAt}
            onChange={(value) => setEndsAt(value)}
            disabled={loading}
          />
        </div>
      </AdminSection>

      <AdminSection title="奖励内容" description="配置兑换成功后发放的奖励。">
        <RewardSelectionEditor
          value={rewardSelections}
          onChange={setRewardSelections}
          disabled={loading}
        />
      </AdminSection>

      <AdminSection title="创建兑换码">
        {createdCode && (
          <p className="text-ink-secondary text-sm" role="status">
            最新创建兑换码：<span className="font-mono">{createdCode}</span>
          </p>
        )}
        <div className="admin-form-actions">
          <AdminButton variant="primary" onClick={submit} disabled={loading}>
            {loading ? '创建中...' : '创建兑换码'}
          </AdminButton>
          <AdminButton href="/admin/redeem-codes" variant="secondary">
            返回列表
          </AdminButton>
        </div>
      </AdminSection>
    </div>
  );
}
