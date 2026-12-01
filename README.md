# MCN Booking Base

面向 MCN 机构的自托管排班与资源预约系统，覆盖直播间时段、妆造工位档位和设备/房间调试档期，并提供审批仲裁、评分置换、考勤履约、直播墙和周期榜单能力。

> **独立自托管开源基线（版本 `0.2.0`）。**
> 核心单机本地模式（PostgreSQL + 本地文件上传 + 本地主播档案 CSV）已提供完整代码与测试；变更记录见 [CHANGELOG](./CHANGELOG.md)。远端 CI、Docker 空卷冷启动、真实外部集成等验证状态以对应 GitHub Actions 运行记录与 [发布说明](./docs/RELEASING.md) 为准。

## 能力与边界

- **三域预约**：直播间连续小时时段（支持跨午夜）、妆造固定档位、调试档期；占用冲突、审批和角色权限由后端判定。
- **管理与履约**：账号管理、人员名册与角色、资源维护、考勤、反馈、申诉和审计。
- **可配置规则**：机构名称、妆造/调试/直播墙入口、评分置换、预约窗口和置换时长上限。关闭模块不等同于删除历史数据；具体业务契约见 [领域词汇表](./CONTEXT.md) 与 [ADR](./docs/adr/)。
- **本地优先**：PostgreSQL 保存业务数据，本地目录保存私有业务图片，本地主播档案支持单条维护与 UTF-8 CSV 导入。
- **可选外部能力**：飞书文本消息、通用 Webhook、MySQL 协议外部主播数仓、独立直播墙中继。未配置外部数仓时使用本地主播档案；外部数据、通知与中继均不是核心冷启动的前置条件。

### 角色速览

| 角色              | 主要能力                                                         |
| ----------------- | ---------------------------------------------------------------- |
| 管理员            | 部署白名单授予；账号、名册角色、资源、设置、审批及授权范围内管理 |
| 运营              | 首次登录自动登记并获得；直播/妆造/调试预约及本人业务处理         |
| 妆造师 / 调试师   | 名册授权后处理对应工位、档期、考勤或反馈任务                     |
| 组长 / 分部查看者 | 按现有权限查看排班与数据，不因此获得普通预约创建权               |
| 线上调试组长      | 仅调试档期查看与调试预约等窄权限                                 |

管理员权限来自 `ADMIN_USER_IDS` 的不可变用户 ID，不由账号管理页面授予。业务角色绑定名册中的用户 ID，不以姓名、邮箱或登录名作为权限键。完整角色定义见 [人员名册说明](./server/modules/staff/SPEC.md)。

## 架构概览

`client/` 是 React + Vite 前端，`server/` 是 NestJS API 与业务模块，`shared/` 保存前后端同源的时间和预约规则；Drizzle 访问 PostgreSQL，私有图片保存于受控上传目录。三域占用接口保持独立，外部数仓、飞书/Webhook 与直播墙中继均位于核心边界之外。详见 [架构说明](./architecture.md)。

## 环境与准备

- Node.js `22.22.0`（以 [.node-version](./.node-version) 为准），npm `>= 10`；其他 Node 22 版本可能可用，但不声称已验证。
- 本地开发：PostgreSQL 15 或兼容的新版本，并准备 `psql`。
- Docker 路径：支持 Compose v2 的 Docker 环境；Compose 当前使用 PostgreSQL 16。
- 以下命令均在仓库根目录执行。不要把真实 `.env`、数据库备份、日志或上传目录提交到公开仓库。

### 配置本地环境文件

POSIX shell：

```bash
cp .env.example .env
```

PowerShell：

```powershell
Copy-Item .env.example .env
```

`.env.example` 的账号、密码和密钥都是**公开示例，不是生产凭据**。本地开发可使用示例值；生产部署必须替换。完整变量按部署路径见下文与 [运维手册](./docs/OPERATIONS.md)。

## Docker Compose 冷启动

