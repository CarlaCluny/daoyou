# 旧架构脚本存档

本目录保存本服在 Bun + Hono 单体架构时期编写的一次性部署、迁移、预览与验收脚本，仅供查阅。

- 脚本引用旧目录 `src/server`、`src/shared`、`dist/index.js` 和 Bun 运行时，**在当前 Node.js + NestJS monorepo 中不能直接执行**。
- 需要原样运行时，请检出升级前的提交 `fde80af69`。
- `deploy-*.py` 会校验当时的迁移版本并替换旧产物，不能用于新版本发布。新版本发布见 [`docs/releases/2026-12-upstream-nestjs-upgrade.md`](../../docs/releases/2026-12-upstream-nestjs-upgrade.md)。
- 游历修士的初始化、启停与额度已可在后台「游历修士」页面完成，不再需要 `activate-npc-actors.ts`。
