---
id: live-booking
type: module-design
status: active
title: live-booking — 直播预约域
parent: architecture
dependsOn: [server-common, shared, audit, notification, live-attendance, makeup-attendance, streamer-score, room-maintenance]
references: [adr-0001, adr-0005, adr-0012, adr-0014, adr-0016]
---

## Responsibility

直播间预约聚合（`live_booking`）：占用「房间 × 小时区间」，可跨午夜（结束小时小于开始小时）。

- **创建路径**：单约、多天批量（经单约逻辑继承）、直播+妆造联动原子创建。联动路径**不支持审批**——单场或单天累计 >6h 直接拒绝并引导单独预约（验收票 08 登记的有意例外）。
- **审批**：单场 >6h 或单天累计（confirmed + pending_approval，跨午夜计入开始日）>6h → `pending_approval`；待审批即占用（ADR-0001）。
- **置换**：周五让步窗口（16:00-20:00）内综合评分严格更高者抢占；败方转 `replaced`，通知当事人与白名单管理员（败方与分数取锁内确认的真实对阵，不用锁前快照）。
- **取消**：走 `resolveCancelDecision`（ADR-0012）；已过一律拒绝（含管理员）。级联：联动妆造取消（`linked-makeup-cascade`）、调试预约失效通报（`debug-booking-invalidation`，ADR-0022——**不再取消**调试预约，只通报运营并降级房间展示）。
- **管理员补录与预演**：常规创建路径上的 `isAdminActor` 角色分支豁免预约窗口与「时段已过」（占用、维保、封禁、载荷自洽照旧）；`preview: true` 为同链 dry-run（ADR-0014）。直播域预演跳过房间名单校验。
- **改时段**：管理员经排班总览编辑，前后对照审计、二次确认。

## Boundary

- 拥有 `live_booking` 表与 `live-booking.ddl.sql`；对外语义走 `shared/live-booking`。
- 不直接写妆造／调试预约行——级联一律经 `server-common` helpers。
- 考勤与封禁的读取经 live-attendance 模块，不在本域内重复实现封禁口径。
- 创建前置校验链（实际顺序）：房间名单（A5/A6 特殊房间仅指定运营可约，预演跳过）→ 预约窗口／时段已过（`isAdminActor` 豁免）→ 封禁（月阶梯 + 手动全站）→ 责任运营（`responsible-operator`，trial 豁免）；**锁内**再做维保复查与占用 claim（防「校验通过后、拿锁前维保被写入」）。规则提醒文案与判定同源（ADR-0016）。