适用于本地体验或已按生产清单加固的部署。先在 `.env` 中设置非示例的 `POSTGRES_PASSWORD`、至少 32 字符的随机 `JWT_SECRET`，以及至少 12 字符的 `INIT_ADMIN_PASSWORD`。Compose 以生产模式运行，公开示例值会被拒绝。

```bash
docker compose up -d --build
docker compose ps
docker compose logs init
```

Compose 会拒绝空配置及已登记的公开 JWT 示例等弱配置，但程序不能识别所有公开示例或弱口令，因此上述三项都必须替换，不能依赖启动校验代替秘密管理。

`init` 是一次性任务，依次执行版本化迁移 `db:migrate:prod` 和幂等种子 `db:seed:prod`；成功后 `app` 才启动。`pg_data` 保存数据库，`upload_data` 保存上传图片。重复执行 seed 会跳过已存在的管理员、角色、资源和示例主播，但不会重置既有管理员密码，也不是通用数据初始化或清理工具。

就绪检查：

```bash
curl --fail http://127.0.0.1:3000/ready
```

Windows 可使用浏览器访问 `http://127.0.0.1:3000/ready`，或在 PowerShell 中执行 `Invoke-RestMethod http://127.0.0.1:3000/ready`。

- 首次登录用户名：`admin`；密码：本次 seed 创建账号时使用的 `INIT_ADMIN_PASSWORD`。
- 示例 `ADMIN_USER_IDS=1000000000000001` 与该 seed 管理员对应。新增管理员账号不会自动获得管理员权限，须由维护者把其系统生成的不可变用户 ID 加入部署白名单。
- seed 还创建示例房间、工位、系统设置和三位明确标记的示例主播；它们不是外部真实业务数据。
- **生产模式会话 Cookie 带 `Secure`。普通 HTTP 只适合接口冒烟；浏览器登录和真实使用必须经 HTTPS 访问。**本地纯 HTTP 浏览器体验请使用下述开发模式，不要把开发模式暴露到公共网络。

停止服务但保留数据：

```bash
docker compose down
```

`docker compose down -v` 会删除数据库和上传卷，是销毁性操作；不要把它作为日常停止、升级或回滚命令。升级、备份和回滚见 [运维手册](./docs/OPERATIONS.md)。

## 本地开发冷启动

### 1. 干净安装依赖

使用锁文件，不以 `npm install` 替代可重复安装：

```bash
npm ci --no-audit --no-fund
```

### 2. 创建专用数据库

以下使用 PostgreSQL 超级用户连接默认管理库，创建独立开发账号与空数据库。密码仅为命令形状示例，请在安全终端中替换；不要把含真实密码的命令写入文档、工单或日志。

```bash
psql -U postgres -d postgres -v ON_ERROR_STOP=1 \
  -c "CREATE ROLE booking_dev LOGIN PASSWORD 'replace-with-a-local-password';" \
  -c "CREATE DATABASE mcn_booking OWNER booking_dev;"
```

PowerShell 中逐条执行：

```powershell
psql -U postgres -d postgres -v ON_ERROR_STOP=1 -c "CREATE ROLE booking_dev LOGIN PASSWORD 'replace-with-a-local-password';"
psql -U postgres -d postgres -v ON_ERROR_STOP=1 -c "CREATE DATABASE mcn_booking OWNER booking_dev;"
```

将 `.env` 的 `DATABASE_URL` 改为该账号和数据库，例如 `postgres://booking_dev:<已替换密码>@localhost:5432/mcn_booking`；含特殊字符的连接串凭据需正确 URL 编码。已存在角色或数据库时不要盲目重跑 `CREATE`，应核对所有权后复用专用开发库。

### 3. 版本化迁移与 seed

```bash
npm run db:migrate
npm run db:seed
```

