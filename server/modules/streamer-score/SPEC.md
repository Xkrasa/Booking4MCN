---
id: streamer-score
type: module-design
status: active
title: streamer-score — 数仓评分同步与综合评分
parent: architecture
dependsOn: [shared]
---

## Responsibility

主播评分档案（`streamer_score`）：数仓评分的本地快照与综合评分换算。

- **同步**：cron 探查式同步（D+1）+ 管理员手动全量同步；按 `sph_id` 覆盖更新。
- **综合评分与等级**：换算口径单源在 `shared/streamer-score`（权重、S/A/B/C 阈值以该处常量为准，本 spec 不复述数字）；**查不到数仓评分按 -1 参与置换判定**（`MISSING_WAREHOUSE_SCORE`，低于一切真实分数——2026-09-21 业务拍板）。
- **计数器**：`late_count`/`on_time_count` 只经考勤 `check()` 与管理端改判变化（ADR-0017 删除了 ± 手调面板）。
- 置换判定与看板排名消费本表；签名主播的责任运营校验取数仓最新口径（`server-common/responsible-operator`）。

## Boundary

- 拥有 `streamer_score` 表 DDL；同步 automations 挂在本模块。
- 评分缺失（-1）的语义不得被调用方用 `?? 0` 抹平——被拒文案明示「暂无数仓评分数据」。
- external-streamer（未签约主播登记）是独立薄模块，见 architecture 的薄模块表。
