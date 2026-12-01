---
id: shared
type: module-design
status: active
title: shared — 前后端同源纯规则层
parent: architecture
---

## Responsibility

前后端同源的**纯规则层**：无 IO、无框架依赖，只做判定与换算。它存在的理由是「同一份几何与判据被 server、client、测试三方直接 import」——三域共享的是规则，不是接口（ADR-0006）。

拥有的单源：

- `time-interval`：时间几何（区间归一、相交、区间距离、跨午夜拆分）——占用接缝、档期优先判定与排班看板共用。
- `booking-window`：预约窗口口径 `isDateBookable`（本周随时可约；本周五 16:00 前下周不可约，周五 16:00 起至周日下周可约；再往后不可约——三域统一）；置换让步窗口（直播周五 16:00-20:00、妆造 17:00-21:00）。
- `cancellation-policy`：`resolveCancelDecision` 三域共用取消决策纯函数，判定顺序固定（ADR-0012）。
- 状态机与标签：`booking-status`、`booking-type-labels`、`cancel-reason-labels` 等状态／类型／文案单源。
- 评分口径：`streamer-score`（综合评分换算；`MISSING_WAREHOUSE_SCORE = -1` 的口径在此，调用方不得用 `?? 0` 抹平无数据）。
- 调试档期归属：`debug-booking` 的档期优先规则（线下凭证 = 数仓类型 + 档位距直播时段 ≤ 120 分钟）与撞档裁决表均在本层单源（ADR-0022）；服务层只做用例编排，不重算裁决。
- 各域载荷与规则类型：`live-booking`、`makeup-booking`、`debug-booking`、`room-maintenance`、`ban-waiver`、`resource`、`staff` 等。

## Boundary

- 允许：被 client 与 server 任意层 import；只含纯函数与常量。
- 禁止：任何 IO（db、HTTP、飞书）、平台 import、服务端专用概念（事务、锁、守卫）。
- 规则文案与判定实现**同源**：改规则（如封禁阶梯、窗口口径）时，本层常量、`CONTEXT.md` 词条、前端 `booking-rules-reminder` 文案三处同步（ADR-0016）。
