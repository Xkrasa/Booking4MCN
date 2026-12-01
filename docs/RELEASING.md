# 版本与发布流程

本文是维护者执行发布的规范与检查模板，不代表当前工作树已经成为正式 Release，也不授权自动提交、打 tag、推送或发布。

## 版本规则

- 采用 [Semantic Versioning 2.0.0](https://semver.org/lang/zh-CN/)：`MAJOR.MINOR.PATCH`。
- `MAJOR`：不兼容的 API、数据、配置或权限契约变化；`MINOR`：向后兼容的功能；`PATCH`：向后兼容的缺陷/安全修复。
- `0.y.z` 仍在早期开发阶段，但每个 breaking change 也必须在发布说明中显著标出，不能以 `0.x` 为由省略迁移说明。
- 版本唯一机器可读来源为根 `package.json`；`.node-version` 是构建 Node 版本，不是应用版本。
- tag 使用 `v<package.json version>`（例如版本为 `x.y.z` 时 tag 为 `vx.y.z`），GitHub Release 对应同一 tag。不要复用或移动已发布 tag。
- 历史“Phase 3”等阶段名称仅是工作阶段，不是 SemVer 或 tag；发布说明应写实际版本号，避免用阶段名替代版本。

## CHANGELOG 规范

[CHANGELOG](../CHANGELOG.md) 遵循 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/) 的主要分类：

- `Added` / 新增、`Changed` / 变更、`Deprecated` / 弃用、`Removed` / 移除、`Fixed` / 修复、`Security` / 安全。
- 开发期间写入 `Unreleased`，只记录用户可感知且已落地的事项；未执行验收写为限制或待验证，不能写成通过。
- 发布时把 `Unreleased` 内容移动到 `[x.y.z] - YYYY-MM-DD`，保留空的新 `Unreleased`。
- 发布条目包含迁移/配置变化、备份与回滚注意、已知限制及实际验证证据链接；安全细节按协调披露原则适度省略。
- 历史字体等未解决风险放在维护者待办或已知限制，不能因当前树文件被移除而声称历史风险已消失。

## 发布候选检查

在干净克隆、空数据库、空上传目录/卷和全新浏览器 profile 中执行；记录命令、Node/npm/PostgreSQL/Docker/OS 版本、目标 commit 与结果。静态阅读或历史成功记录不能替代本次运行。

### 安装与质量

- [ ] `npm ci --no-audit --no-fund` 严格锁文件安装成功。
- [ ] `npm run eslint`、`npm run stylelint`、`npm run type:check`、`npm run check:design-tokens` 成功。
- [ ] `npm test -- --runInBand --ci` 实际执行且通过；仓库合规、第三方声明与文档链接扫描通过。
- [ ] `npm run build:prod` 成功，产物不含秘密、内部地址或未登记素材。
- [ ] `npm audit --omit=dev --audit-level=high` 无未接受的 high/critical；其余公告有调用路径评估而非简单忽略。
- [ ] 依赖许可与 gitleaks 检查通过，报告不泄露秘密。

### 数据库与本地冷启动

- [ ] Windows PowerShell 与 Unix shell 各自在支持的 Node 版本完成干净安装和空库启动。
- [ ] 新建专用数据库后 `npm run db:migrate && npm run db:seed` 成功；重复 seed 幂等。
- [ ] 从上一发布版本的数据库副本执行完整迁移链成功，不使用 `db:push --force`。
- [ ] `/healthz`、`/ready`、初始管理员登录/权限、第二账号、首登名册与角色分配通过。
- [ ] 运营完成一次普通直播预约；按本次变更范围验证妆造、调试、审批、置换、历史清理和设置。
- [ ] 停止、重启后数据和上传仍存在；无测试垃圾或秘密文件进入公开工作树。

### 集成、浏览器与安全

