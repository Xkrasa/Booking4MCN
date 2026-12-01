# 贡献指南

感谢参与 MCN Booking Base。提交前请阅读 [行为准则](./CODE_OF_CONDUCT.md)、[README](./README.md) 和 [架构概览](./architecture.md)。安全漏洞不要通过公开 Issue/PR 报告，请走 [安全政策](./SECURITY.md)。

## 开始之前

- 普通缺陷、功能建议与文档问题使用 GitHub Issues，并提供复现步骤、期望/实际结果、版本和脱敏日志。
- 不确定设计方向时先讨论，尤其是权限、数据库迁移、通知、上传、预约窗口、置换、取消和考勤规则。
- 不提交真实人员/组织信息、业务数据、内部地址、`.env`、凭据、备份或私有上传图片。截图和夹具一律使用可识别的虚构数据。
- 不擅自修改 Git 历史、发布 tag、历史字体副本或第三方许可；这些需要维护者单独决定。

## 本地环境

按 [README 本地开发冷启动](./README.md#本地开发冷启动) 使用 Node.js `22.22.0`、锁文件安装、专用 PostgreSQL 数据库、版本化迁移和 seed。不要把他人的数据库或生产环境作为开发/测试目标。

基本流程：

1. 新建聚焦的工作分支，保持改动最小，避免无关格式化与重写。
2. 遵循现有 TypeScript、React/NestJS、设计令牌与模块边界，不为小改动建立平行架构。
3. 阅读相关 `SPEC.md`、`CONTEXT.md` 和 `docs/adr/`。角色绑定不可变用户 ID；管理员来自部署白名单；三域占用接缝保持独立。
4. 为缺陷添加回归测试，为行为变更添加最合适层级的测试。不要通过删除断言、放宽权限或跳过集成测试获得绿灯。
5. 更新受影响的 README、运维/发布文档、CHANGELOG（Unreleased）、ADR 或模块说明。文档中的“通过”必须有当次命令和结果支持。
6. 自审 diff 与公开仓库卫生，确保无秘密、内部残留、测试垃圾和悬空链接。

## 验证

按改动范围运行：

```bash
npm run eslint
npm run stylelint
npm run type:check
npm test -- --runInBand
npm run check:design-tokens
npm run build:prod
```

前端样式还需检查设计规范；数据库/冷启动改动需验证空库迁移、幂等 seed、Compose 空卷启动和重启；浏览器行为需运行 Playwright。

真实数据库集成测试会清表，只能在专用测试库设置：

```text
TEST_DATABASE_URL=postgres://<专用测试账号>@localhost:5432/<专用测试库>
TEST_DB_ALLOW=true
npm run test:integration
```

未设置安全闸门时测试会跳过。跳过不等于通过；PR 中必须明确写出实际执行的命令、环境和结果。Playwright 首次使用先执行 `npm run test:e2e-ui:install`，然后 `npm run test:e2e-ui`。

## Pull Request 要求

- 说明问题、方案、范围和有意不做的部分；关联 Issue。
- 列出测试证据，标注未执行的 Docker、Windows/Unix、真实数据库、浏览器或外部服务场景。
- 数据迁移需说明向前/向后兼容、备份与恢复路径；不得默认宣称可无损回滚。
- UI 变更提供不含真实业务数据的截图或录屏；第三方素材需先确认许可并更新 `THIRD_PARTY_NOTICES.md`。
- 保持 CI 所要求的检查可重现，不在 PR 中伪造 CI 链接或验收结论。
- 审查者关注正确性、安全、兼容性、测试和文档，不要求贡献者公开个人信息。

提交代码即表示你有权提交该内容，并同意按项目 [Apache License 2.0](./LICENSE) 提供；第三方代码和素材仍遵守其原始许可与声明要求。
