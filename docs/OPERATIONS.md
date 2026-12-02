# 运维手册

本文描述当前仓库提供的部署入口与建议操作流程。它是操作指引，不是已在所有环境通过验收的声明；执行结果应记录在目标版本的 CI 或发布说明中。首先从 [README 快速开始](../README.md) 完成本地或 Compose 初始化。

## 配置约定

- 服务、迁移与 seed 从同一 `.env`/容器环境读取数据库和初始化配置；修改后需重新执行对应命令或重建容器环境。
- `DATABASE_URL` 指向 PostgreSQL。生产必须显式配置，不能使用开发默认连接串。
- `JWT_SECRET` 至少 32 字符且不能是公开示例；`INIT_ADMIN_PASSWORD` 至少 12 字符。生产缺失或命中公开默认值时启动/seed 应失败。
- `UPLOAD_DIR` 是私有图片根目录，Compose 固定使用 `/app/uploads` 并挂载 `upload_data`。数据库备份不包含图片字节。
- `APP_PUBLIC_URL` 用于通知跳转，应与用户实际 HTTPS 地址一致。
- `PORT`（或 `SERVER_PORT`）默认为 `3000`；Compose 宿主端口由 `APP_PORT` 控制。
- `DB_POOL_MAX` 为 1–100；`CORS_ORIGINS` 只接受逗号分隔的精确 HTTP(S) Origin，不接受 `*`。
- `TRUST_PROXY=true` 仅用于可信的一层反向代理，否则客户端 IP 与限流判断可能被误导。
- `ALLOW_INSECURE_HTTP_COOKIE`：生产环境默认关闭（会话 Cookie 强制 `Secure=true`）；仅在受信任局域网 IP 或本机 Docker 纯 HTTP 试用场景下可显式设为 `true`，切勿用于公网生产环境。
- 管理员来自 `ADMIN_USER_IDS`，其他业务角色来自人员名册。`ADMIN_NOTIFY_OPEN_IDS`、`REPLACEMENT_ALERT_RECEIVERS` 等通知接收配置不改变授权。

