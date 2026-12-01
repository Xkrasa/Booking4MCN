# UI 设计指南 (V2.0 现代精工去AI版)

> **设计类型**: 企业级高密度生产力工作台 (B2B Precision Workbench)
> **设计原型参考**: Shadcn UI + Linear + Notion (克制圆角、单像素网格、高张力字阶)

---

## 1. 核心设计哲学 (Design Philosophy)

1. **绝对克制的倒角秩序 (Geometric Discipline)**：彻底消灭 24px/16px 膨胀大圆角与满屏药丸 `rounded-full`，全站统一遵循 8px/6px/4px 严整建筑级倒角体系。
2. **温润纸质质感 (Paper Warmth & Neutrality)**：以高级暖白（#FAFAFA）为底，纯白卡片与精细单像素分界线（#E4E4E7）构成，杜绝廉价大色块堆叠。
3. **高张力 6 级字阶系统 (Type Scale Hierarchy)**：该大的大、该小的小，数字等宽对齐，元数据微标化。

---

## 2. 色彩与语义系统 (Color & Semantic Tokens)

### 2.1 表面与中性色阶 (Surfaces)
- `background`: `hsl(0 0% 98%)`（#FAFAFA 温润纸感暖白）
- `card`: `hsl(0 0% 100%)`（#FFFFFF 纯白精细卡片）
- `foreground`: `hsl(240 10% 3.9%)`（#09090B 深墨炭黑文字）
- `muted-foreground`: `hsl(240 3.8% 46.1%)`（#71717A 辅助文字）
- `border`: `hsl(240 5.9% 90%)`（#E4E4E7 1px 细线边框）

### 2.2 状态与日程条语义 (Functional Accent Tokens)

> **取色一律走语义令牌，禁止直接写 Tailwind 色阶类名。**
> 历史沿革：原内置 UI 套件曾覆写了 14 个 Tailwind 色族（`lib/theme-layer.css` 的层序让 `@layer base` 晚于 `@layer theme`，覆写生效），导致「照规范写 `bg-amber-50`」实际渲染为 `#ffffdb` 亮柠檬黄，而不是规范写作时假设的温润米黄；`blue-50` 同理渲染为淡紫蓝。
> 令牌层定义在 `client/src/tailwind-theme.css` 的 `tone-*` 系列，**取值一律等于 Tailwind 原生调色板值**。`scripts/check-design-tokens.js` 拦裸色阶类名，`test/unit/design-tokens.spec.ts` 逐条守住取值与双向完备。决策依据见 `docs/adr/0007-tone-tokens-are-literal-and-self-owned.md`。

- `primary`: `#18181B` / `hsl(240 5.9% 10%)`（深墨炭黑，核心操作与按钮；导航与档位的选中态亦用之）
- **已约确认条 (Confirmed Event Block)**:
  - 底色：`bg-tone-confirmed-50/75`
  - 边框：`border border-tone-confirmed-200`（纯 1px 四周细框，禁用 `border-l-[3px]` 粗左边框）
  - 文字：`text-tone-confirmed-950 font-semibold text-[13px]`
  - 设计意图值：`blue-50` / `blue-200` / `blue-950`（Tailwind 原生）
- **冲突/待审条 (Conflict / Pending Event Block)**:
  - 底色：`bg-tone-attention-50/80`
  - 边框：`border border-tone-attention-200`（纯 1px 四周细框，禁用 `border-l-[3px]` 粗左边框）
  - 差值/待审徽标：`text-tone-attention-800 bg-tone-attention-100/90 border border-tone-attention-200`
  - 设计意图值：`amber-50` / `amber-200` / `amber-800`（Tailwind 原生）
- **空闲时段 (Free Slot)**:
  - 默认：纯净通透无字；Hover 态：`bg-muted/40`。

**令牌家族速查**（完整定义见 `client/src/tailwind-theme.css`）：

| 语义 | 令牌家族 | 覆盖场景 |
| :--- | :--- | :--- |
| 已确认 / 已预约 / 已占 | `tone-confirmed-*` | 日程条、档位「已占」、状态微标 |
| 待审批 / 冲突 / 挂起 / 迟到 / 各类提示 | `tone-attention-*` | 待审条、评分差值、档位暂停、迟到徽标 |
| 履约正常 / 成功 / 已上传 | `tone-ok-*` | 履约三色灯绿灯、考勤正常、图片已上传 |
| 违约 / 爽约 / 缺席 | `tone-breach-*` | 履约红灯、考勤违约 |
| 封禁 / 风控 | `tone-danger-*` | 封禁徽标、申诉横幅（危险操作**按钮**用 `destructive`，两者语义分离） |
| 已关闭 / 禁用 / 维保 | `tone-neutral-*` | 关闭格、维保中、已过档位 |
| 预约类型标签 | `tone-type-trial-*` / `tone-type-video-*` | 新人试播 / 短视频 |
| 外部身份标签 | `tone-external-*` | 人员/群组选择器的「外部」chip（= Tailwind blue） |
| 日历「今天」定位符 | `tone-current-*` | 日期 chip 的选中与今日强调 |
| 业务度量 | `tone-metric-revenue` / `tone-metric-duration` | 实播流水 / 实播时长 |

