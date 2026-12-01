-- 直播间可预约范围：房间 × 数仓运营组 绑定子表（PostgreSQL / drizzle）
-- 依据平台「建表规范」：4 个审计列 + 启用 RLS + 4 条 policy，与 CREATE 同次执行。
-- 本文件是一次性迁移记录；重复执行会因 policy 已存在而报错，属预期。
--
-- 设计依据：docs/adr/0023-room-booking-scope-follows-warehouse-operator-groups.md
--   （房间可预约范围按数仓运营组绑定）
--   · 仿 staff / staff_role 范式：主体表（live_room）+ 绑定子表，房间对组一对多，
--     每行「房间 id + 组名」，(room_id, group_name) 唯一——同一房间不重复绑同名组。
--   · 外键指向 live_room：房间**不删除只停用**（既有约定，预约表外键同因），
--     绑定行跟随房间存在，无级联删除语义。
--   · 组名是数仓精确值（配置弹窗选项来自数仓映射去重），不做模糊/通配匹配。
--   · 未绑定 = 不限制；绑定 ≥1 组 = 白名单。不设「禁止预约」态。

CREATE TABLE IF NOT EXISTS room_group_binding (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  -- 直播间（live_room.id）。化妆间不做范围绑定（ADR-0023 裁定，数据模型不预留）
  room_id UUID NOT NULL,
  -- 数仓运营组名（精确值，判定时与登录人映射到的组名精确相等）
  group_name VARCHAR(100) NOT NULL,
  _created_at TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  _created_by VARCHAR(64) DEFAULT NULLIF(current_setting('app.user_id', TRUE), ''),
  _updated_at TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  _updated_by VARCHAR(64) DEFAULT NULLIF(current_setting('app.user_id', TRUE), '')
);

-- 同一房间不重复绑同名组：差量同步的幂等基础（重复提交不会撞出两行）
CREATE UNIQUE INDEX IF NOT EXISTS uq_room_group_binding
  ON room_group_binding (room_id, group_name);
-- 预约侧按组反查（登录人命中的组 → 哪些房间绑定了它）
CREATE INDEX IF NOT EXISTS idx_room_group_binding_group
  ON room_group_binding (group_name);

ALTER TABLE room_group_binding
  ADD CONSTRAINT room_group_binding_room_id_fkey
  FOREIGN KEY (room_id) REFERENCES live_room (id);

ALTER TABLE room_group_binding ENABLE ROW LEVEL SECURITY;

CREATE POLICY service_role_bypass_policy ON room_group_binding
  TO service_role USING (true);

CREATE POLICY "修改全部数据" ON room_group_binding
  AS PERMISSIVE FOR ALL TO authenticated USING (true);

CREATE POLICY "查看全部数据" ON room_group_binding
  AS PERMISSIVE FOR SELECT TO authenticated, anon USING (true);

CREATE POLICY "修改本人数据" ON room_group_binding
  AS PERMISSIVE FOR ALL TO authenticated USING (
    (current_setting('app.user_id'::text) = ANY (ARRAY[]::text[]))
    AND (current_setting('app.user_id'::text) = _created_by::text)
  );