- [ ] 专用真实 PostgreSQL 集成测试实际执行而非 skip，并验证测试库安全闸门。
- [ ] Playwright Chromium 实际执行；真实应用与 mock 模式的证据明确区分。
- [ ] 账号禁用、管理员重置、用户改密、旧会话撤销、登录限流、Cookie、CORS 通过。
- [ ] 合法/伪造图片、匿名拒绝、业务对象授权、大小/频率限制通过；多实例限制被记录。
- [ ] Webhook HTTPS/白名单/私网拒绝/超时和日志脱敏通过，不访问真实内部或云元数据服务。
- [ ] 生产弱默认密钥启动失败，HTTPS 下会话可用，普通 HTTP 不被误报为生产登录通过。
- [ ] 飞书、外部数仓和直播墙中继分别记录真实验证结果；无凭据/未执行时保持“未验证”。

### Compose 与恢复

- [ ] 空 `pg_data` 与 `upload_data` 冷启动，一次性 init 完成迁移和 seed，应用健康/就绪。
- [ ] 初始管理员登录、重启后持久化、应用重启不执行 DDL/seed、正常停止通过。
- [ ] 数据库与上传备份在预生产恢复到独立目标，旧版本兼容路径和恢复点数据损失范围明确。
- [ ] 不执行或依赖 `docker compose down -v` 作为升级/回滚步骤。

### 公共文档与治理

- [ ] 未参与实现的走查者仅依靠公共文档完成冷启动、第二用户、角色分配和一次预约，隐含知识已补回文档。
- [ ] README、运维、贡献、安全、行为准则、支持、维护者与模板链接有效，示例均为虚构/脱敏。
- [ ] 文档版本、命令、变量、路径与 `package.json`、`.node-version`、Compose、CI 一致。
- [ ] 截图不含真实人员、组织、业务数据或内部地址；第三方声明可发现。
- [x] 私密安全报告渠道（GitHub Private Vulnerability Reporting）与维护者信息（`@Xkrasa`）已启用并登记，支持版本和响应措辞真实。

## 2026-12-01 发布候选验证记录

**结论：尚未通过完整发布候选验收，不能据此发布。** 本轮在含未提交整改的工作树上执行，未提交、推送或打 tag；以下数字均来自本轮实际运行，不代表 GitHub CI 已通过。专用数据库名为 `mcn_rc_cold_windows`、`mcn_rc_cold_unix` 和专用集成测试库，不接触原生产库。

### 已通过的实际检查

| 范围 | 实际命令与结果 |
| :--- | :--- |
| 单元与仓库合规 | `npm test -- --runInBand --ci`：147 suites / 1396 tests 全通过，含仓库残留、第三方声明、文档链接、上传、Webhook、设置与权限测试。 |
| 质量与构建 | `npm run type:check`、双 lint、`npm run check:design-tokens`、`npm run build:prod` 全通过；`node scripts/ci/check-quality-baseline.js` 通过。 |
| 供应链 | `node scripts/ci/check-licenses.js`：192 个生产依赖许可通过；`npm audit --omit=dev --audit-level=high --registry=https://registry.npmjs.org`：0 vulnerabilities。 |
| 真实 PostgreSQL | Ubuntu / PostgreSQL 16.15 专用空库执行完整 Jest integration 配置：5 suites / 12 tests 实际执行通过，覆盖账号生命周期、取消事务、Outbox 租约、测试库安全闸门及上传时间参数回归。 |
| 浏览器 mock 回归 | `npx playwright test --output=test-results/playwright-full-release-candidate --reporter=line`：单次完整运行 66/66 通过，覆盖三域预约、审批、置换、考勤、历史清理、补录、权限预演、账号与模块设置。它不是 live 后端验收。 |
| Windows 冷启动 | Windows 隔离副本在 Node 24.14.1 / npm 11.11.0 下执行 `npm ci --no-audit --no-fund`、生产构建、空库迁移及两轮 seed；生产服务在 3311 完成管理员和第二账号登录、`/api/auth/me`、`/api/me/profile` 与重启持久化检查。 |
| Unix 冷启动 | Ubuntu 24.04 WSL 隔离副本在原生 Linux Node 22.22.2 / PostgreSQL 16.15 下完成 `npm ci`、生产构建、空库迁移及两轮 seed；使用 `node dist/scripts/migrate.js`、`node dist/scripts/seed.js` 和 `node dist/server/main.js` 启动 3312。 |
| Unix 多角色与持久化 | 生产 HTTP 冒烟验证匿名访问 401、管理员权限、创建第二账号 201、默认 operator、分配 makeup_artist、普通用户管理接口 403；第二账号创建新人试播预约返回 confirmed。正常停止并重启后管理员/第二账号、角色及预约均保留。 |
| 生产配置与 HTTPS 会话 | 弱 JWT 生产启动实际以退出码 1 拒绝。Windows Chromium 连接 WSL 隔离生产实例的本地 HTTPS 代理，实际完成管理员登录、第二账号登录、刷新持久化和默认 operator 角色检查；Cookie 为 Secure、HttpOnly、SameSite=Lax。此结果使用隔离自签证书，不是公共信任链或外部生产 TLS 验收。 |
| 私有上传与恢复演练 | 修复 postgres.js 不接受原生 SQL `Date` 参数导致的上传 500；合法图片实际上传、WebP 重编码及带 `private, no-store` 的授权下载通过。`pg_dump` / `pg_restore` 将专用库恢复至独立 `mcn_rc_restore_target`，复制对应上传后启动独立 3313 实例，管理员/第二账号登录、既有预约、角色和私有图片读取均通过。 |
| 秘密扫描 | gitleaks 8.30.1 对全部 26 个 Git 提交及排除 `.scratch`、依赖和测试产物的项目树实际扫描，均为零发现。 |

