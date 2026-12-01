-- 妆造考勤表扩展：人工原因（#15）+ 单场豁免留痕（#5）
--
-- 需求来源与决策全文：docs/adr/0013-waiver-fixes-scoring-not-records.md
-- 词汇定义：CONTEXT.md 的「单场豁免」「考勤人工原因」词条
--   1) #15 违约/迟到的人工原因：reason（管理员在考勤录入/标注时填写，选填）
--   2) #5 单场违约豁免：waived_* 四列（waived_at 非空 = 该场已豁免、不计入封禁累计）
--
-- ⚠️ server/database/schema.ts 是 codegen 产物（规范禁止手改），新列不会出现在生成物里，
--    代码一律经 raw SQL 访问这些列（makeup-attendance.service.ts / admin-schedule.service.ts）。
-- ⚠️ 豁免只加标记、不删记录、不改 verdict —— 违约记录永久保留是 #5 的核心约束。
-- ⚠️ 豁免列与原因列被 test/unit/attendance-waiver.spec.ts 从行为侧守护；
--    计分排除（getMakeupBreachScore 的 waived_at IS NULL）是该文件的证伪点。
--
-- 幂等性：ADD COLUMN IF NOT EXISTS 可重复执行。
-- 执行通道：通过 psql 或数据库迁移工具执行本文件。

ALTER TABLE makeup_attendance ADD COLUMN IF NOT EXISTS reason text;
ALTER TABLE makeup_attendance ADD COLUMN IF NOT EXISTS waived_at timestamptz;
ALTER TABLE makeup_attendance ADD COLUMN IF NOT EXISTS waived_by varchar(100);
ALTER TABLE makeup_attendance ADD COLUMN IF NOT EXISTS waive_reason text;
ALTER TABLE makeup_attendance ADD COLUMN IF NOT EXISTS waive_image_url text;
