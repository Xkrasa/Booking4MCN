---
id: adr-0016
type: architecture-design
status: active
title: 预约规则不进页面；改为提交时弹窗提醒，可「下次不再提醒」
parent: architecture
tags: [adr, frontend, booking]
---

# 预约规则不进页面；改为提交时弹窗提醒，可「下次不再提醒」

业务方（#1 直播页展示违约规则 + #11 规则块影响观感）最初提议「悬浮块」；2026-09-30 拍板改为更简形态：**规则不放在任何页面里，每次提交预约时弹出提醒，可选「下次不再提醒」**。

决定：

1. **单一机制**：`client/src/components/booking-rules-reminder.tsx` 的 `useBookingRulesReminder(domain)` 钩子 + 弹窗。三域创建表单（直播单约/联动/批量、妆造、调试）在**真实提交前**调用 `confirm()`——未关闭提醒则弹窗，确认后才发起请求；取消则不发请求、表单保留。
2. **按域 × 按浏览器关闭**：勾选「下次不再提醒」写 `localStorage: booking-rules-dismissed:<domain>`；storage 不可用时每次都提醒（宁多勿漏）。
3. **内容按域、与判定实现同源**：直播（实播判定 / 月阶梯 2-4-5 → 7-14-30 天 / 开播前 30 分钟取消记违约）、妆造（15 分钟迟到口径 / 迟到 2 折 1、累计 ≥4 永久 / 不足 2 小时取消记爽约）、调试（爽约判定 / 2-4-6 阶梯 / 24 小时反馈义务）。改规则时文案与实现两处都要动。
4. **`BreachRulesCard` 删除**：调试表单的常驻规则卡移除，内容收编进调试域弹窗文案。
5. **管理员预演（preview）不弹提醒**：预演是 dry-run，不是预约动作。

## Considered Options

- **悬浮入口（原 #11 提案）**：否决。业务方最终拍板「不用放在页面里面」——悬浮入口仍是常驻元素，弹窗 + 可关闭更符合「预约时才需要知道」的使用节奏。
- **提交成功后再弹**：否决。提醒的价值在提交前（用户还能反悔）；成功后弹是事后通知。
- **服务端下发规则文案**：否决（本期）。文案与判定规则同源但改动频率低，先前端静态维护；若规则频繁调整再考虑接口化。

## Consequences

- e2e 走查默认预置「不再提醒」（`mock-backend.ts` 的 `dismissBookingRulesReminders`，`installBookingMocks`/`installIdentityMocks` 内调用）；专卷 `booking-rules-reminder.spec.ts` 传 `rulesReminder: false` 验证提醒行为本身。
- 关闭状态在 localStorage（按浏览器/设备），换设备或清缓存会重新提醒——可接受（规则提醒本就低频重要）。
- 守护：`test/e2e-ui/booking-rules-reminder.spec.ts`（2 例：取消不发请求 + 勾选后二次不弹；调试页无常驻规则卡）。