新部署和升级均使用 `db:migrate`，不以 `db:push` 作为交付迁移链。`db:push` 只用于开发者明确选择的一次性 schema 实验，可能直接改变目标数据库；不得指向共享或生产数据库。`db:generate` 用于根据 schema 变更生成待审核迁移，生成后必须审核 SQL 并随代码交付。

### 4. 启动与停止

```bash
npm run dev
```

- API/后端：`http://localhost:3000`，存活探针 `/healthz`，数据库就绪探针 `/ready`。
- Vite 前端：`http://localhost:5173`，开发代理转发到后端。
- 在启动终端按 `Ctrl+C` 停止前后端。若连接失败，先核对 PostgreSQL 是否运行、`.env` 连接串、角色权限及端口占用；不要在排查时改用生产数据库。

日志默认输出到进程终端；Compose 使用 `docker compose logs app` 等命令查看。`LOG_DIR`、`LOG_REQUEST_BODY` 和 `LOG_RESPONSE_BODY` 虽保留在示例配置中，当前不能据此承诺文件日志落盘；不要开启请求/响应正文记录来排查生产问题，以免扩散个人信息、Cookie 或通知载荷。

## 创建第二名用户并完成预约

1. 管理员登录后进入「管理端 → 数据与系统管理 → 账号管理 → 新增账号」，填写登录名、显示姓名、可选邮箱和 12–128 字符初始密码。系统没有公开注册、邮件/短信找回或账号硬删除入口。
2. 新用户通过 HTTPS（生产）登录。首次成功登录会写入人员名册并授予运营角色；随后可修改自己的密码。管理员可重置密码、停用/启用账号，这些操作及用户改密会撤销旧会话。
3. 如需妆造师、调试师、组长等角色，管理员进入「数据与系统管理 → 基础数据 → 人员与角色」分配。账号创建与名册授权是两步；姓名不是权限依据。
4. 在「基础数据」准备启用的房间/工位，在「主播档案」维护主播及责任运营。本地 CSV 字段为 `sphId / nickname / operatorName / groupName / compositeScore / grade`；先用虚构样例验证导入，再使用获授权的数据。
5. 新运营进入「直播间预约 → 发起预约」，选择主播、房间、日期与未占用时段并确认规则，提交后应在「我的预约」看到记录。评分置换、审批、补录与取消各有独立规则，不要把一次普通预约成功当作全部流程验收。

「系统设置」用于机构名称、模块开关、评分置换、预约窗口及置换时长。关闭妆造/调试模块阻止新建但保留授权范围内的历史处理；关闭直播墙同时限制其页面与数据接口；置换时长不改变普通审批阈值或调试档期优先规则。历史取消、补录和权限预演仍以 [ADR](./docs/adr/) 为准。

## 安全与上传

