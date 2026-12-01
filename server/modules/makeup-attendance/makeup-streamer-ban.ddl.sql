-- 妆造封禁域：系统自动封禁行的唯一性兜底（对照组：调试域 uq_debug_operator_ban_threshold）
--
-- 背景：evaluateMakeupBan 的「已封禁则跳过」是 check-then-insert（无事务），同主播两场
-- 考勤被并发录入时两个调用都读到无封禁 → 双插。后续 unbanMakeup 按 id 只删一行，残行
-- 让主播「解除了但仍约不了」。触发点多：考勤录入、取消爽约、各读取处的自愈纠偏都会调它。
--
-- 本索引只约束系统自动行（banned_by = '系统自动'）：管理员手动封禁不受影响，
-- 且可与系统自动封禁并存（手动封禁语义由管理员全权掌握）。
--
-- ⚠️ 谓词字面量必须与 makeup-attendance.service.ts 的 evaluateMakeupBan INSERT 里的
--    '系统自动' 一致；由 test/unit/makeup-ban-unique-constraint.spec.ts 守护。
-- ⚠️ 与 uq_makeup_booking_room_slot 同理：本索引不会被 gen:db-schema 反映
--    （表达式索引 + WHERE 谓词超出 Drizzle 声明表达力，任何 codegen 产物都会如此），
--    本文件是该索引的唯一真相源——删改前先读本文件。
--
-- 幂等性：DELETE 清重可重复执行（第二次删 0 行）；CREATE ... IF NOT EXISTS 可重复执行。
-- 执行顺序：必须先清重再建索引——已存在的重复行会让 CREATE UNIQUE INDEX 直接失败。

-- 1) 清理历史重复（保留物理最早的一行）：并发双插产生的重复行 (nickname, sph_id) 完全一致
DELETE FROM makeup_streamer_ban a
  USING makeup_streamer_ban b
  WHERE a.banned_by = '系统自动'
    AND b.banned_by = '系统自动'
    AND a.ctid > b.ctid
    AND a.nickname IS NOT DISTINCT FROM b.nickname
    AND a.sph_id IS NOT DISTINCT FROM b.sph_id;

-- 2) 条件唯一索引：同一主播（sph_id 缺失时按 nickname）至多一行系统自动封禁。
--    COALESCE 把 NULL sph_id 归一为 ''，使并发写入的相同 (NULL, '小明') 键判重。
--    代码侧的 INSERT ... ON CONFLICT DO NOTHING 依赖本索引吸收并发双插。
CREATE UNIQUE INDEX IF NOT EXISTS uq_makeup_streamer_ban_system_streamer
  ON makeup_streamer_ban (COALESCE(sph_id, ''), nickname)
  WHERE banned_by = '系统自动';
