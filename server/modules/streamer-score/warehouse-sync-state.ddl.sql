-- 数仓同步状态：评分与周流水分别记账；default 行仅保留探查节流。
-- 旧 default.last_signature 可能来自“单侧成功”的历史实现，不迁移为任一侧游标。
-- 首次部署后两侧签名均为空，各自完成一次成功同步后才推进。

ALTER TABLE warehouse_sync_state
  ADD COLUMN IF NOT EXISTS last_status VARCHAR(20);
ALTER TABLE warehouse_sync_state
  ADD COLUMN IF NOT EXISTS last_message TEXT;

INSERT INTO warehouse_sync_state (id)
VALUES ('scores'), ('weekly_revenue')
ON CONFLICT (id) DO NOTHING;