完整可选集成变量见 [.env.example](../.env.example) 和 [README 集成限制](../README.md#可选集成与未验证限制)。旧版姓名角色变量只作兼容入口，新部署应使用不可变用户 ID 名册授权。

## 迁移纪律

`drizzle/` 中按编号的 SQL 是交付给新部署和升级的权威迁移链：

- `npm run db:migrate`：通过 `tsx scripts/migrate.ts` 执行源码工作树迁移。
- `npm run db:migrate:prod`：执行构建产物 `dist/scripts/migrate.js`，供生产镜像使用。
- `npm run db:generate`：schema 变更后生成新迁移；审核 SQL、数据兼容性和锁影响后再交付。
- `npm run db:push`：仅开发实验便利命令，不是升级或应用启动步骤，禁止用于共享/生产数据库。
- `npm run db:seed` / `npm run db:seed:prod`：迁移完成后执行幂等基础 seed。seed 不替代后续业务数据迁移，也不会用新环境变量重置已有管理员密码。

迁移账号需要 DDL 权限；运行账号只需业务所需的 DQL/DML 权限。Compose 为方便冷启动使用同一数据库账号，生产应自行拆分，且不要让多个应用实例并发执行迁移。升级时由一个受控初始化任务执行迁移，应用实例仅运行服务。

当前没有自动 down migration、自动恢复或经过所有版本组合验证的回滚脚本。不得把恢复备份描述为无损回滚：恢复到旧备份会丢失备份之后写入的数据，必须与业务负责人确认恢复点。

## 备份

至少同时备份 PostgreSQL 和上传目录，并记录应用版本、数据库版本、迁移版本、备份开始/结束时间与配置版本。秘密应存入受控秘密管理系统，不要把 `.env` 明文附进公共发布物。

### PostgreSQL 逻辑备份

在停止写入的维护窗口执行一致性备份；不能停写时，应采用经演练的 PostgreSQL PITR/物理备份方案，而非假设独立文件复制与逻辑导出天然一致。以下命令从**当前备份进程的环境**读取 `DATABASE_URL`；只把连接串写在 `.env` 不会自动导出到交互 shell，须先由秘密管理工具或安全的环境注入方式设置。

```bash
pg_dump --dbname="$DATABASE_URL" --format=custom --file="booking-before-upgrade.dump"
```

PowerShell：

```powershell
pg_dump --dbname=$env:DATABASE_URL --format=custom --file="booking-before-upgrade.dump"
```

若 `DATABASE_URL` 含密码，进程列表和 shell 历史可能泄露它；生产建议使用受保护的 `.pgpass`、秘密注入或 `PGPASSFILE`，并限制备份文件权限。只把连接串交给受信任的备份 operator，不要把输出粘贴到公开工单。

Compose 简化备份示例：

```bash
docker compose exec -T postgres sh -c 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc' > booking-before-upgrade.dump
```

### 上传目录

Compose 卷可先在维护窗口停止 `app`，再用 `docker compose cp` 复制到**仓库外的受控绝对路径**（Windows PowerShell 与 POSIX 均可使用同一 Compose 命令）：

```bash
docker compose stop app
docker compose cp app:/app/uploads/. /absolute/path/outside-repository/uploads-backup
docker compose start app
```

目标目录应提前创建并限制访问权限；确认复制后的文件数量、大小与抽样图片可读。该方式不假设容器包含 `tar`，也不要求把宿主目录挂载进容器。恢复时先停止应用并保留现场，再将对应恢复点的图片复制到独立卷/目录，避免新旧文件混用。

非 Docker 部署可对 `UPLOAD_DIR` 做文件系统快照或归档，但要与数据库恢复点对应。恢复演练至少检查数据库行可读、管理员可登录、既有业务图片可按权限下载；仅看到备份文件存在不算恢复验证。

## 升级

1. 阅读目标版本的 `CHANGELOG` 和发布说明，确认 breaking changes、迁移和外部依赖变化。仅升级到有明确版本标识的代码/镜像，不以浮动目录或未知构建作为回滚基线。
2. 在预生产使用生产数据副本演练；记录当前版本、迁移链和上传存储状态，执行上面的数据库与上传备份并验证可读取。
3. 安排维护窗口，停止新写入。Compose 可执行 `docker compose stop app`，保留 PostgreSQL 给迁移任务使用。
4. 更新到目标版本后，只运行一次迁移与 seed：Compose 使用 `docker compose up -d --build`，由 `init` 完成后启动 `app`；源码生产构建先 `npm ci --no-audit --no-fund && npm run build:prod`，再以迁移账号执行 `npm run db:migrate:prod`、按需执行 `npm run db:seed:prod`，最后以受限运行账号执行 `npm start`。
5. 检查 `/healthz` 与 `/ready`、初始化日志、管理员和普通用户登录、只读历史记录及关键预约流程。生产浏览器验证必须走 HTTPS。
6. 验证通过后恢复流量并持续观察错误日志、通知死信与磁盘。若失败，不要反复运行实验性 `db:push` 或删除卷。

seed 是幂等初始化而非每次升级的必跑数据迁移；只有发布说明明确要求时才在升级中执行。应用容器重启本身不运行迁移或 seed。

## 回滚与恢复

先区分两类回滚：

- **应用代码回滚且 schema 保持向前兼容**：停止新版本，恢复旧版本镜像/构建，用原运行配置启动并做只读与关键流程检查。只有目标版本发布说明明确确认 schema 兼容时才可采用。
- **需要撤销 schema 或已发生不兼容写入**：停止所有应用写入，在维护者批准的恢复点新建/清空专用恢复数据库，再恢复备份。不要让新旧实例同时写入同一库。

PostgreSQL custom dump 恢复示例（会覆盖目标对象，必须先核实目标数据库）：

```bash
pg_restore --dbname="$RESTORE_DATABASE_URL" --clean --if-exists --no-owner --single-transaction booking-before-upgrade.dump
```

建议优先恢复到新建数据库，验证后再切换应用连接，而不是直接清理原库。上传归档也须恢复到与数据库对应的独立目录/卷并核对文件所有权，避免新旧图片混用。最后切换旧版本应用、检查 `/ready` 与业务图片访问，并记录恢复点和备份后丢失的数据范围。

**不要用 `docker compose down -v` 回滚。**它会删除持久卷。当前仓库不承诺自动逆向迁移、零停机升级或零数据丢失恢复；这些能力需要针对具体版本单独设计和演练。

## 运行检查与故障排查

- `GET /healthz`：只表示进程存活。
- `GET /ready`：数据库查询成功才返回 200，否则 503。
- Compose：`docker compose ps`、`docker compose logs init`、`docker compose logs app`。
- 本地：先核对 Node 精确版本、PostgreSQL 数据库/角色、`DATABASE_URL`、端口和迁移是否完成。
- 管理员 403：核对登录账号对应的不可变 `userId` 是否在 `ADMIN_USER_IDS`；新建账号或修改显示名不会自动授权。
- 生产 HTTP 登录后无会话：生产模式默认下发 `Secure` Cookie，普通 `http://` 访问会被浏览器静默丢弃。公网部署请接入 HTTPS 反向代理；若仅在受信任局域网或本机 Docker 做纯 HTTP 试用，可在 `.env` 中显式设置 `ALLOW_INSECURE_HTTP_COOKIE=true` 后重启容器（切勿在公网开启）。
- 图片 403：图片不是公共资源；核对上传者、关联业务对象与当前角色。图片丢失时同时检查上传卷和数据库元数据。
- 外部数仓不可用：本地主播档案仍可用于档案筛选，但流水、时长、榜单和自动考勤等外部数据能力会降级；不得手工填造“联调成功”。
- 通知失败：检查飞书凭据/接收人或 Webhook HTTPS 与主机白名单，不在公开日志中粘贴 token、Cookie、`open_id` 或完整载荷。

## 生产部署清单

- [ ] 使用明确的应用版本与经过审核的迁移，记录验证证据。
- [ ] 随机且独立的数据库口令、JWT 密钥、初始管理员密码；秘密不进入仓库、镜像或公开日志。
- [ ] HTTPS 与正确 `APP_PUBLIC_URL`；生产 Cookie 为 Secure/HttpOnly/SameSite=Lax。
- [ ] 默认同源；跨域只配置必要精确 Origin，代理信任范围最小化。
- [ ] PostgreSQL 仅对必要内网开放，迁移与运行账号权限分离，备份加密并定期恢复演练。
- [ ] 上传卷持久化、容量与保留策略明确；多实例共享存储和网关共享限流已设计。
- [ ] Webhook 使用 HTTPS 与目标白名单；飞书/日报接收人经过授权，错误与载荷脱敏。
- [ ] 初始管理员白名单与 seed 用户 ID 一致，首登后更换初始密码并建立第二账号/角色流程。
- [ ] 外部飞书、数仓和直播墙中继分别记录实际验证结果，未联调项明确标为未验证。
- [ ] 监控 `/healthz`、`/ready`、磁盘、错误日志和通知失败；停止、升级与恢复流程已演练。
