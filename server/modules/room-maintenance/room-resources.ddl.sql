-- 资源启用态：直播间 / 化妆间（2026-09-17）
--
-- 背景：「人员与资源」这一轮要让管理员在页面上维护资源（新增、停用、排序），
-- 而 `live_room` / `makeup_room` 此前只有 name / sort_order，**没有启用位**。
--
-- 为什么只加列、不做删除：硬删除已经被外键挡住——
--   `live_booking.room_id   → live_room.id`
--   `makeup_booking.room_id → makeup_room.id`
-- 数据库层面本来就不允许删掉一个有历史预约的房间，所以「停用」是唯一正确的语义，
-- 与人员的「停用不删除」一致（见 docs/adr/0010-people-and-resources-are-disabled-not-deleted.md）。
--
-- ⚠️ 已停用的房间不会再出现在排班网格与下拉里，因此**它会从历史视图上消失**。
--    直播/妆造域的「行 = 在岗 ∪ 有预约」是后续工作
--    （见 docs/adr/0011-board-rows-are-on-duty-union-booked.md），
--    在那之前停用房间前请确认其历史排班不再需要回看。
--
-- 本文件是幂等的一次性迁移记录（IF NOT EXISTS），可重复执行。

ALTER TABLE live_room
  ADD COLUMN IF NOT EXISTS active BOOLEAN NOT NULL DEFAULT TRUE;

ALTER TABLE makeup_room
  ADD COLUMN IF NOT EXISTS active BOOLEAN NOT NULL DEFAULT TRUE;

-- 列表查询一律带 active 过滤，且按 sort_order 排序
CREATE INDEX IF NOT EXISTS idx_live_room_active_sort
  ON live_room (active, sort_order);

CREATE INDEX IF NOT EXISTS idx_makeup_room_active_sort
  ON makeup_room (active, sort_order);

-- 软删除（2026-11-26）：保留历史预约/维保外键及房间名解析，同时从「基础数据管理」与下拉中彻底移除
ALTER TABLE live_room
  ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ;

ALTER TABLE makeup_room
  ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_live_room_not_deleted
  ON live_room (sort_order)
  WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_makeup_room_not_deleted
  ON makeup_room (sort_order)
  WHERE deleted_at IS NULL;
