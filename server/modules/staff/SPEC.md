---
id: staff
type: module-design
status: active
title: staff — 人员名册、角色与排班资源
parent: architecture
dependsOn: [server-common, audit, notification]
references: [adr-0008, adr-0009, adr-0010, adr-0011, adr-0018]
---

## Responsibility

系统里「人」与「可预约房间」的唯一维护面。

- **人员名册**（`staff` + `staff_role`）：业务角色（运营／妆造师／调试师／组长／分部查看者／线上调试组长）数据驱动，管理员页面维护（ADR-0008）。**admin 例外**：由部署白名单决定，页面只读（同 ADR）。
- **登录自动登记**：人员进入系统的唯一入口——首登写入名册并授运营角色，`staff.user_id` 唯一索引保证并发首登幂等（ADR-0009）。管理员看不到也填不出平台 userId，没有手建人入口。
- **待分配**：`reviewed_at` 为空 = 管理员尚未处理过。
- **停用不删除（ADR-0010）**：人员的唯一下线方式。停用调试师角色顺带释放其名下未来调试预约（`releaseDebugBookingsOfTechnician`）；停用妆造师不会（妆造预约占的是「化妆间 × 档位」）。
- **排班资源**：直播间／化妆间的新增、改名、排序、启停用与零引用硬删（ADR-0010 修订：有预约或维保记录的房间只可停用，确认弹窗写明「不再出现在排班网格与下拉」；零引用房间允许硬删，直播间硬删连带清理绑定组行，见 `shared/resource.ts`）。
- **角色视角模拟的后端面**：模拟不产生真实数据，写操作由前端请求层拦截（ADR-0014）；本模块不下发模拟态。

## Boundary

- 拥有 `staff`、`staff_role`、资源表 DDL；名册快照的读取经 `server-common/staff-registry`（缓存与两类读取口径在那里）。
- 角色判定的收口在 `server-common/roles.ts` 的 `resolveUserRoles`——本模块只维护数据，不重复实现判定。
- 给**既有角色**授权／分配成员是纯名册数据操作，无需改代码；**新增角色类型或新权限边界**（如 debug_leader）需要代码配合（权限矩阵、创建守卫、前端路由收窄）与 ADR 记录（ADR-0018 的实施即例）。
