# Issue tracker: Local Markdown

Issues and specs for this repo live as markdown files in `.scratch/`.

## Conventions

- One feature per directory: `.scratch/<feature-slug>/`
- The spec is `.scratch/<feature-slug>/spec.md`
- Implementation issues are one file per ticket at `.scratch/<feature-slug>/issues/<NN>-<slug>.md`, numbered from `01`, never a single combined tickets file
- Triage state is recorded as a `Status:` line near the top of each issue file (see `triage-labels.md` for the role strings)
- Comments and conversation history append to the bottom of the file under a `## Comments` heading

## When a skill says "publish to the issue tracker"

Create a new file under `.scratch/<feature-slug>/` (creating the directory if needed).

## When a skill says "fetch the relevant ticket"

Read the file at the referenced path. The user will normally pass the path or the issue number directly.

## Lifecycle: delivered work gets deleted, and its descriptions updated

记录的价值在**未交付期间**。任务交付后必须清理：过期记录会误导后续改动（下一个人照着已经不存在的接口、已经不成立的约束动手），并且它们会持续消耗每次扫描/评审的注意力。

**每个工作项交付后，在同一轮改动里做两件事：**

### 1. 先收割，再删除

把「除既有文档外别处没有记录」的内容汇总掉，再删目录。落档位置按内容性质选：

- 设计决策 → `docs/adr/NNNN-*.md`
- 领域词汇 → `CONTEXT.md`
- 仍在生效的行为/契约 → 代码注释（接口上的文档注释优先于测试里的注释）
- 存量债、已裁定项、未做项 → `architecture.md`「不变量」/ 对应 ADR 或模块 `SPEC.md`

然后删除整个 `.scratch/<feature-slug>/`——**spec 与 tickets 一起删**，不留半份（留一半比全留更坏：读者以为剩下的就是全部）。

### 2. 同步被这轮改动弄脏的描述

删除记录本身会产生新的过时描述。同一轮里核对：

- **悬空引用**：把 `.scratch/` 在代码与文档里搜一遍（Agent 用自带搜索工具；本项目 shell 未装 `rg`，用 `Select-String` 或 `grep`）—— 指向已删记录的引用必须改指落档位置；代码注释指向测试/文档时，优先指向**不会随记录消失的地方**。
- **数字与符号名**：文档里的行数、处数、文件数，以及被改名/删除的函数与模块名，一并刷新（`grep` 一次就能验的，不要凭印象）。
- **冲突优先于新增**：同一件事在两处说法不一致时，删掉较弱的那处，而不是补一句「见另一处」。

**未结的工作项不删。** 目录里还有非 `resolved`/`wontfix` 的 ticket 时，该 spec 目录保留——它是那份工作的唯一在途记录。要清理，就得先把在途 ticket 结掉，或把它转成对应 ADR / 维护文档中的明确未做项。

**结票要先入历史再删目录。** 补 `## Answer` 与改 `Status:` 若只落在工作区、紧接着就把目录删掉，那些 Answer **从未入过库**——本文件开篇的检索配方（`git show <commit>:<path>`）检不到它们，等于白写。先提交结票，再提交删除；两步或一次提交都行，关键是**它真的进了历史**。（2026-09-19 实操时踩过：同一步做完再删，7 张票的 Answer 全丢，只能重做。）

状态词表：本仓实际还用过 `done` 与 spec 级的 `delivered`，两者与 `resolved` 同义。「能不能删」按**是否还有在途工作**判断，不按字面词表——但**不要**再让 spec 的汇总表与各票的 `Status:` 行各说一套（票顶行是唯一事实源，见上）：汇总表过期本身就是应该触发一次收割的信号。

## Wayfinding operations

Used by `/wayfinder`. The **map** is a file with one **child** file per ticket.

- **Map**: `.scratch/<effort>/map.md` (the Notes / Decisions-so-far / Fog body).
- **Child ticket**: `.scratch/<effort>/issues/NN-<slug>.md`, numbered from `01`, with the question in the body. A `Type:` line records the ticket type (`research`/`prototype`/`grilling`/`task`); a `Status:` line records `claimed`/`resolved`.
- **Blocking**: a `Blocked by: NN, NN` line near the top. A ticket is unblocked when every file it lists is `resolved`.
- **Frontier**: scan `.scratch/<effort>/issues/` for files that are open, unblocked, and unclaimed; first by number wins.
- **Claim**: set `Status: claimed` and save before any work.
- **Resolve**: append the answer under an `## Answer` heading, set `Status: resolved`, then append a context pointer (gist + link) to the map's Decisions-so-far in `map.md`.
