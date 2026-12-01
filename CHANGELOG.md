# Changelog

本项目采用 [Semantic Versioning](https://semver.org/lang/zh-CN/)，变更分类参考 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)。发布规则见 [发布流程](./docs/RELEASING.md)。

## Unreleased

### Added

- 增加版本化 PostgreSQL 迁移、编译后的迁移/seed 入口和 Compose 一次性初始化任务；应用重启不执行 schema push。
- 增加本地账号创建、启停、管理员重置密码和用户改密入口，并通过会话版本撤销旧会话。
- 增加私有图片内容校验、鉴权读取、Webhook 目标限制、系统设置后端约束和公开发布治理文档草稿。
- 增加贡献、行为准则、安全、支持、维护者、Issue/PR 模板，以及迁移、备份、升级、回滚和发布候选检查说明。

### Changed

- 本地与生产部署统一使用 `.env` 配置；生产拒绝公开弱 JWT 密钥和初始密码，Compose 默认不公开 PostgreSQL 端口。
- 上传图片重编码为 WebP，生产会话 Cookie 使用 Secure/HttpOnly/SameSite=Lax；生产浏览器登录要求 HTTPS。
- README 改用锁文件干净安装和 `db:migrate` 冷启动，明确本地档案、外部飞书/数仓和直播墙中继的能力边界。
- `package.json` 当前标识为 `0.2.0`；此 Unreleased 草稿不表示 `0.2.0` 已作为正式发布验收通过。

### Fixed

- 修复私有图片的 24 小时配额查询和过期临时图片清理：原生 SQL 的时间条件使用 ISO 字符串参数，避免 postgres.js 拒绝 `Date` 参数导致上传返回 500。

### Removed

- 移除 MiSans 字体副本及加载引用，界面改用系统中文字体，避免在仓库中继续再分发相关字体文件。
- 将来源无法确认的文件类型、用户加载失败和部门图标替换为 Lucide 图标，并将平台风格 favicon 替换为项目原创预约标记。
- 移除面向旧内部固定版式电子表格的排班同步实现；保留可选飞书文本消息和通用 Webhook 通知。PostgreSQL 仍是排班唯一事实来源。

### Verification status

- 2026-12-01 本地检查：147 suites / 1396 tests、66 项 Playwright mock 回归、Windows 和 Ubuntu 24.04 WSL 的严格安装/空库迁移/重复 seed/生产构建及多角色持久化冒烟通过。详见 [发布候选验证记录](./docs/RELEASING.md#2026-12-01-发布候选验证记录)。
- 生产依赖许可（192 项）与官方 npm 审计（0 vulnerabilities）通过；真实 PostgreSQL 集成套件 5 suites / 12 tests 通过；本地自签 HTTPS Chromium 会话与 `pg_dump` / `pg_restore` 恢复演练通过。
- 远端 CI 与容器验证以 GitHub Actions 工作流（`quality`、`integration`、`playwright`、`docker-smoke`）目标提交运行结果为准。
- 真实飞书租户、外部数仓和独立直播墙中继的联调不由本文声称完成；未执行场景保持“未验证”。

### Maintainer action

- 已启用 GitHub Private Vulnerability Reporting 作为私密安全报告通道，并在 [SECURITY](./SECURITY.md) 与 [MAINTAINERS](./MAINTAINERS.md) 登记维护者 `@Xkrasa`（不公开个人邮箱，不承诺固定 SLA）。
- 维护者已重建干净的公开仓库基线提交历史，从当前树与公开 Git 历史中一并清除了旧提交里的 MiSans 字体副本。
- 真实飞书租户、外部数仓、独立直播墙中继以及第三方公网 HTTPS 反向代理部署，由各使用方按自身环境自行配置与验证。
