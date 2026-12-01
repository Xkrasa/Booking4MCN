---
id: adr-0001
type: architecture-design
status: active
title: 待审批预约同样占用时段
parent: architecture
tags: [adr, occupancy]
---

# 待审批预约同样占用时段

跨天冲突检测原先只把「已确认」视为占用，而排班网格展示、单天累计时长、妆造预检、主播搜索等 11 处读取路径一律把「非终态」视为占用。这个背离让先提交的待审批预约会被后提交的已确认预约挤掉：创建时看不到待审批行，审批时却因已确认行而失败。

决定：**占用 = 非终态**，即已确认（confirmed）与待审批（pending_approval）；终态（已取消 cancelled、被替换 replaced）不占用，也不参与冲突判定。

取「仅已确认」的旧口径被否决——它会让展示口径与冲突判定长期背离，并产生上述「后提交者挤掉先提交者」的反直觉结果。