生产上线前请完整执行 [运维手册的生产清单](./docs/OPERATIONS.md#生产部署清单)。最低要求包括：

- 独立随机 `JWT_SECRET`、数据库口令和初始管理员密码；限制 `.env`、日志与备份访问，并安全轮换泄密凭据。
- HTTPS、精确 `APP_PUBLIC_URL`、默认同源；确需跨域时只在 `CORS_ORIGINS` 填精确 Origin。只有可信反向代理时才设置 `TRUST_PROXY=true`。
- 数据库不对公共网络开放；运行账号与迁移账号分离，运行账号不需要 DDL 权限。Compose 示例为简化单账号部署，不自动完成权限分离。
- 上传仅限登录用户，单文件最大 10 MB，支持 PNG/JPEG/WebP/GIF 内容校验并重编码为 WebP；动图只保留首帧。文件保存在 `UPLOAD_DIR`，通过 `/api/files/:name` 鉴权读取，未绑定预览图仅上传者与管理员可读。它不是匿名图床或任意文档/视频存储。
- 上传含人员与现场图片，仍须控制磁盘、备份和保留周期。多实例部署需在网关增加共享限流，并让所有实例访问一致的持久化文件存储；本地目录不能直接当作共享存储。
- Webhook 仅接受 HTTPS，且主机须列入 `WEBHOOK_ALLOWED_HOSTS`；目标不能解析到内网、回环或链路本地地址，重定向被拒绝。错误日报接收人按 `ADMIN_NOTIFY_OPEN_IDS` 等配置，投递前检查接收范围与内容脱敏。

安全漏洞不要发公开 Issue，请按 [SECURITY](./SECURITY.md) 私密报告。

## 可选集成与未验证限制

| 集成         | 配置与降级                                                                                 | 限制                                                                                                                                            |
| ------------ | ------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| 飞书文本消息 | 配置 `FEISHU_APP_ID` / `FEISHU_APP_SECRET`，并按需设置接收人 `open_id` 映射；留空则关闭    | 需要部署者自建应用、权限和有效接收人；本仓文档不代表已完成真实飞书租户联调，也不提供飞书登录、组织同步或旧内部固定版式排班表同步                |
| 通用 Webhook | 同时设置 `NOTIFICATION_WEBHOOK_URL` 和 `WEBHOOK_ALLOWED_HOSTS`                             | 仅为预约通知出站适配，不提供入站签名校验、通用事件 API 或投递成功保证；需自行验证接收端                                                         |
| 外部主播数仓 | `EXTERNAL_MYSQL_HOST`、用户和数据库等配置齐全后启用 MySQL 协议连接；否则使用本地主播档案   | 表/字段须按实际数据契约配置并授权只读访问。无外部凭据时，流水、时长、自动考勤和榜单等数仓能力不能保证完整；不得把本地档案误认为外部数据联调通过 |
| 直播墙中继   | 独立中继通过浏览器所在机器的 `127.0.0.1` 提供画面；客户端构建变量为 `VITE_LIVE_RELAY_BASE` | 中继不在本仓，跨机看不到画面是设计边界；HTTPS 混合内容与 Private Network Access 必须在目标浏览器实测。展示锁不是安全边界                        |

外部服务失败时必须按界面降级信息排查，不应伪造评分、流水、通知或画面成功。公开文档的静态说明不构成外部联调证据。

## 测试与质量命令

```bash
npm run eslint
npm run stylelint
npm run type:check
npm test -- --runInBand
npm run test:integration
npm run test:e2e-ui:install
npm run test:e2e-ui
npm run check:design-tokens
npm run build:prod
npm audit --omit=dev --audit-level=high
```

真实 PostgreSQL 集成测试会清空测试表，必须设置专用 `TEST_DATABASE_URL` 和显式 `TEST_DB_ALLOW=true`；未配置时会跳过，不能报告为通过。绝不要指向共享或生产数据库。Playwright 默认启动独立 Vite/mock 后端，设置 `E2E_BASE_URL` 才针对已启动应用；测试产物写入标准忽略目录。CI 当前还执行锁文件安装、依赖许可、gitleaks、测试执行数量检查及 Docker 空卷/重启冒烟；具体结果请查看目标提交的 CI，而非沿用历史结论。

## 运维、发布与社区

- [运维手册：配置、迁移、备份、升级和回滚](./docs/OPERATIONS.md)
- [发布流程与候选检查](./docs/RELEASING.md)
- [贡献指南](./CONTRIBUTING.md) · [行为准则](./CODE_OF_CONDUCT.md)
- [安全政策](./SECURITY.md) · [支持入口](./SUPPORT.md) · [维护者](./MAINTAINERS.md)
- [架构概览](./architecture.md) · [领域词汇](./CONTEXT.md) · [变更记录](./CHANGELOG.md)

## 开源协议

项目自身代码采用 [Apache License 2.0](./LICENSE)。第三方组件与素材保留各自许可，详见 [NOTICE](./NOTICE)、[第三方声明](./THIRD_PARTY_NOTICES.md) 和 `licenses/`。当前树与公开仓库基线提交历史均已移除历史 MiSans 字体副本，见 [CHANGELOG](./CHANGELOG.md)。
