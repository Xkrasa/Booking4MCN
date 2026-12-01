---
id: makeup-booking
type: module-design
status: active
title: makeup-booking — 妆造预约域
parent: architecture
dependsOn: [server-common, shared, audit, notification, makeup-attendance, room-maintenance]
references: [adr-0001, adr-0012, adr-0014]
---

## Responsibility

妆造预约聚合：占用「化妆间 × 固定档位」——**不占用妆造师本人**（妆造师停用不影响已建预约，ADR-0010）。

- **5 个 90 分钟固定档位**（13:00-14:30 起，全系统常量 `MAKEUP_SLOTS`）。
- **档位窗口**：档位须落在当日任一场直播预约开播前 2 小时窗口内（区间相交且档位开始不晚于开播）；多场取并集；兜底放行最后一档仅适用于晚开播场次，开播早于第一档（13:00 前）的场次不放行兜底。判定单源在 `shared/makeup-booking`。
- **新人试妆**：trial 免「当天已有直播排班」前置、SphID 选填；「当天须先有直播排班」前置的 admin 豁免见 ADR-0014。
- **置换**：独立让步窗口（周五 17:00-21:00），机制与直播域同构但互不共享代码（ADR-0006）。
- **取消**：走 `resolveCancelDecision`；取消释放档位并联动妆造考勤清理。
- **管理员强删**：`DELETE /api/admin/makeup-bookings/:bookingId`——同时是异常数据清理的兜底入口（ADR-0012，不新增第三入口）。
- **管理员补录与预演**：同直播域模式（ADR-0014）。

## Boundary

- 拥有 `makeup_booking` 表与 DDL；对外语义走 `shared/makeup-booking`。
- 联动创建入口在 live-booking（原子事务内调用本域逻辑），本域不反向发起直播预约。
- 考勤与封禁读取经 makeup-attendance 模块。
- 前端页面 `client/src/pages/makeup-booking`（发起预约 / 我的预约双标签）。
