import { GameMailBroadcastForm } from './GameMailBroadcastForm';

export default function AdminGameMailBroadcastPage() {
  return (
    <div className="admin-form-page">
      <header className="border-ink/15 bg-bgpaper/90 border border-dashed p-6">
        <p className="text-ink-secondary text-xs tracking-[0.2em]">
          IN-GAME MAIL
        </p>
        <h2 className="font-heading text-ink mt-2 text-4xl">游戏邮件</h2>
        <p className="text-ink-secondary mt-2 text-sm">
          按玩家名称单独发送公告或奖励，也可按创建时间和境界筛选群发。
        </p>
      </header>

      <div className="admin-form-host">
        <GameMailBroadcastForm />
      </div>
    </div>
  );
}
