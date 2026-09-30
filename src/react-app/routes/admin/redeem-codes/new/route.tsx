import { RedeemCodeCreateForm } from '../_components/RedeemCodeCreateForm';

export default function NewRedeemCodePage() {
  return (
    <div className="admin-form-page">
      <header className="border-ink/15 bg-bgpaper/90 border border-dashed p-6">
        <p className="text-ink-secondary text-xs tracking-[0.2em]">
          NEW REDEEM CODE
        </p>
        <h2 className="font-heading text-ink mt-2 text-4xl">新建兑换码</h2>
      </header>

      <div className="admin-form-host">
        <RedeemCodeCreateForm />
      </div>
    </div>
  );
}
