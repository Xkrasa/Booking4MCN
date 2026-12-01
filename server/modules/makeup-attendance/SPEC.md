---
id: makeup-attendance
type: module-design
status: active
title: makeup-attendance — 妆造考勤与累计封禁
parent: architecture
dependsOn: [server-common, shared, audit]
references: [adr-0013]
---

## Responsibility

妆造履约考勤录入（`makeup_attendance`）与全历史累计封禁——妆造师到岗／迟到／缺席的唯一录入入口（管理端「妆造考勤录入」面板，ADR-0017 拆出）。

- **累计封禁是落库行**（区别于直播域的派生计算）：折算分（迟到 2 折 1）≥4 → 永久封禁，由 `evaluateMakeupBan` 评估；折算分回落时它**顺带清除系统自动封禁行**（「自动纠偏」）——豁免复用这条路径，不写新的删除代码（ADR-0013）。
- **单场豁免**：同直播域口径（`waived_*` 四列、计分排除明细保留、不可撤销，ADR-0013）。
- **身份键**：妆造师域内标识（`artist_a`/uuid），不随改名而变。

## Boundary

- 拥有 `makeup_attendance` 与 `makeup-streamer-ban` DDL；封禁行只由本模块写。
- makeup-booking 取消时联动清理本域考勤（级联判定在取消路径，不在本模块主动感知）。
- trial 不参与封禁；与直播考勤解耦互不连坐。
- 妆造封禁唯一索引的 DDL 见 `makeup-streamer-ban.ddl.sql`——动表结构前先核对该文件。
