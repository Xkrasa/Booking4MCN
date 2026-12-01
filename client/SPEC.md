---
id: client
type: module-design
status: active
title: client — React 前端（四页面 + 设计令牌层）
parent: architecture
references: [adr-0007, adr-0009, adr-0014, adr-0016, adr-0022]
---

## Responsibility

React 19 + Vite + Tailwind 单页应用：`streamer-booking`、`makeup-booking`、`debug-booking`（各「发起预约 / 我的预约」双标签，调试域多一个「我的任务」）与 `admin/schedule`（管理端全部面板）。

- **角色判定收口**：`useMyRoles` 是全部角色判定的唯一入口；角色以后端 `roles` / `permissions` 为准，未返回时为空集（fail-closed）——本地角色推断已删除（ADR-0009）。角色视角模拟在这里覆写 roles/permissions（仅渲染层，ADR-0014）。
- **请求层**：axiosForBackend；模拟态的写操作在请求拦截器统一阻止，阻断错误必须携带 `config`（平台响应拦截器依赖 `err.config.meta`，2026-09-29 e2e 抓获）。
- **预约规则提醒**：`useBookingRulesReminder(domain)` 提交前弹窗，按域 × 浏览器 localStorage 关闭；文案与各域判定实现同源（ADR-0016）。
- **设计令牌层**：`tailwind-theme.css` 的 `tone-*` 家族取字面值（= Tailwind 原生调色板），业务代码禁止裸色阶类名；守卫 `scripts/check-design-tokens.js` + `test/unit/design-tokens.spec.ts`（ADR-0007）。
- **业务组件**：`business-ui/`（DataTable、FieldChip 等）、`states/`（三态外壳）、日历网格（连续块合并、跨午夜拆分）。
- **线上主播标识**：独立 tone 家族的 `FieldChip`，展示在调试师「我的任务」、运营「我的预约」、管理端档期板（booked 格第二行「· 线上」，`text-tone-type-online-700`）与待确认面板（ADR-0022）。调试发起页的匹配预检只回答「候选几条、挂什么标、撞档能否挤占」，**不再阻断提交**。
- **扫码弹窗的等待上限**：中继「会话过期」时未必能截到登录页二维码（它可能停在别的页面）。弹窗因此不等超过 20 秒——超时换成可操作提示（去采集机 Edge 窗口扫码）+ 「重新获取」，不再无限转圈。
- **大屏抽屉的声音**：打开抽屉即尝试**有声**播放（打开动作本身是用户手势，允许自动出声），音量 0.6；只有当前这一路出声，切走/关掉即停。若浏览器仍拒（`NotAllowedError`），降级为静音播放并在右上角露出「点击开启声音」，**不允许因此黑屏**。

## Boundary

- 经 HTTP 调 server 端点，不 import 任何 server 代码；业务规则消费 `shared/*`（与后端同源）。
- 倒角体系 `rounded-lg/md`、6 级字阶、禁 rounded-full 药丸——见 `AGENTS.md` UI 规范（输入文档）；唯一具名例外：ScheduleGrid「今天」徽标。
- 新增类别标签走 `FieldChip` 的 tone 家族映射，不裸写色阶。
