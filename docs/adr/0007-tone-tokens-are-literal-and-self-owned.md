---
id: adr-0007
type: architecture-design
status: active
title: 设计令牌取值为字面值，不引用上游色阶变量
parent: architecture
tags: [adr, design-tokens, frontend]
---

# 设计令牌取值为字面值，不引用上游色阶变量

`AGENTS.md` 的视觉规范是按 Tailwind 标准调色板写的（「待审条用 `bg-amber-50/85`」）。但历史版本中引入的旧 UI 底座包在 `lib/tailwind-theme.css` 里覆写了 14 个色族（`blue / amber / green / red / indigo / purple / orange / yellow / neutral / pink / lime / teal / cyan / violet`），且因为 `lib/theme-layer.css:1` 声明的层序是 `@layer theme, base, antd, components, utilities`，`base` 晚于 `theme`，覆写生效。

后果是规范、代码、视觉三者可以长期脱钩而**没有任何报错**：`amber-50` 实际渲染为 `#ffffdb`（亮柠檬黄）而不是 Tailwind 原生的 `oklch(98.7% 0.022 95.277)`（温润米黄）；`blue-50` 渲染为 `#f0f4ff`（淡紫蓝）而不是原生蓝。同一张排班卡片内部还混着两个色源——`amber-*` 来自平台、`emerald-*` / `sky-*` / `rose-*` 来自 Tailwind 原生。审计时统计到 293 处业务代码直接写具体色阶类名，横跨 29 个文件，其中 `amber` 一个色族承载了 6 种不同语义（待审批 / 冲突 / 挂起 / 迟到 / 置换提示 / 估算）。

决定：**应用自持一层「色调阶梯令牌」（tone tokens），取值为字面颜色，且一律等于 Tailwind 原生调色板对应值。**

- 令牌定义在 `client/src/tailwind-theme.css` 的 `@theme` 块，命名按**语义**而非颜色：`tone-confirmed-*`（已确认）、`tone-attention-*`（待审批 / 冲突 / 挂起 / 迟到）、`tone-ok-*`（履约正常）、`tone-breach-*`（违约 / 爽约 / 缺席）、`tone-danger-*`（封禁 / 风控）、`tone-neutral-*`（已关闭 / 禁用 / 维保）、`tone-type-trial-*` / `tone-type-video-*`（预约类型标签）、`tone-current-*`（日历「今天」定位符），另有 `tone-metric-revenue` / `tone-metric-duration` 两个度量色。
- 业务代码**只允许**引用 tone 令牌与既有语义令牌（`primary` / `muted-foreground` / `border` / `destructive` / `ring` 等），不得再写具体色阶类名。
- 令牌取值**必须是字面颜色**，不得写成 `var(--color-amber-50)` 之类的上游引用。引用上游等于把覆写链路重新接通，令牌层就失去了意义。

两条守卫把决定变成可执行的约束：`scripts/check-design-tokens.js` 拦「重新写裸色阶类名」，`test/unit/design-tokens.spec.ts` 逐条比对 `node_modules/tailwindcss/theme.css`，断言每个令牌取值等于对应的 Tailwind 原生值（同时断言双向完备：CSS 里的令牌都有映射，映射里的家族都有令牌）。

## Considered Options

- **让规范去迁就平台实际值**（把 `AGENTS.md` 改成写 `#ffffdb` / `#f0f4ff`）：否决。这会把一个平台实现细节固化进设计规范，且下次平台升级调色板时规范再次失真——只是把「规范与实现脱钩」换了个方向。
- **直接改 `node_modules` 里的上游调色板**：否决。包管理器重装或升级会覆盖修改，且无法进入仓库版本控制。
- **令牌取值写成 `var(--color-amber-50)`，只做「语义改名」**：否决。这是最隐蔽的错误解法：看起来有了令牌层，实际上色值仍随上游漂移，守卫测试也无从断言。既然要切断链路，取值必须是字面值。
- **只钉死被覆写的色族，不做语义化**（在 `:root` 重新声明 `--color-amber-50: oklch(...)`）：改动量最小、也确实切断了漂移，但保留 `bg-amber-50/85` 这类写法，等于承认「一个色族可以承载 6 种语义」而没有留下区分它们的位置。否决：语义化本身是本次要解决的问题之一。
- **引入完整的设计令牌工具链**（Style Dictionary 等）：否决。本应用只有一个消费端（Vite + Tailwind v4），令牌层就是一份 CSS 变量的 `@theme` 块加两条守卫脚本，工具链的构建步骤与产物体积都不划算。

## Consequences

- **规范与实现重新对齐**：tone 令牌取值等于 Tailwind 原生值，也就是 `AGENTS.md` 写作时假设的那套值。视觉上 `amber` 由亮柠檬黄回到温润米黄（122 处）、`blue` 由淡紫蓝回到标准蓝（25 处）；其余色族本就是原生值，零变化。
- **平台升级不再影响本应用**：上游改调色板只影响那些仍直接写色阶类名的位置——而这类位置已被守卫脚本清零并持续拦截。
- **新增语义需要显式登记**：加一个 tone 家族要同时改 `tailwind-theme.css` 与 `test/unit/design-tokens.spec.ts` 的映射表，**双向完备断言**会在只改一边时失败。这是有意的摩擦：令牌层不允许长出无人校验的条目。
- **`tone-current-*` 与 `tone-breach-*` 取值相同但语义独立**（日历「今天」定位符 vs 违约）。保留两个令牌而非复用一个，是为了避免任一侧需要换色时误改另一方。
- **`tone-danger-*` 与既有 `--destructive` 并存**：危险操作按钮（删除 / 取消）用 `destructive`，风控状态块（封禁）用 `tone-danger`。两者语义分离，互不替代。
- **组件库层不在守卫范围**：`components/ui/**` 与 `components/business-ui/**` 属平台提供的原语（含富文本六色调色板等业务固有色彩），由 `scripts/check-design-tokens.js` 的白名单排除。若其中某个色值需要与业务规范联动，应在业务侧覆盖而不是改库。
- **`AGENTS.md` §2.2 的色阶类名写法失效**：该节已改为「设计意图值 / 实际渲染值」双列，并注明「色阶类名不可直接使用，一律走语义令牌」。对应视觉验收标准同步改为引用令牌名。
