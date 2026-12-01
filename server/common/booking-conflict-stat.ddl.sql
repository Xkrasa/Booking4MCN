-- 预约冲突打点观测表
-- 为「选中即占位（soft lock）」暂缓项提供决策数据：记录三条占用接缝
-- （直播 / 妆造 / 调试）的 busyMessage 拒绝点，观测期 8 周（覆盖两个直播旺季）。
--
-- 口径：只打接缝拒绝点（接缝是占用判定的单一真相）。妆造先到先得/评分拒绝、
-- 直播置换分支不经此路径，不计入统计。
--
-- ⚠️ 与原设计稿的关系（两处）：
-- 1. 主键与时间列：用 `id UUID` + 审计列，而非 `id BIGSERIAL` / `created_at`。
-- 2. spec US7 红线「表里不落被拒者身份」**已成立**（2026-09-19 修复）：
--    本列默认值取 `current_setting('app.user_id')`，而打点发生在**被拒请求的会话内**，
--    靠默认值就会落成被拒者本人。现在由打点函数 `server/common/booking-conflict-stat.ts`
--    显式写入 `null` 压过默认值——该列可空，不需要 DDL 变更。
--    ⚠️ 曾记于此的「该列去不掉」是**错误理由，勿再采信**：引用该列的 RLS policy
--    「修改本人数据」的 `USING` 含 `current_setting('app.user_id') = ANY (ARRAY[]::text[])`
--    —— **空数组恒为假**，该 policy 对本表任何角色都不授权；而 `authenticated` 已由同表
--    「修改全部数据」的 `USING (true)` 全量放行。**没有任何访问路径依赖该列**。
--    语义错位仍成立（别的表里 `_created_by` 表示「谁创建的」，本表置空以免被误读为创建者）。
--
-- 月度巡检（手动执行，暂不 cron 化）：
--   SELECT booking_date, resource_key, slot_key, count(*)
--   FROM booking_conflict_stat
--   WHERE _created_at >= date_trunc('month', now())
--   GROUP BY 1, 2, 3 HAVING count(*) >= 4;
--
-- 触发条件：同一天同一档位被拒月均 >= 4 次 → 立项 soft lock。
-- 终止条件：观测期满 8 周且月均 < 1 次 → 永久搁置。
-- 收割：结论（做 / 永久搁置）应记录到对应 ADR 或维护文档中。
--
-- 清理路径（决策为「不做」时）：DROP TABLE booking_conflict_stat
-- + 删除三条接缝里的 recordBookingConflict 调用 + 本文件 + 打点函数文件。
--
-- 观测期到期（8 周）的必做动作：
-- 1. 结论（做 soft lock / 永久搁置）写入对应 ADR 或维护文档。
-- （曾列于此的「处置 `_created_by` 残留身份」已作废：该列自 2026-09-19 起写入即显式为
--   NULL，无需事后清理，见文件头第 2 条。）

CREATE TABLE IF NOT EXISTS booking_conflict_stat (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  -- 域（live / makeup / debug）
  domain VARCHAR(20) NOT NULL,
  -- 资源标识：直播间 / 化妆间为 room_id，调试师为 technician_id
  resource_key VARCHAR(64) NOT NULL,
  booking_date DATE NOT NULL,
  -- 档位标识：直播为 'H-H'（起止小时，**不补零**，如 '9-11'；spec 写的是 'HH-HH'，
  -- 属字面偏离——域内格式恒定一致，巡检按字符串 GROUP BY 不受影响）；妆造/调试为档位序号字符串
  slot_key VARCHAR(32) NOT NULL,
  _created_at TIMESTAMP(3) WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
  -- ⚠️ 默认值会落**被拒者身份**（打点在被拒请求的会话内执行）——**不要依赖该默认值**：
  -- 打点函数显式写入 NULL 压过它（见文件头第 2 条）。保留默认值只为与平台约定一致。
  _created_by VARCHAR(64) DEFAULT NULLIF(current_setting('app.user_id', TRUE), ''),
  _updated_at TIMESTAMP(3) WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
  _updated_by VARCHAR(64) DEFAULT NULLIF(current_setting('app.user_id', TRUE), '')
);

CREATE INDEX IF NOT EXISTS idx_conflict_stat_lookup
  ON booking_conflict_stat (booking_date, resource_key, slot_key);

ALTER TABLE booking_conflict_stat ENABLE ROW LEVEL SECURITY;

CREATE POLICY service_role_bypass_policy ON booking_conflict_stat
  TO service_role USING (true);

CREATE POLICY "修改全部数据" ON booking_conflict_stat
  AS PERMISSIVE FOR ALL TO authenticated USING (true);

CREATE POLICY "查看全部数据" ON booking_conflict_stat
  AS PERMISSIVE FOR SELECT TO authenticated, anon USING (true);

CREATE POLICY "修改本人数据" ON booking_conflict_stat
  AS PERMISSIVE FOR ALL TO authenticated USING (
    (current_setting('app.user_id'::text) = ANY (ARRAY[]::text[]))
    AND (current_setting('app.user_id'::text) = _created_by::text)
  );
