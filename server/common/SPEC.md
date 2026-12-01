---
id: server-common
type: module-design
status: active
title: server/common — 服务端领域内核
parent: architecture
dependsOn: [shared]
---

## Responsibility

服务端跨模块的领域内核：三域预约服务共用的占用接缝、原子性、身份与资格机制。它不是「公共工具箱」——每一段代码都承载一条领域规则。

- **占用三接缝**：`live-occupancy` / `makeup-occupancy` / `debug-occupancy`，各暴露 `occupants` / `claim`（ADR-0006，接缝整体设计见 architecture）。
- **booking-lock**：进程内键锁，直播／妆造 claim 的原子性来源。
- **角色与身份**：`roles.ts` 的 `resolveUserRoles`——admin 段读部署配置、业务角色段读名册快照，两段注释分开（ADR-0008/0009）；`guards/`（AdminGuard 等同步判定）；`admin-ids.ts`（白名单，平台 userId 与飞书 open_id 体系不可互换）。
- **staff-registry**：名册快照（写时刷新 + 60 秒兜底重载）；区分「在岗集合」与「历史解析」两类读取（ADR-0010）。
- **debug-live-match / debug-booking-invalidation**：调试与直播预约的单次查库匹配（候选 + 距离 + `roomName`）、档期归谁（线下凭证 + 撞档裁决）以及直播失效后的通报（ADR-0022 / ADR-0024）。创建、预演与失效通报共用同一份匹配与距离实现，不各写一套。
- **linked-makeup-cascade**：联动妆造随直播预约四路径级联取消，判定与文案单源。
- **booking-status-notify**：预约状态变更飞书通知（`feishu.appointment_status`）唯一构建与入队入口（`enqueueAppointmentStatusNotification`），统一载荷构建与确定性幂等键派生。
- **makeup-ban-guard / live-slot-validation / live-invalidation-cascade**：妆造封禁自愈守卫（直播联动与妆造共用）、直播时段合法性纯校验（5 处创建/编辑入口共用）、直播失效联动调试通报安全封装。
- **live-identity / streamer-match / responsible-operator / room-bookable / replacement-alert / operator-notify**：直播身份、主播匹配、责任运营口径、房间可约判定、置换与管理员通知。
- `booking-conflict-stat`：冲突观测打点。

## Boundary

- 允许：import `shared/*` 与 `server/database/schema`；被任意 server 模块 import。
- 禁止：值导入任何 `server/modules/*`——仅一例外：`filters/exception.filter.ts`（全局异常过滤器）运行时依赖 `ErrorDigestService` 做错误采集，经 APP_FILTER 在应用装配层挂载；除此之外对模块仅 type-only 反向引用（依赖经入参注入），依赖边保持「模块 → 内核」单向。
- 原子性：正常路径不在本层新增事务（补偿逻辑须幂等可重放，见 `architecture.md`「不变量」）；唯一例外是 `debug-occupancy` 接缝：**锁内复查到占用**时开事务（挤占的两写——取消占用 + 插入新单——必须原子；空档位仍只锁不事务）（ADR-0022 修订 ADR-0006）。
- 调用方不声明原子性——原子性策略属于每条接缝（ADR-0006）。
