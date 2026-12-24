-- 天灵秘境改用新版战斗快照（run_state.secretRealm.version = 3）。
-- 升级前尚未结束的挑战保存的是旧快照，新程序无法继续推进：
-- 退还当次入场次数并结束该次挑战，玩家当日可重新进入；已消耗的灵气不退还。
DELETE FROM "wanjiedaoyou_secret_realm_runs" AS "entry"
USING "wanjiedaoyou_dungeon_runs" AS "run"
WHERE "run"."map_node_id" = 'SAT_TIANLING_01'
  AND "run"."status" <> 'FINISHED'
  AND "run"."ended_at" IS NULL
  AND "entry"."cultivator_id" = "run"."cultivator_id"
  AND "entry"."realm_id" = 'tianling'
  AND "entry"."entry_day" = "run"."run_state"->>'secretRealmEntryDay'
  AND "entry"."claimed_at" IS NULL;
--> statement-breakpoint
UPDATE "wanjiedaoyou_dungeon_runs"
SET "status" = 'FINISHED',
    "active_battle_id" = NULL,
    "battle_payload" = NULL,
    "pending_action" = NULL,
    "ended_at" = now(),
    "updated_at" = now()
WHERE "map_node_id" = 'SAT_TIANLING_01'
  AND "status" <> 'FINISHED'
  AND "ended_at" IS NULL;
