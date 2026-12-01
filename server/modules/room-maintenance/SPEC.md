---
id: room-maintenance
type: module-design
status: active
title: room-maintenance — 时段管控（资源关闭 / 人员不可用）
parent: architecture
dependsOn: [server-common, shared]
references: [adr-0010, adr-0015]
---

## Responsibility

「哪些时段不可约」的统一存储与判定（ADR-0015 方案 A）：一张 `room_maintenance` 表承载两个世界。

- **资源关闭**：直播间时段（`closed`）与化妆间档位（`reserved`）；跨日维保记录（检修／保洁／隔音／保留／关闭五种类型）经 `MaintenancePanel`。
- **人员不可用**：化妆师调休与调试师档期暂停统一写 `leave` 类型；调试师整天／跨日暂停经 `SlotSuspensionPanel`。历史 `reserved` + 文案的调休行兼容展示与回收（双口径：`roomType === 'artist' || type === 'leave'`）。
- **回收（点开）**按「覆盖匹配」与类型无关。
- 预约创建链路按域直接调用 `RoomMaintenanceService` 断言可约性：直播 `assertLiveHoursOpen`、妆造 `assertMakeupSlotOpen` / `assertMakeupArtistOpen`、调试 `assertDebugSlotOpen`（联动路径在 live-booking 内复用妆造断言）。`server-common/room-bookable` 是另一条守卫——房间存在／停用检查（直播/妆造共用，验收票 09），不读本表。

## Boundary

- 拥有 `room_maintenance` 与 `room-resources` DDL。
- 面板壳（`SlotStatusPanel` 两级页签）在前端 admin 组件里；本模块只约定存储语义与类型白名单。
- `leave` 不开放给资源表单——资源不会「调休」，类型列表刻意排除（ADR-0015）。
- 化妆师跨日调休表单未做（按日 × 档位逐格），触发条件见 ADR-0015 Consequences。
