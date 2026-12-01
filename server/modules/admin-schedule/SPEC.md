---
id: admin-schedule
type: module-design
status: active
title: admin-schedule — 跨域管理端
parent: architecture
dependsOn: [server-common, shared, audit, notification]
references: [adr-0011, adr-0012, adr-0013, adr-0014]
---

## Responsibility

跨域管理能力的服务端聚合（数据端点）——**它是有意跨域的**：强删端点住在这里而不在各域模块里，正是 ADR-0012 纠偏的结论（按域模块盘点会结构性地看不到它们）。

- **排班总览数据**：直播 24h / 妆造 5 档双视图、数据看板、运营组看板。
- **强删端点（仅有的两个，勿加第三个）**：直播 `DELETE /api/admin/schedule/:bookingId`、妆造 `DELETE /api/admin/makeup-bookings/:bookingId`——两域管理员清理已过／异常预约的唯一入口，不计违约、记审计；调试不在这里新增强删端点（ADR-0012）。
- **审批**：pending_approval 的通过与驳回（驳回填原因）；联动路径无审批对象。
- **改时段**：`updateBooking` 服务内显式记 before/after 审计（端点不用 AuditInterceptor——它只能拿到请求体且会双行），前端二次确认（ADR-0014 #5）。占用拒绝只在**时段真正变化**（日期/时段/房间任一变化）时给出：未变化的保存（纯状态/考勤归属/文字调整）锁内复检照跑（串行化不变）但不因既有共存拒绝——既有的重叠不是本次编辑制造的，拒绝它救不了重叠只会劫持无关编辑（2026-11-20 线上实案：验收夹具与在册预约共存时改状态被误拦）。
- **冲突日志**：置换审计记录（仅 admin 免过滤，`isConflictLogViewer`）。
- **履约台账**：按主播查全部违约与迟到场次——不依赖封禁是否生效，保留行级豁免入口（ADR-0013 的查询面）。
- **取消记录**：近 30 天取消留痕查询。
- **同步面板**：数仓评分手动全量同步、房间同步等管理操作入口。

## Boundary

- 前端面板在 `client/src/pages/admin/schedule/components`（approval／conflict-log／ban／attendance／staff／slot-status／sync 等），本 spec 只约定服务端语义。
- 权限预演与角色模拟的语义在 ADR-0014：预演是三域创建校验链的 dry-run（在各自域内实现），模拟只改前端渲染层——两者都不落真实数据。
- 管理员补录走各域创建路径的角色分支，不经本模块新开端点。
- 服务端读写拆分：排班网格只读查询落在 `schedule-grid-query.ts`，数据面板只读查询落在 `admin-panel-query.ts`；`admin-schedule.service.ts` 持有写命令（审批/改时段/强删/强制创建）并作为统一门面对外委派。
