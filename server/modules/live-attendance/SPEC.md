---
id: live-attendance
type: module-design
status: active
title: live-attendance — 直播考勤与月阶梯封禁
parent: architecture
dependsOn: [server-common, shared, audit, streamer-score]
references: [adr-0013, adr-0017]
---

## Responsibility

直播履约考勤（`attendance_log`）与自然月阶梯封禁（派生计算）。

- **自动判定**：D+1 automation 按实播流水（数仓）判定正常／迟到／违约；`check()` 在同一事务写 `attendance_log` 与 `streamer_score` 计数（两条正确维护路径之一，另一条是管理端改判，ADR-0017）。
- **月阶梯封禁是派生计算**：月折算分（违约 = 1 分，迟到 2 次 = 1 分）≥2/4/5 → 封 7/14/30 天，按自然月、自首次达阈值日起算，跨月不解封；每次读取重算（`computeActiveMonthlyBans`），阶梯本身不落封禁行——解封 = 整人解封记录（`ban_lift_record`，同一次触发不重复生效）。
- **另有管理员手动全站封禁**（落库行、管理端维护）：直播域封禁校验先查手动全站行、再算月阶梯；妆造域系统自动封禁行**不拦**直播预约（跨域只认手动行）。
- **单场豁免（ADR-0013）**：考勤行上 `waived_*` 四列标记；计分聚合跳过已豁免行，明细照常列出并标原因；豁免不可撤销、原因必填、可附聊天记录图。
- **人工原因（ADR-0013 #5）**：考勤行 `reason`（这场为何迟到／违约，选填）与系统派生判定说明并存展示，互不顶替。

## Boundary

- 拥有 `attendance_log`、`ban_lift_record` 相关 DDL；封禁口径单源在本模块，管理端只读展示与操作。
- 主播 ± 计数面板已删除（ADR-0017）：`late_count`/`on_time_count` 只经 `check()` 与管理端改判两条路径变化，不得再开第三条手调通道。
- trial 场次不参与任何封禁计算。
- 与妆造考勤解耦互不连坐；与调试域爽约封禁（对象是运营）无共享代码。
