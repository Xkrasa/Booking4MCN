---
id: adr-0025
type: architecture-design
status: active
title: 大屏「本周榜单」是第三套榜单口径，落在 live-wall 模块
parent: architecture
tags: [adr, live-wall, warehouse, dashboard]
---

# 大屏「本周榜单」是第三套榜单口径，落在 live-wall 模块

直播间大屏（ADR-0020）新增子页需求（2026-11-30 拍板）：展示**当周**排行榜，排名范围是**当周预约了直播间的主播**，排名依据流水与实播时长二选一，点击行展示该主播本周预约情况。

系统里已有两套榜单口径（ADR-0021）：主播周期榜（全量数仓、绝不折算）与旧周流水榜（只算本周有预约的主播、带「月流水 ÷ 4」估算兜底、已从看板界面替换）。本需求看起来就是「旧周榜换个界面」，但直接复用会把两个错误带进大屏：把**估算值**投在电视上当成真排名广播；把旧端点参数化后与看板历史语义绑死。

决定（2026-11-30）：

1. **第三套口径，独立命名、独立响应类型**：`LiveWallWeeklyRankResponse`（`scope: 'booked_this_week'`），端点 `GET /api/live-wall/weekly-rank?metric=revenue|duration`。不参数化旧周榜（ADR-0021 被否选项继续有效），不与周期榜共用端点。区间由服务端自算（本周一 ~ 周日），不收区间参数——大屏榜单没有翻历史期的场景。
2. **降级绝不折算**：数仓不可用 → `degraded: true` + 空 items + 「数据源不可用」文案。「数据源不可用」与「本周没人预约」是两种空态，不得共用；「没数据」与「为 0」也不得抹平（榜单上无数仓记录的上榜者保留在榜、指标为 `null`，前端显示「—」，排在有数据者之后）。
3. **上榜资格 = 本周有效预约**（confirmed / pending_approval，ADR-0001 语义）的去重主播；cancelled / replaced 不上榜。占位 sphId（`TRIAL` 等哨兵值）不是可解析身份，同样排除——上榜只会是一行神秘「—」。
4. **取数 = 数仓区间聚合 + 名单过滤**：先查本周预约去重名单，再把名单全量传给 `getStreamerRangeRanking`（`limit = 名单长度`、`sphIds` 过滤）。榜是 scope 完整的：不多不少正好本周预约过的人，不截断、不按全量数仓排名后过滤（那会把排名 51 开外的上榜者静默丢掉）。
5. **合成规则单源在 `buildWeeklyRankItems`**（`shared/live-wall.ts` 纯函数）：名单是唯一 scope 来源（数仓行里名单外的 sphId 一律丢弃——取数间隙预约被取消的竞态不该把人带上榜）；按所选指标降序、null 沉底、同值按次指标 → sphId 破序；rank 恒为 1..N 连续。两个指标值都随身携带，前端切换排名依据不重新取数（queryKey 按 metric 分片）。
6. **结算语义由服务端给出**：`metricAsOf` / `settledThrough` / `isPartial`，与周期榜同源（`resolveSettlement`），前端不猜。
7. **门禁 = `live_wall.read`**（与房间墙同点位）：榜单是大屏的一部分，不是排班数据的新暴露面。行内展开复用 `/api/live-wall/streamer-week`（`schedule.read`）——`live_wall.read` 每个持有者都同时持有 `schedule.read`（单测守住的不变量），不会出现榜单能看、展开 403。
8. **交互形态 = 页内视图切换**：「房间墙 | 本周榜单」二段切换器挂在同一路由内，锁定模式下依然可达——展示模式锁拦的是「离开大屏」，不是大屏内部切换。点击行内就地展开（复用 `StreamerWeekInline`），不做右侧抽屉。刷新 60s 轮询 + 回前台即刷（榜单是 T+1 聚合数，与房间墙 30s 刻意错开）。

被否决的选项：复用旧周流水榜端点（估算兜底会进电视大屏）；给旧周榜加 `metric` 参数（ADR-0021 已否，且 snapshot 表无历史周）；复用周期榜端点后在客户端按名单过滤（limit 截断会丢人、scope 语义错位）；独立路由 `/live-wall/rank`（与展示模式锁的后退拦截纠缠，页内切换零成本解决）。
