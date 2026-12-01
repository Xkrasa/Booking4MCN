-- 调试预约域：两张表（PostgreSQL / drizzle）
-- 依据平台「建表规范」：4 个审计列 + 启用 RLS + 4 条 policy，与 CREATE 同次执行。
-- 本文件是一次性迁移记录；重复执行会因 policy 已存在而报错，属预期。

-- ============================================================
-- 调试预约表
-- ============================================================
CREATE TABLE IF NOT EXISTS debug_booking (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  booking_date DATE NOT NULL,
  -- 调试师（debug_a / debug_b）
  technician_id VARCHAR(30) NOT NULL,
  technician_name VARCHAR(100) NOT NULL,
  -- 调试档期（1-9，15:00-24:00 每档 60 分钟）
  slot_index INTEGER NOT NULL,
  slot_name VARCHAR(50) NOT NULL,
  -- 主播
  streamer_nickname VARCHAR(100) NOT NULL,
  streamer_sph_id VARCHAR(50),
  is_newbie BOOLEAN NOT NULL DEFAULT FALSE,
  -- 调试人群（dance / beauty / newbie）
  streamer_category VARCHAR(20) NOT NULL,
  -- 调试类型多选（beauty / lighting / sound / other）
  debug_types JSONB NOT NULL DEFAULT '[]'::jsonb,
  debug_other_note TEXT,
  operator_name VARCHAR(50) NOT NULL,
  -- 预约状态（confirmed / cancelled）
  status VARCHAR(20) NOT NULL DEFAULT 'confirmed',
  -- 履约判定（NULL=待确认 / normal / late / undebugged），与 status 正交
  verdict VARCHAR(20),
  -- 未调试责任归属（无 / 主播未到场 / 调试师未到场 / 不可抗力 / 其他）
  attribution VARCHAR(20),
  attribution_note TEXT,
  late_minutes INTEGER,
  onsite_image TEXT,
  debugger_confirmed_at TIMESTAMPTZ(6),
  debugger_confirmed_by VARCHAR(100),
  -- 运营反馈
  feedback_image TEXT,
  feedback_grade VARCHAR(20),
  feedback_comment TEXT,
  feedback_at TIMESTAMPTZ(6),
  -- 调试资格命中的直播间预约（追溯用，不做外键）
  linked_live_booking_id UUID,
  cancel_reason TEXT,
  booked_by VARCHAR(64),
  _created_at TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  _created_by VARCHAR(64) DEFAULT NULLIF(current_setting('app.user_id', TRUE), ''),
  _updated_at TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  _updated_by VARCHAR(64) DEFAULT NULLIF(current_setting('app.user_id', TRUE), '')
);

COMMENT ON COLUMN debug_booking.debug_types IS '@type string[]';

CREATE INDEX IF NOT EXISTS idx_debug_booking_slot
  ON debug_booking (booking_date, technician_id, slot_index, status);
CREATE INDEX IF NOT EXISTS idx_debug_booking_sph ON debug_booking (streamer_sph_id);
CREATE INDEX IF NOT EXISTS idx_debug_booking_operator ON debug_booking (operator_name);

ALTER TABLE debug_booking ENABLE ROW LEVEL SECURITY;

CREATE POLICY service_role_bypass_policy ON debug_booking
  TO service_role USING (true);

CREATE POLICY "修改全部数据" ON debug_booking
  AS PERMISSIVE FOR ALL TO authenticated USING (true);

CREATE POLICY "查看全部数据" ON debug_booking
  AS PERMISSIVE FOR SELECT TO authenticated, anon USING (true);

CREATE POLICY "修改本人数据" ON debug_booking
  AS PERMISSIVE FOR ALL TO authenticated USING (
    (current_setting('app.user_id'::text) = ANY (ARRAY[]::text[]))
    AND (current_setting('app.user_id'::text) = _created_by::text)
  );