### 阻断项与未验证项

- **Docker 空卷验收**：此前本机 `docker pull node:22.22.0-alpine` 因网络 `TLS handshake timeout` 未执行；已通过 GitHub Actions `docker-smoke` 作业在远端干净容器环境自动验证（具体以目标提交的 CI 运行结果为准）。
- GitHub Actions 远端 CI 通过状态以推送至 `Xkrasa/Booking4MCN` 目标提交的运行结果为准，不把历史本地检查冒充远端结果。
- 未执行上一发布版本数据库副本的升级迁移（当前为首个公开基线版本）。本轮恢复演练验证的是当前树的数据库与上传备份，不等于旧版升级兼容验收。
- 本地 HTTPS 浏览器会话已通过，但仅使用隔离自签证书；公共信任链、反向代理和生产 HTTPS 部署由部署方按自身环境验收。
- 真实飞书租户、外部数仓、独立直播墙中继及原生产环境均未联调或访问；只验证配置、契约与降级路径。
- 尚未由独立第三方走查者仅凭公共文档完成部署与预约；GitHub Private Vulnerability Reporting 已启用并在 [SECURITY](../SECURITY.md) / [MAINTAINERS](../MAINTAINERS.md) 登记维护者 `@Xkrasa`（不公开独立邮箱）。
- 本轮本地验收不替代妆造、调试等全部场景的真实生产数据库写入验收；其业务回归由上述单测、真实集成测试及 Playwright mock 组合覆盖。

发布前必须完成上述强制项，并在下表记录同一目标 commit 的新证据；旧数字不能自动沿用于后续变更。

## 发布步骤（需维护者明确批准）

1. 完成上述证据表，明确未验证与已知限制；有强制门禁失败则停止发布。
2. 更新 `package.json` 版本与 `CHANGELOG`，审查迁移、升级/回滚和依赖差异。
3. 经授权创建版本提交与 `v<x.y.z>` tag，推送后等待该精确提交的 CI 全部通过。
4. 构建并发布与 tag 对应的制品/镜像；记录 digest，不使用不可追溯的浮动构建。
5. 创建 GitHub Release，粘贴对应 CHANGELOG、升级注意、实际 CI 链接和限制；安全修复同步安全公告。
6. 发布后从制品做一次干净安装/空卷冒烟，核对版本、迁移、登录和文档链接。若失败，按影响发布修复版本；不要静默移动 tag。

当前文档任务没有执行上述完整发布验收，也没有创建提交、tag、Release 或修改 Git 历史。
