import { AdminSection } from '../_components/AdminSection';
import { RedeemCodesTable } from './_components/RedeemCodesTable';

export default function RedeemCodesPage() {
  return (
    <div className="admin-form-page">
      <header className="border-ink/15 bg-bgpaper/90 border border-dashed p-6">
        <p className="text-ink-secondary text-xs tracking-[0.2em]">
          REDEEM CODES
        </p>
        <h2 className="font-heading text-ink mt-2 text-4xl">兑换码管理</h2>
        <p className="text-ink-secondary mt-2 text-sm">
          管理兑换码状态、名额与生效时间，奖励通过游戏内邮件发放。
        </p>
      </header>

      <AdminSection title="兑换码列表" icon="gift">
        <RedeemCodesTable />
      </AdminSection>
    </div>
  );
}