**类别标签三档制（FieldChip）**：所有类别/状态小标签统一走 `client/src/components/business-ui/field-chip.tsx`，配方 `bg-{f}-50/80 + border-{f}-200 + text-{f}-700`（家族映射 `FAMILY_CLASSES`，形状由 `test/unit/field-chip.spec.ts` 守护）。新增类别 = 先建三档 tone 家族（登记 `design-tokens.spec.ts`）再加映射，禁止裸色阶；富文本「文字颜色」功能调色板是登记过的例外（颜色是内容本身，非语义编码）。

**数据表（DataTable）**：管理端数据表一律用 `client/src/components/business-ui/data-table.tsx`（吸表头 / 发丝线行 / 等宽数字列 / loading-empty-error 三态插槽 / 内部滚动 `max-h-[60vh]`），勿再手写 `<table>`；行详情用 `rowDetail` 通栏插槽。

**图表（未来接入）**：当前全站无图表消费者；引入时系列色对齐 tone 家族字面值并纳入令牌守护（`--chart-*` 目前不在守护清单）。

---

## 3. 字体排版与 6 级字阶系统 (Type Scale & Hierarchy)

> 2026-11-24 修订：废止 `9–11px` 蚂蚁字与中文 `uppercase tracking-wider`（中文无大小写，宽字距小字破坏扫视效率）。正文与操作控件 **14px (`text-sm`)** 起步，高密度工作台最小功能字号底线为 **12px (`text-xs`)**。

- **L1 页面大标**: `text-lg sm:text-xl font-bold tracking-tight text-foreground`（全局第一视觉落点）
- **L2 日期数值**: `text-sm sm:text-base font-bold text-foreground`（日历日期数字）
- **L3 核心实体**: `text-sm font-bold leading-tight tracking-tight text-foreground`（主播/直播间主角名）
- **L4 业务数据**: `font-sans text-xs sm:text-[13px] font-semibold tabular-nums text-foreground`（日期/时段/评分/流水统一走正文无衬线 + `tabular-nums`，`font-mono` 仅限编码/ID；关键汇总可用 `text-sm`–`text-lg`）
- **L5 次要信息**: `text-xs font-normal text-muted-foreground truncate`（关联主播/次级说明，底线 12px）
- **L6 标签与元数据**: `text-xs font-medium text-muted-foreground`（中文标签严禁使用 `uppercase tracking-wider`；仅纯英文缩写/状态码如 `LIVE` 可用紧凑字距）

---

## 4. 严苛倒角体系 (Border Radius Standard)

- **Card 卡片容器 / Modal 对话框**: 统一 `rounded-lg` (8px)
- **Button 按钮 / Input 输入框 / Select 下拉 / Popover**: 统一 `rounded-md` (6px)
- **Badge 状态徽标 / Tag 标签 / Event Block 日程条**: 统一 `rounded` (4px) 或 `rounded-md` (6px)
- **Avatar 用户头像**: `rounded-full`（默认唯一允许使用 rounded-full 的元素）
- **具名例外**：`ScheduleGrid.tsx` 的「今天」日期徽标为 `size-7 rounded-full`。它承担「当下」的定位语义（与状态点的圆形语义同源），改成方块反而丢失语义，故**记为例外而非违规**。此例外已在设计规范中结案，保留圆形定位语义。

---

## 5. 绝对禁止项 (Anti-patterns)

- ❌ **严禁使用 rounded-3xl / rounded-2xl 夸张大圆角破坏工业严整感**；
- ❌ **严禁将 Badge / Tag / 按钮滥用为 rounded-full 大药丸**；
- ❌ **严禁使用背景模糊大光斑与虚浮渐变**；
- ❌ **严禁在排班网格中堆砌"暂无预约"灰色文字块**；
- ❌ **严禁使用 9–11px 蚂蚁字、对中文加 `uppercase tracking-wider`、卡片套卡片、或同一视图重复两遍标题**（分组先用留白与字号差，最后才用边框；空态管理面板收敛为单行条）。

---

## Agent skills

### Issue tracker

工作项以本地 markdown 文件跟踪于 `.scratch/<feature-slug>/`。**交付后先收割进既有文档（ADR / `CONTEXT.md` / 代码注释 / `architecture.md`）、再删除 spec 与 tickets**，并同步被这轮改动弄脏的描述（悬空引用、文档里的数字与符号名）——过期记录会误导后续改动。See `docs/agents/issue-tracker.md`.

### Triage labels

五个默认 triage 标签：needs-triage / needs-info / ready-for-agent / ready-for-human / wontfix. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context：根目录 `CONTEXT.md` + `docs/adr/`。See `docs/agents/domain.md`.