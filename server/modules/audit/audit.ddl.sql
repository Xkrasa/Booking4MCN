-- 审计日志表（PostgreSQL / drizzle）
CREATE TABLE IF NOT EXISTS booking_audit_log (
  id VARCHAR(36) PRIMARY KEY,
  booking_id VARCHAR(36) NOT NULL,
  actor_id VARCHAR(50) NOT NULL,
  actor_name VARCHAR(100),
  action VARCHAR(50) NOT NULL,
  before_state JSONB,
  after_state JSONB,
  reason TEXT,
  trace_id VARCHAR(100),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_audit_booking_id ON booking_audit_log (booking_id);
CREATE INDEX IF NOT EXISTS idx_audit_trace_id ON booking_audit_log (trace_id);
