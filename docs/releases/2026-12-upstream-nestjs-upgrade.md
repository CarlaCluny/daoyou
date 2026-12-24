# 同步上游 NestJS 版本：升级说明

本次把上游 `ChurchTao/Daoyou` 的最新主干合入本仓库。上游已从 Hono + Bun 单体改为 NestJS API + React 前端的 pnpm 多包仓库，因此自定义功能不是简单合并，而是移植到了新结构。

## 保留的自定义功能

| 功能 | 新位置 |
| --- | --- |
| 天灵秘境（三连战、每日一次、可配置奖励、天灵丹） | `apps/api/src/secret-realms`、`apps/web/src/routes/game/dungeon` |
| 游历修士（NPC 自动行动） | `apps/api/src/npc`、`/admin/npc-actors` |
| 战力模板（预览、套用、历史） | `/admin/power-templates` |
| 灵石收支与流水 | `/admin/spirit-stones` |
| 模板中心、邮箱群发、定向赠送、宗门贡献奖励 | `/admin/templates`、`/admin/broadcast/*` |
| 后台外观与分组导航 | `apps/web/src/routes/admin` |
| 坊市购买回执、闭关中断处理、断线重连、健康检查、衍极界品牌 | 对应模块内 |

后台只有亮色外观，进入后台时固定使用亮色，离开后恢复玩家选择的主题。

## 不再保留

- 后台“LLM 指标”由上游“AI 用量”取代；“手动迁移”页随旧数据格式一起移除，只保留只读的迁移报告接口。
- 全局 IP 限流由按接口限流取代。Redis 不可用时，受限接口返回 503，不会放行。
- 旧 Bun 运维脚本移到 `scripts/legacy-bun/`，仅供参考，不能直接运行。

## 部署前必须处理

1. **备份数据库。** 迁移 `0100` 会删除上游已退役的表：`bet_battles`、`battle_records_v3`、`battle_replay_archives`、`tower_enemy_floors`。数据删除后只能从备份恢复。
2. **数据库权限。** 迁移需要能创建 `pg_trgm` 扩展。
3. **进行中的天灵秘境。** `0121` 会结束升级前未完成的旧挑战，并退还当天次数；已消耗的天地灵气不退。
4. **运行方式。** API 镜像改用 Node 运行 `dist/main.js`，且不再包含前端文件。前端需单独构建并托管 `apps/web/dist`。原先挂载 `dist/client` 的 compose 配置和旧部署脚本不能沿用。
5. **新增依赖服务。** 除 Postgres 和 Redis 外，还需要 NATS（JetStream）。

## 环境变量

| 变量 | 处理 |
| --- | --- |
| `BACKGROUND_LLM_JOBS` | 生产环境默认开启，会产生模型费用；不需要就设为 `off` |
| `ALTCHA_HMAC_SECRET` | 改为 `CAP_SECRET` |
| `API_IP_RATE_LIMIT_*`、`LLM_PROVIDER` | 已移除 |
| `ALIBABA_*`、`DEEPSEEK_*` 的 `FAST_MODEL` / `ADVANCED_MODEL` | 新增，按 `env/example.env` 填写 |
| `TRUSTED_PROXY_IPS` | 在反向代理后部署时填写代理 IP，否则所有玩家会被当成同一个来源限流；代理必须用真实客户端 IP 覆盖 `X-Real-IP` 请求头 |
| `PLAY_VERIFICATION` | 上游新增的游玩验证，默认开启 |

## LINUX DO 登录

1. 在 `https://connect.linux.do` 申请接入，回调地址填 `<BETTER_AUTH_URL>/api/auth/callback/linuxdo`。
2. API 配置 `LINUXDO_CLIENT_ID` 和 `LINUXDO_CLIENT_SECRET`。
3. 构建前端时设置 `VITE_LINUXDO_LOGIN=on`，登录、注册和账号设置页才会显示入口。

系统按论坛用户 ID 识别账号，不使用 LINUX DO 返回的邮箱，也不会自动并入同邮箱的已有账号。老玩家应先登录原账号，再到账号设置中绑定。通过 LINUX DO 新注册的账号没有真实邮箱，收不到邮件，也不能设置密码登录。

## 已知不兼容

`android-native` 客户端的代码已保留，但不能连接新版 API：验证码由 Altcha 换成 Cap，闭关改为流式接口，副本战斗接口也已更换。需要另行适配。

## 回滚

数据库迁移没有反向脚本。回滚需要恢复升级前的数据库备份，并重新部署旧版本。
