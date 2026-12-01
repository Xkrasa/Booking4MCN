-- 妆造预约域：占用唯一性兜底
--
-- 条件唯一索引：同一化妆间同一天同一档位，最多一条活跃（confirmed）预约。
-- 并发防线「进程内键锁 → 锁内 FOR UPDATE 复查 → 写入」全在应用层，横向扩容或
-- 新增绕过接缝的写入路径时失效；本索引是数据库层的最终兜底。
--
-- ⚠️ 谓词字面量必须与 shared/booking-status.ts 的 ACTIVE_MAKEUP_BOOKING_STATUSES
--    一致（当前派生值为 ['confirmed']）；新增活跃状态必须同步改本文件。
--    由 test/unit/booking-unique-constraints.spec.ts 的谓词一致性用例守护。
-- ⚠️ 本索引**不会**被 gen:db-schema 反映：生成物里只有
--    uniqueIndex("uq_makeup_booking_room_slot").on(...)，**丢了 WHERE status = 'confirmed' 谓词**
--    （Drizzle 索引声明本身的表达限制，任何 codegen 产物都会如此）。
--    运行期无影响；但若将来引入 drizzle-kit 做迁移 diff，它会据此重建一个丢掉保护的**全量**索引，
--    那会让「已取消的档位约不回来」。
--    **本 DDL 文件是该索引的唯一真相源——谓词只在这里，删改前先读本文件。**
--    数据库侧删索引后需重跑 gen:db-schema，收敛掉生成物里的残留条目。

CREATE UNIQUE INDEX IF NOT EXISTS uq_makeup_booking_room_slot
  ON makeup_booking (room_id, booking_date, slot_index)
  WHERE status = 'confirmed';
