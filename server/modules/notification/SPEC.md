---
id: notification
type: module-design
status: active
title: notification — 通知 Outbox 与飞书分发
parent: architecture
dependsOn: [shared]
---

## Responsibility

预约链路通知的统一出口：**Outbox 化**——业务方只写 outbox 行（`OutboxService.enqueue`），投递与重试由本模块负责（直发例外清单见 Boundary）。

- **outbox 表 + worker + 飞书 dispatcher**：失败自动重试；死信被 error-digest 采集进每日错误日报。
- **消息类型**：预约状态变更（创建／取消／置换／审批）、置换管理员预警、开放提醒、反馈提醒等；内部 `userId` 与飞书 `open_id` 属两套 ID 体系，不可互换（ADR-0009）。
- **收件人 open_id 必须为本应用视角**：`feishu.openapi_text` 只认本应用视角 `open_id`，调试域通知经 `FeishuOpenIdResolver` 读取名册 `staff.open_id`（若错填别应用视角值会返回 `99992361 open_id cross app`）。
- **事务边界**：入队与业务写入不在同一事务时，通知语义按「可重发、幂等去重」设计；回滚后消息已发出的风险由消费方文案兜底。
- **不可恢复错误不重试**：命中 `99992361` / `open_id cross` 时抛 `PermanentDeliveryError`，worker 直达 `dead_letter`（不消耗重试次数），同时以 `<消息id>:admin_fallback` 幂等键给管理员入队一条人工转告消息。

## Boundary

- 拥有 `outbox` 表 DDL；传输层是 feishu-sheet 模块（飞书 OpenAPI 文本封装）与 `server/plugins/send-feishu-message` 通知适配器。
- 谁负责解析 open_id：本模块的 `FeishuOpenIdResolver` 是唯一入口（provider 由 `NotificationModule` 导出），业务侧不要把 open_id 直接写进入队载荷。
- 预约链路的通知一律经 outbox（置换预警、运营通知等 `server-common` helper 最终也落 outbox）；存量例外：cron 开放提醒（booking-open-notify）直发飞书文本、无重试语义，error-digest 的日报则经 outbox 发送——两条口径并存，新增预约链路通知走 outbox。
- 消息模板改动不影响业务判定；反之业务状态语义改动须同步消息文案。
