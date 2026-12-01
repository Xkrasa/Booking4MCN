---
id: adr-0017
type: architecture-design
status: active
title: 删除主播考勤 ± 计数面板，妆造考勤独立成面板
parent: architecture
tags: [adr, attendance, admin]
---

# 删除主播考勤 ± 计数面板，妆造考勤独立成面板

业务方 2026-09-30 拍板（#7）：「删去考勤履约页面，目前没什么用」。
调研确认「考勤履约页」是 `CombinedAttendancePanel` 的两 tab 壳，
两 tab 性质完全不同，必须拆开处理——删主播考勤、留妆造考勤。

## 决定

1. **删除「主播考勤」tab**（`StreamerAttendance.tsx`，主播列表 + 迟到/守约
   累计计数的 ± 手动微调）：它只拨 `streamer_score` 的 `late_count/on_time_count`
   累计计数器——不落 `attendance_log`、不影响任何封禁（直播月阶梯只看
   `attendance_log`，妆造封禁只看 `makeup_attendance`），是「计数与场次明细
   口径脱节」的脏数据来源。其唯一实质影响是 `late_count` 进综合评分公式
   （守约得分，权重 15%）→ 波及看板排名与置换判定。
2. **人工修正通道不因删除而消失**：`streamer_score` 计数仍有两条正确维护路径——
   自动判定 `check()`（同事务写 `attendance_log` + 计数）与管理端改判
   （经排班总览编辑弹窗）。查询需求已被履约台账（`StreamerLedgerPanel`）覆盖。
3. **保留「妆造考勤」tab**（`MakeupAttendance.tsx`）：妆造到岗录入、封禁计分、
   #15 人工原因填写的唯一入口，重安置为独立的「妆造考勤录入」折叠面板
   （与 `MaintenancePanel` 同款 `Card + Collapsible` 壳）。
4. 孤儿端点 `PATCH /api/admin/streamers/:sphId/attendance`、`UpdateAttendanceDto`、
   `service.updateAttendance`、`updateStreamerAttendance`（client）、
   `useUpdateStreamerAttendance`/`useStreamerList`/`streamerAttendanceKeys` 一并清理
   （`getStreamers` 函数保留，别处仍在用 `GET /api/streamers`）。

## Considered Options

- **只隐藏 tab、保留服务端端点**：否决。孤儿端点无人消费即 drift 源，
  与本仓「交付后先收割再删除」的惯例冲突。
- **把 ± 计数改成落 `attendance_log` 的修正入口**：否决。那正是改判通道
  已经在做的事（排班总览编辑弹窗），重复造入口 = 多一处语义漂移源。

## Consequences

- 综合评分的守约得分仍由自动判定与改判两条正确路径维护。
- 妆造考勤录入流程由 `makeup-mobile-and-feedback.spec.ts` 与
  `admin-waiver-and-reason.spec.ts` 的妆造原因列用例守护。
