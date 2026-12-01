# 第三方声明

本项目自身代码采用 [Apache License 2.0](./LICENSE)。该许可不替代第三方组件与素材各自的许可条件；再分发时应同时保留以下声明。

## shadcn/ui

- **上游**：<https://github.com/shadcn-ui/ui>
- **许可**：MIT License
- **版权**：Copyright (c) 2023 shadcn
- **使用位置**：`client/src/components/ui` 中的 shadcn/ui 标准及派生组件，以及 `client/src/lib/utils.ts`、`client/src/hooks/use-mobile.ts` 中的辅助代码。
- **本地修改**：上述组件和辅助代码由 shadcn/ui 生成或以其实现为基础，并包含项目设计令牌、交互、样式及行为适配等本地修改。
- **完整许可文本**：[licenses/shadcn-ui-MIT.txt](./licenses/shadcn-ui-MIT.txt)

## JetBrains Mono

- **上游**：<https://github.com/JetBrains/JetBrainsMono>
- **许可**：SIL Open Font License 1.1
- **版权**：Copyright 2020 The JetBrains Mono Project Authors
- **使用位置**：`docs/architecture.html` 和 `docs/booking-flow.html` 内嵌的 WOFF2 子集，来自 Google Fonts service revision v24。
- **本地修改**：按文档查看与导出需要保留固定字体的 Base64 子集，未改变字体软件的许可。
- **完整许可文本**：两份 HTML 的 `archify-fonts` 样式块均保留版权、许可全文和子集校验信息。

## Lucide

- **上游**：<https://github.com/lucide-icons/lucide>
- **许可**：ISC License；派生自 Feather 的部分同时适用 MIT License。
- **版权**：Lucide Contributors 2025；Feather 部分 Copyright (c) 2013-2023 Cole Bemis。
- **版本**：`lucide-react` 0.554.0。
- **使用位置**：项目通过 `lucide-react` 依赖使用图标；`client/src/components/ui/icons` 保留既有文件类型图标的导出名，`client/src/components/business-ui/user-profile/error-image.tsx` 和 `client/src/components/business-ui/department-select/icon-department.tsx` 保留既有业务组件接口，均委托给 Lucide 图形。
- **本地修改**：仅保留兼容性包装与项目语义样式，不含此前来源无法确认的内嵌 SVG 路径或 Figma 导出内容。
- **完整许可文本**：[licenses/lucide-ISC-and-MIT.txt](./licenses/lucide-ISC-and-MIT.txt)

## 项目原创图形

`client/public/favicon.svg` 是本项目制作的日历勾选标记，不包含第三方平台标识，随项目代码采用 Apache License 2.0。
