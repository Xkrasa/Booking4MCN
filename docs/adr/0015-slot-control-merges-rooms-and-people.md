---
id: adr-0015
type: architecture-design
status: active
title: 时段管控按「资源关闭 / 人员不可用」两个世界合并；调休成为正式维保类型
parent: architecture
tags: [adr, room-maintenance]
---

# 时段管控按「资源关闭 / 人员不可用」两个世界合并；调休成为正式维保类型

业务方（#9）要求把功能重合的「时段管控」（格子开关）与「房间维保与档期暂停」（跨日表单）合并，并拍板走**方案 A**：一个「时段管控」面板，内部按对象性质分两个世界；「调休」不再靠 `reserved` + 文案表达，成为正式类型。

决定：

1. **`leave`（调休）进入维保类型枚举**（`shared/room-maintenance.ts` + DTO + 服务白名单）。语义：**人员不可用**（化妆师 / 调试师），区别于资源的五种类型（检修/保洁/隔音/保留/关闭）。
2. **一个面板、两级页签**（`SlotStatusPanel` 重构）：
   - **资源关闭**（直播间时段 / 化妆间档位）：格子开关 + 内嵌 `MaintenancePanel`（跨日维保记录的创建/结束/删除——原「房间维保」面板整体收编，表单收窄为 live/makeup）；
   - **人员不可用**（化妆师调休 / 调试师档期）：格子开关 + 内嵌 `SlotSuspensionPanel`（调试师整天/跨日暂停，默认类型改为 `leave`）。
3. **格子开关的写入类型按对象区分**：化妆师/调试师（人员）写 `leave`；化妆间（资源）写 `reserved`；直播间写 `closed`。回收（点开）逻辑本就按「覆盖匹配」与类型无关，历史 `reserved`+文案 的调休行仍可正常展示与回收。
4. **展示识别双口径**：`roomType === 'artist' || maintenanceType === 'leave'` 视为调休（锁图标）；历史行靠前者、新行靠后者。
5. 原 `CombinedMaintenancePanel`（「房间维保与档期暂停」折叠分组）删除——其承载的三项能力（跨日创建、记录删除、整天暂停）分别落在 `MaintenancePanel` 与 `SlotSuspensionPanel`，均已内嵌，无功能丢失。

## Considered Options

- **方案 B（只合入口不改语义）**：否决。业务方明确选 A；B 保留「调休靠文案表达」的根因。
- **给化妆师补跨日/整天调休表单**（对齐调试师的 SlotSuspensionPanel）：**未做**（见 Consequences）。化妆师调休仍只能按「日 × 档位」逐格设置；需要跨日时逐日操作。触发条件：出现真实的跨日化妆师调休诉求。
- **把 `leave` 也开放给资源表单**：否决。资源不会「调休」；表单类型列表刻意排除 `leave`，避免语义污染。

## Consequences

- 历史数据（`reserved` + 「XX调休」文案）不迁移：展示与回收均兼容；只有新写入的行带 `leave`。统计口径若按类型区分需同时认两种（过渡期）。
- 化妆师调休无整天/跨日表单（上述未做项）。
- 「数据与系统管理」页签的分组从 6 个减为 5 个（改进点 #10 的六宫格规划以新结构为准）。
- 守护：`test/unit/room-maintenance-overlap.spec.ts` 的类型枚举断言（六种含 `leave`）；e2e 全量走查覆盖面板渲染（38 例）。
