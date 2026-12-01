---
id: adr-0009
type: architecture-design
status: active
title: 角色绑定不可变的平台 userId，不按登录姓名
parent: architecture
tags: [adr, staff, roles]
---

# 角色绑定不可变的平台 userId，不按登录姓名

角色判定此前一律按**登录姓名**匹配名单（`isMakeupArtistName(userName)`、`DEBUG_TECHNICIAN_NAMES.indexOf(name)`……）。姓名可变、可重名，于是这条路会**静默**出错：改一次名就丢权限（表现为一个无从解释的 403），重名就多一份权限（表现为「他怎么进来了」）。两者在症状出现前都没有任何信号。

决定：角色一律挂在 `staff.user_id` 上，它的值来自登录上下文（`req.userContext.userId`），是平台侧不可篡改的标识。姓名降级为**展示字段**，登录时同步，**永不作为键**。

这条裁定并不是新发明——`server/common/roles.ts` 里本来就有一段注释在讲同一个坑（「一律按 id 比对，不要拿登录姓名直接比」），只不过当时只在调试确认那一处做对了。本轮把它推广到全部角色判定。

## Considered Options

- **继续按姓名匹配，加一条「改名时同步改名单」的运维约定**：否决。这是把正确性寄托在人的记忆上，而失效模式是静默的。
- **姓名 + userId 双匹配（任一命中即通过）**：否决。它同时继承了两种方式的缺点：既有姓名的可伪造性/漂移，又要在每处维护两份数据。鉴权的默认方向必须是「唯一且不可变」。
- **用飞书 open_id 当键**：否决。open_id 属于通知投递的 ID 体系，与鉴权用的平台 userId **不可互换**（`admin-ids.ts` 已记录过这一点）；且 open_id 需要按邮箱向 contact API 兑换，不是每个登录请求都手边就有。

## Consequences

- `staff.user_id` 有唯一索引：这也是「并发首登只产生一行」的幂等基础。
- 人**不可能**在没有 userId 的情况下进名册，因此「新增人员」的入口是**登录自动登记**（用户先登录一次，管理员再从「已登录用户」列表里分配角色），而不是管理员手填一串 16 位数字——管理员在任何界面上都看不到那串数字。
- 姓名与 userId 的对应关系只在**一次性认领**（`staff.ddl.sql` 里按姓名补历史调试师）时使用，认领完成后再无按姓名的判定。该认领是迁移动作，不是长期机制。
- 前端不得再做任何本地角色推断：`client/src/utils/user-profile-fallback.ts` 已删除。角色一律以后端 `roles` / `permissions` 为准——请求未回来时为空集（fail-closed），宁可短暂少显示入口，不可按过期名单多显示入口。
