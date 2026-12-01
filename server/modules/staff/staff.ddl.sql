-- 人员名册域：两张表（PostgreSQL / drizzle）
-- 依据平台「建表规范」：4 个审计列 + 启用 RLS + 4 条 policy，与 CREATE 同次执行。
-- 本文件是一次性迁移记录；重复执行会因 policy 已存在而报错，属预期。
--
-- 设计依据：docs/adr/0008-0011（名册化人员与资源）
--   · 「人」与「角色」拆两张表：人的状态（在职/停用）与角色的增删是两个可独立变化的维度，
--     且一人多角色是既有事实（UserRole[]）；单个角色的授予/停用也需要各自的留痕。
--   · domain_code 承载域内标识（debug_a / artist_a …），使历史 debug_booking.technician_id
--     无需迁移即可继续被解析；新成员用 uuid。这是「增量式接入、不迁移历史」的落点。
--   · weekend_rotation 挂在角色行上：它是「这个人担任这个角色时」的属性，不是人的属性。

-- ============================================================
-- 人员表
-- ============================================================
CREATE TABLE IF NOT EXISTS staff (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  -- 平台数字 user_id（登录上下文注入，全局唯一不可篡改）。鉴权主键。
  user_id VARCHAR(64) NOT NULL,
  -- 仅展示用：登录时同步更新，**永不作为键**（姓名可变、可重名）
  name VARCHAR(100) NOT NULL,
  -- 飞书自建应用视角 open_id（通知投递用；与 user_id 属两个 ID 体系，不可互换）
  open_id VARCHAR(64),
  -- 在职状态（active / disabled）。停用不删除：历史解析能力必须保留。
  status VARCHAR(20) NOT NULL DEFAULT 'active',
  first_seen_at TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  last_seen_at TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  -- 管理员是否已在页面上处理过这个人（NULL = 待分配）。
  -- 为何单独需要它：登录自动登记会让每个人立刻拥有一条 operator 角色行，
  -- 于是「只看 staff_role」会得到「人人都有角色」，页面无法表达「谁还没被管理员确认过」。
  reviewed_at TIMESTAMPTZ(6),
  _created_at TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  _created_by VARCHAR(64) DEFAULT NULLIF(current_setting('app.user_id', TRUE), ''),
  _updated_at TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  _updated_by VARCHAR(64) DEFAULT NULLIF(current_setting('app.user_id', TRUE), '')
);

-- 唯一约束是登录自动登记（并发首登）幂等的基础：ON CONFLICT (user_id) DO NOTHING
CREATE UNIQUE INDEX IF NOT EXISTS uq_staff_user_id ON staff (user_id);
CREATE INDEX IF NOT EXISTS idx_staff_status ON staff (status);

ALTER TABLE staff ENABLE ROW LEVEL SECURITY;

CREATE POLICY service_role_bypass_policy ON staff
  TO service_role USING (true);

CREATE POLICY "修改全部数据" ON staff
  AS PERMISSIVE FOR ALL TO authenticated USING (true);

CREATE POLICY "查看全部数据" ON staff
  AS PERMISSIVE FOR SELECT TO authenticated, anon USING (true);

CREATE POLICY "修改本人数据" ON staff
  AS PERMISSIVE FOR ALL TO authenticated USING (
    (current_setting('app.user_id'::text) = ANY (ARRAY[]::text[]))
    AND (current_setting('app.user_id'::text) = _created_by::text)
  );

-- ============================================================
-- 角色表（一人多行；每个角色一行，可独立停用）
-- ============================================================
CREATE TABLE IF NOT EXISTS staff_role (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  staff_id UUID NOT NULL,
  -- 业务角色：operator / makeup_artist / debug_technician / branch_viewer / team_leader
  -- ⚠️ admin 不在此表：管理员白名单由部署配置维护，不可页面化
--    （见 docs/adr/0008-roster-is-data-admin-stays-hardcoded.md）
  role VARCHAR(30) NOT NULL,
  -- 角色本身的状态。全停用后该用户**不再回落为 operator**（隐式回落已删除）
  active BOOLEAN NOT NULL DEFAULT TRUE,
  -- 域内标识（debug_a / artist_a …）；仅需要稳定域标识的角色才填，新成员用 uuid
  domain_code VARCHAR(64),
  -- 是否参与周六大小周轮值（仅 debug_technician 有意义）
  weekend_rotation BOOLEAN NOT NULL DEFAULT FALSE,
  _created_at TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  _created_by VARCHAR(64) DEFAULT NULLIF(current_setting('app.user_id', TRUE), ''),
  _updated_at TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  _updated_by VARCHAR(64) DEFAULT NULLIF(current_setting('app.user_id', TRUE), '')
);

-- 一人同一角色只有一行（并发首登不会产生两行 operator）
CREATE UNIQUE INDEX IF NOT EXISTS uq_staff_role ON staff_role (staff_id, role);
-- 角色识别按 user_id → staff_role(staff_id) 批量取；停用过滤按 active
CREATE INDEX IF NOT EXISTS idx_staff_role_lookup ON staff_role (active);
-- 域内标识反查（历史 debug_booking.technician_id / room_maintenance.room_id 的展示名解析）
CREATE INDEX IF NOT EXISTS idx_staff_role_domain_code ON staff_role (domain_code);

ALTER TABLE staff_role
  ADD CONSTRAINT staff_role_staff_id_fkey
  FOREIGN KEY (staff_id) REFERENCES staff (id);

ALTER TABLE staff_role ENABLE ROW LEVEL SECURITY;

CREATE POLICY service_role_bypass_policy ON staff_role
  TO service_role USING (true);

CREATE POLICY "修改全部数据" ON staff_role
  AS PERMISSIVE FOR ALL TO authenticated USING (true);

CREATE POLICY "查看全部数据" ON staff_role
  AS PERMISSIVE FOR SELECT TO authenticated, anon USING (true);

CREATE POLICY "修改本人数据" ON staff_role
  AS PERMISSIVE FOR ALL TO authenticated USING (
    (current_setting('app.user_id'::text) = ANY (ARRAY[]::text[]))
    AND (current_setting('app.user_id'::text) = _created_by::text)
  );

-- ============================================================
-- 追加：调试预约的域内标识列加长（2026-09-17）
-- 原为 VARCHAR(30)，只够容纳 debug_a / debug_b 这类短标识。
-- 名册化后新成员的 domain_code 用 uuid（带连字符 36 字符），写入会超长。
-- ============================================================
ALTER TABLE debug_booking
  ALTER COLUMN technician_id TYPE VARCHAR(64);

-- ============================================================
-- 追加（2026-09-17）：域内标识的唯一性 + 历史调试师的一次性认领
--
-- ⚠️ 本节与上面的建表语句**分开执行**：建表部分重复执行会因 policy 已存在而报错（既定行为），
--    而本节是**幂等**的，随时可重跑。
-- ============================================================

-- 同一个人不能同时是两个调试师槽位。NULL 不参与约束（PG 唯一索引里 NULL 互不冲突），
-- 因此 operator / team_leader 这类没有域内标识的角色不受影响。
CREATE UNIQUE INDEX IF NOT EXISTS uq_staff_role_domain_code
  ON staff_role (role, domain_code)
  WHERE domain_code IS NOT NULL;

-- 调试师角色在管理端「基础数据·人员与角色」分配。
