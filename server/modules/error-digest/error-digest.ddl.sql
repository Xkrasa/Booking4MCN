-- 运行时错误日志表（PostgreSQL / drizzle）
-- 唯一性由命名唯一索引 uq_runtime_error_fingerprint 承载（DB 实查结论 2026-09-08：
-- 无列级 UNIQUE 约束，schema.ts 中 fingerprint 的 .unique() 是 codegen 对该索引的映射）
CREATE TABLE IF NOT EXISTS runtime_error_log (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  fingerprint VARCHAR(200) NOT NULL,
  source VARCHAR(30) NOT NULL,
  message VARCHAR(500) NOT NULL,
  stack TEXT,
  path VARCHAR(200),
  method VARCHAR(10),
  occurrence_count INTEGER NOT NULL DEFAULT 1,
  reported_at TIMESTAMPTZ(6),
  first_seen_at TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  last_seen_at TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  _created_at TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  _created_by VARCHAR(64) DEFAULT NULLIF(current_setting('app.user_id', TRUE), ''),
  _updated_at TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  _updated_by VARCHAR(64) DEFAULT NULLIF(current_setting('app.user_id', TRUE), '')
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_runtime_error_fingerprint ON runtime_error_log (fingerprint);
CREATE INDEX IF NOT EXISTS idx_runtime_error_reported ON runtime_error_log (reported_at, last_seen_at DESC);

ALTER TABLE runtime_error_log ENABLE ROW LEVEL SECURITY;

CREATE POLICY service_role_bypass_policy ON runtime_error_log
  TO service_role USING (true);
CREATE POLICY "查看全部数据" ON runtime_error_log
  AS PERMISSIVE FOR SELECT TO authenticated, anon USING (true);
CREATE POLICY "修改全部数据" ON runtime_error_log
  AS PERMISSIVE FOR ALL TO authenticated USING (true);
CREATE POLICY "修改本人数据" ON runtime_error_log
  AS PERMISSIVE FOR ALL TO authenticated USING (
    (current_setting('app.user_id'::text) = ANY (ARRAY[]::text[]))
    AND (current_setting('app.user_id'::text) = _created_by::text)
  );
