---
id: audit
type: module-design
status: active
title: audit — 审计留痕
parent: architecture
---

## Responsibility

敏感写操作的留痕（审计表 + `AuditService`）：强删、豁免、解封、角色变更、改时段前后对照等。

- **两条写入路径**：显式调用 `AuditService`（首选，能拿到服务内确认过的事实）与 `AuditInterceptor`（仅剩 DELETE 路径使用——它只能拿到请求体，`updateBooking` 已撤下改用显式前后对照，ADR-0014 #5）。
- 审计是**留痕不是拦截**：不参与业务判定，失败不阻塞主流程。

## Boundary

- 拥有 `audit` 表 DDL 与 `audit.types.ts`。
- 新增敏感操作时优先显式调用并写入业务确认后的状态，不新增 Interceptor 覆盖面。
