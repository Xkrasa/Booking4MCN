---
id: architecture
type: architecture-design
status: active
title: 架构 — 拓扑、占用接缝与不变量
parent: goal
references: [language, adr-0001, adr-0006, adr-0007, adr-0008, adr-0009, adr-0010, adr-0012, adr-0013]
---

## 拓扑

- **client/**（React 19 + Vite + Tailwind）：四个页面——`streamer-booking`、`makeup-booking`、`debug-booking`（各含「发起预约 / 我的预约」双标签）与 `admin/schedule`（管理端）。角色与权限以后端 `roles` / `permissions` 为准，前端 fail-closed（ADR-0009）；设计令牌层在 `client/src/tailwind-theme.css`（ADR-0007）。
- **server/**（NestJS 模块化）：业务模块在 `server/modules/*`；跨模块的领域内核在 `server/common`（占用接缝、键锁、角色解析、资格与级联 helpers）；DTO 在 `server/dto`。
- **shared/**：前后端同源纯规则——时间几何、预约窗口、取消决策、状态与标签、评分口径。见 [shared](shared/SPEC.md)。
- **平台抽象层**（`server/platform`）：本地 JWT/Cookie 认证（`req.userContext`，userId 是唯一身份键）、PostgreSQL（Drizzle pg-core + `drizzle-kit` 迁移；`server/database/schema.ts`）、`@Automation` 调度装饰器、Webhook/日志通知适配器（`server/plugins/send-feishu-message`）。外部数仓是 MySQL，仅 `external-streamer` 经 `EXTERNAL_MYSQL_*` 直连。

## 占用接缝：三域各一条

ADR-0006：「占用」共享的是规则，不是接口。三条接缝 `server/common/{live,makeup,debug}-occupancy.ts` 各暴露 `occupants`（读）与 `claim`（写，锁内复查），**不声明共用类型**：

- 直播 = 房间 × 小时区间（可跨午夜）；妆造 = 化妆间 × 固定档位；调试 = 调试师 × 调试档期。
- 原子性策略属于资源：直播／妆造 = 进程内键锁（`server/common/booking-lock.ts`）+ 事务；调试 = 仅键锁，**锁内复查到占用**时在接缝内开事务（挤占的两写必须原子，ADR-0022 修订 ADR-0006）。调用方**不声明**原子性。
- 纯几何（区间归一、相交、跨午夜拆分）单源在 `shared/time-interval.ts`。
- 新增第四个预约域时需要**自己的接缝**，不扩展通用接口——这是有意的成本。

## 跨域单源（helpers）

- **取消决策**：`shared/cancellation-policy.ts` 的 `resolveCancelDecision`——判定顺序固定：不存在 → 状态不可取消 → 已过 → 权限；纯函数收到 `ended=true` 即拒绝，不感知身份或域。调试管理员由调用方传 `ended=false` 表达既有豁免，三域的取消级联各自实现（ADR-0012）。
- **调试档期匹配、优先与失效通报**：`debug-live-match` 单一深模块承担直播间匹配候选（`LEFT JOIN live_room` 带出 `roomName`）、线下凭证（系统内邻近直播，ADR-0024）与撞档裁决表（ADR-0022），`debug-booking-invalidation` 在直播预约失效（取消／置换／改时段／驳回）后通报受影响运营（ADR-0022）。通报幂等可重放、**不改写预约状态**。
- **联动妆造级联取消**：`server/common/linked-makeup-cascade.ts`——用户取消、置换、管理员强删、管理员改时段四条路径共用判定与文案。
- **置换与通知**：`replacement-alert`（白名单管理员预警）、`operator-notify`（运营通知），均落到 outbox，不直发飞书。

## 依赖边（server 模块间，按 import 实测）

- live-booking → audit、notification、live-attendance、makeup-attendance、streamer-score、room-maintenance、external-streamer\*、feishu-sheet\*
- makeup-booking → audit、notification、makeup-attendance、room-maintenance、external-streamer\*
- debug-booking → audit、notification、room-maintenance、external-streamer*
- live-attendance → audit、streamer-score、external-streamer\*
- makeup-attendance → audit
- admin-schedule → audit、notification、external-streamer\*、feishu-sheet\*
- staff → audit、notification
- room-maintenance →（无模块依赖）
- notification → feishu-sheet\*、plugins/send-feishu-message
- streamer-score → external-streamer\*

\* 未单独立 spec 的薄模块。依赖方向为「模块 → `server-common` → `shared`」；除 `server-common` 的全局异常过滤器运行时依赖 `ErrorDigestService` 这一登记例外外，内核不反向值导入模块。

## 薄模块与自动化（不单独立 spec）

| 模块 | 职责一句话 |
| :-- | :-- |
| view | 页面视图壳（hbs 路由） |
| user-profile | 当前用户资料与角色下发 |
| external-streamer | 未签约外部主播的登记与查询 |
| feishu-sheet | 飞书开放平台 API 封装（消息／sheet），通知链路的传输层 |
| error-digest | 运行时异常与通知死信采集，每日 9:00/13:00 飞书日报 |
| booking-open-notify / makeup-open-notify | 下周预约窗口开放提醒（平台 cron） |
| debug-feedback-remind / makeup-feedback-remind | 档期结束后 15 分钟反馈提醒 |
| streamer-score / live-attendance 的 automation | D+1 数仓同步与考勤自动判定 |

## 不变量

1. **占用 = 非终态**（ADR-0001）。
2. **角色绑定不可变 `staff.user_id`**，姓名只作展示（ADR-0009）。
3. **admin 读部署配置、业务角色读名册快照**，判定位置相同（`resolveUserRoles`），失效语义不同（ADR-0008）。
4. **人员与资源只停用不删除**；名册快照分「在岗集合」与「历史解析」两类读取，混用即错（ADR-0010）。
5. **管理员清理入口按域区分**：直播/妆造只走两个强删端点（取消路径对管理员同样拒绝、不新增第三入口，ADR-0012）；调试域无强删端点，档期板的管理员取消（豁免「已开始」守卫与归属校验，经调用方 `isEnded=false` 表达）是其清理入口——纯函数 `resolveCancelDecision` 的 `ended` 对所有调用方拒绝。
6. **豁免修计分不修记录**——不删行、不改 verdict（ADR-0013）。
7. **设计令牌取字面值**，业务代码禁止裸色阶类名（ADR-0007，`scripts/check-design-tokens.js` 与 `test/unit/design-tokens.spec.ts` 守卫）。
8. **新代码禁止扩散 `db.transaction`**；优先幂等可重放的补偿逻辑。
9. 服务文件 ≤ 800 行（超出限额的存量超大文件仅限增量维护、禁止继续膨胀）。

> 架构约束与设计决策以本文、`CONTEXT.md` 与 `docs/adr/` 为准。
