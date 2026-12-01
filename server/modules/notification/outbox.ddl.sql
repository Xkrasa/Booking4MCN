-- 通知 Outbox 表（PostgreSQL / drizzle）
CREATE TABLE IF NOT EXISTS notification_outbox (
  id VARCHAR(36) PRIMARY KEY,
  topic VARCHAR(100) NOT NULL,
  payload JSONB NOT NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'pending',
  attempts INT NOT NULL DEFAULT 0,
  max_attempts INT NOT NULL DEFAULT 5,
  next_attempt_at TIMESTAMPTZ,
  idempotency_key VARCHAR(200) UNIQUE,
  related_booking_id VARCHAR(36),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  sent_at TIMESTAMPTZ,
  error_message TEXT
);

CREATE INDEX IF NOT EXISTS idx_outbox_status_next ON notification_outbox (status, next_attempt_at);
CREATE INDEX IF NOT EXISTS idx_outbox_related_booking ON notification_outbox (related_booking_id);

-- ============================================================
-- 追加（2026-10-26）：多实例原子认领
--
-- status 增加 processing；locked_by 记录认领者、lease_until 是租约到期时间。
-- 认领用 FOR UPDATE SKIP LOCKED，结算用 (id, locked_by, status='processing') 做 CAS：
-- 租约过期后被别的实例接管的行，旧 worker 投递完成也写不回状态。
--
-- 语义仍是 at-least-once：投递成功后、结算前崩溃会重投（租约到期后接管）。
-- 幂等可重复执行；回滚 = 先停 worker，再 DROP COLUMN（历史 processing 行会退回 pending 语义）。
-- ============================================================
ALTER TABLE notification_outbox ADD COLUMN IF NOT EXISTS locked_by VARCHAR(40);
ALTER TABLE notification_outbox ADD COLUMN IF NOT EXISTS lease_until TIMESTAMPTZ;

-- 认领批次的扫描面：只按「到期 + 可处理」找行
CREATE INDEX IF NOT EXISTS idx_outbox_claimable
  ON notification_outbox (status, next_attempt_at, lease_until);