-- ============================================================
-- 运营封禁表（爽约阶梯：封禁对象为运营，非主播）
-- ============================================================
CREATE TABLE IF NOT EXISTS debug_operator_ban (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  operator_name VARCHAR(50) NOT NULL,
  -- 封禁档位（week_1 / week_2 / permanent）
  tier VARCHAR(20) NOT NULL,
  -- 命中的阶梯阈值（2 / 4 / 6）；与 operator_name 组成唯一键：每个阈值只触发一次
  threshold INTEGER NOT NULL,
  -- 触发时的累计爽约次数
  no_show_count INTEGER NOT NULL,
  trigger_booking_id UUID,
  status VARCHAR(20) NOT NULL DEFAULT 'active',
  banned_at TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  lifted_at TIMESTAMPTZ(6),
  lifted_by VARCHAR(100),
  lift_reason TEXT,
  -- 申诉（none / pending / approved / rejected）
  appeal_status VARCHAR(20) NOT NULL DEFAULT 'none',
  appeal_reason TEXT,
  appealed_at TIMESTAMPTZ(6),
  _created_at TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  _created_by VARCHAR(64) DEFAULT NULLIF(current_setting('app.user_id', TRUE), ''),
  _updated_at TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  _updated_by VARCHAR(64) DEFAULT NULLIF(current_setting('app.user_id', TRUE), '')
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_debug_operator_ban_threshold
  ON debug_operator_ban (operator_name, threshold);
CREATE INDEX IF NOT EXISTS idx_debug_operator_ban_lookup
  ON debug_operator_ban (operator_name, status);

ALTER TABLE debug_operator_ban ENABLE ROW LEVEL SECURITY;

CREATE POLICY service_role_bypass_policy ON debug_operator_ban
  TO service_role USING (true);

CREATE POLICY "修改全部数据" ON debug_operator_ban
  AS PERMISSIVE FOR ALL TO authenticated USING (true);

CREATE POLICY "查看全部数据" ON debug_operator_ban
  AS PERMISSIVE FOR SELECT TO authenticated, anon USING (true);

CREATE POLICY "修改本人数据" ON debug_operator_ban
  AS PERMISSIVE FOR ALL TO authenticated USING (
    (current_setting('app.user_id'::text) = ANY (ARRAY[]::text[]))
    AND (current_setting('app.user_id'::text) = ((_created_by).user_id)::text)
  );

-- ============================================================
-- 追加（2026-09-16）：调试前照片
-- 运营在创建调试预约时提交（必填），与调试师在确认时提交的 onsite_image、
-- 运营在反馈时提交的 feedback_image 构成三段基线。
--
-- ⚠️ ADD COLUMN 只能把列追加到表的**物理末尾**，而 codegen 按数据库物理列序输出。
--    因此 server/database/schema.ts 里手写的该列必须放在 debug_booking 表定义末尾
--    （_updated_by 之后），不能插在 onsite_image 旁边——放错位置会让
--    「执行 DDL → gen:db-schema」的收敛验证永远有差异。
-- ============================================================
ALTER TABLE debug_booking ADD COLUMN IF NOT EXISTS before_image TEXT;

-- ============================================================
-- 追加（2026-09-19）：占用唯一性兜底
--
-- 条件唯一索引：同一调试师同一天同一档期，最多一条活跃（confirmed）预约。
-- 并发防线全在应用层（进程内键锁 + 锁内复查），本索引是数据库层最终兜底。
-- 幂等可重复执行；回滚 = DROP INDEX IF EXISTS uq_debug_booking_technician_slot。
--
-- ⚠️ 谓词字面量必须与 shared/booking-status.ts 的 ACTIVE_DEBUG_BOOKING_STATUSES
--    一致（当前派生值为 ['confirmed']）；新增活跃状态必须同步改本文件。
--    由 test/unit/booking-unique-constraints.spec.ts 的谓词一致性用例守护。
-- ⚠️ 本索引**不会**被 gen:db-schema 反映：生成物里只有
--    uniqueIndex("uq_debug_booking_technician_slot").on(...)，**丢了 WHERE status = 'confirmed' 谓词**
--    （Drizzle 索引声明本身的表达限制，任何 codegen 产物都会如此）。
--    运行期无影响；但若将来引入 drizzle-kit 做迁移 diff，它会据此重建一个丢掉保护的**全量**索引。
--    **本 DDL 文件是该索引的唯一真相源——谓词只在这里，删改前先读本文件。**
--    数据库侧删索引后需重跑 gen:db-schema，收敛掉生成物里的残留条目。
-- ============================================================
CREATE UNIQUE INDEX IF NOT EXISTS uq_debug_booking_technician_slot
  ON debug_booking (technician_id, booking_date, slot_index)
  WHERE status = 'confirmed';

-- ============================================================
-- 追加（2026-11-09）：线上主播标识（ADR-0022 决策 7）
--
-- 语义：NULL = 未判定（数仓不可用或未查询）、true = 线上、false = 线下。
-- 可空是**有意**的：数仓不可用时创建不能失败，也不应把「没查过」记成「线下」。
-- 只用于展示（调试师任务、运营预约、管理端档期板/待确认面板）；
-- 撞档裁决走实时查询，不读本列，因此数仓翻新后本列陈旧不影响优先级判定。
--
-- ⚠️ 与 before_image 同样只能落在表**物理末尾**；server/database/schema.ts 的
--    手写列放在 before_image 之后（业务列末、系统审计列之前），与 codegen 输出一致。
-- 幂等可重复执行；回滚 = ALTER TABLE debug_booking DROP COLUMN IF EXISTS is_online_streamer;
-- ============================================================
ALTER TABLE debug_booking ADD COLUMN IF NOT EXISTS is_online_streamer BOOLEAN;

-- ============================================================
-- 追加（2026-11-16）：休息日逐档加开
--
-- 背景：调试师改为「周一至周五全员在岗、周六周日休息」，周末需要值班时由管理员
-- 在「时段管控 → 调试」逐档加开。加开记录**独立成表**而不是复用 room_maintenance：
-- room_maintenance 的语义是「不可用」，用它表达「可用」会让暂停判定、周视图维保
-- 叠加与「档已暂停」文案全部反向。
--
-- 唯一键保证同一天同一调试师同一档位只有一条加开；重复加开幂等。
-- 幂等可重复执行（表/索引 IF NOT EXISTS）；policy 重复执行会报错，属预期。
-- 回滚 = DROP TABLE IF EXISTS debug_slot_opening;
-- ============================================================
CREATE TABLE IF NOT EXISTS debug_slot_opening (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  booking_date date NOT NULL,
  -- 调试师域内标识（staff_role.domain_code）
  technician_id varchar(64) NOT NULL,
  slot_index integer NOT NULL,
  _created_at timestamptz(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  _created_by VARCHAR(64) DEFAULT NULLIF(current_setting('app.user_id', TRUE), ''),
  _updated_at timestamptz(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  _updated_by VARCHAR(64) DEFAULT NULLIF(current_setting('app.user_id', TRUE), '')
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_debug_slot_opening
  ON debug_slot_opening (booking_date, technician_id, slot_index);
CREATE INDEX IF NOT EXISTS idx_debug_slot_opening_date
  ON debug_slot_opening (booking_date);

ALTER TABLE debug_slot_opening ENABLE ROW LEVEL SECURITY;

CREATE POLICY service_role_bypass_policy ON debug_slot_opening
  TO service_role USING (true);

CREATE POLICY "修改全部数据" ON debug_slot_opening
  AS PERMISSIVE FOR ALL TO authenticated USING (true);

CREATE POLICY "查看全部数据" ON debug_slot_opening
  AS PERMISSIVE FOR SELECT TO authenticated, anon USING (true);

CREATE POLICY "修改本人数据" ON debug_slot_opening
  AS PERMISSIVE FOR ALL TO authenticated USING (
    (current_setting('app.user_id'::text) = ANY (ARRAY[]::text[]))
    AND (current_setting('app.user_id'::text) = _created_by::text)
  );
