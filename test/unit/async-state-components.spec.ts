/**
 * 异步状态三组件 + 统一外壳的组件级验收。
 *
 * 补的是当时那条验收要求的缺口——「三组件有 Storybook 等价的独立可渲染验收页或单测
 * （至少覆盖三态各自的渲染）」，此前只有页面级手工用例。
 *
 * 为什么走 `react-dom/server` 而不是 @testing-library/react：
 * 本仓库的 jest 是 `testEnvironment: "node"`，未引入 jsdom。这四个组件都是纯展示组件，
 * 静态渲染成 HTML 后做结构断言即可覆盖「各自的渲染」，无需为此新增运行时依赖。
 *
 * 为什么用 React.createElement 而不是 JSX：
 * jest 的 testMatch 是 `*.spec.ts`，而 `.ts` 文件不允许 JSX 语法。
 */
// 命名空间导入而非默认导入：jest 侧 ts-jest 的 esModuleInterop 未开启，
// `import React from 'react'` 在 CJS 下取不到 default。
// `@/components/states` 的 error-state 导入了 `@/lib/logger`，mock 后可直接断言日志输出。
// mock 前缀变量可穿透 jest.mock 的 hoisting，便于用例直接断言。
const mockLogger = {
  log: jest.fn(),
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn(),
  debug: jest.fn(),
};
jest.mock('@/lib/logger', () => ({ logger: mockLogger }));

import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { fake } from '../helpers/test-doubles';
import {
  LoadingState,
  EmptyState,
  ErrorState,
  AsyncPanelShell,
} from '@/components/states';

const noop = (): void => {};

const render = (element: React.ReactElement): string =>
  renderToStaticMarkup(element);

const countSkeletons = (html: string): number =>
  (html.match(/data-slot="skeleton"/g) ?? []).length;

describe('LoadingState（四个变体：table / list / card / grid）', () => {
  it('table 变体：骨架数量 = 表头 columns + rows × columns', () => {
    const html = render(
      React.createElement(LoadingState, { variant: 'table', rows: 3, columns: 2 }),
    );
    expect(html).toContain('data-slot="loading-state"');
    expect(html).toContain('aria-busy="true"');
    expect(html).toContain('aria-label="加载中"');
    // 2 列表头 + 3 行 × 2 列
    expect(countSkeletons(html)).toBe(8);
  });

  it('list 变体：每行渲染两行文案 + 尾部徽标（无多余头像圆点）', () => {
    const html = render(
      React.createElement(LoadingState, { variant: 'list', rows: 2 }),
    );
    // 每行 3 个骨架
    expect(countSkeletons(html)).toBe(6);
    expect(html).not.toContain('rounded-full');
  });

  it('grid 变体：骨架数量 = rows × columns', () => {
    const html = render(
      React.createElement(LoadingState, { variant: 'grid', rows: 4, columns: 7 }),
    );
    expect(countSkeletons(html)).toBe(28);
  });

  it('骨架形状对齐布局，不引入通用 spinner', () => {
    const html = render(
      React.createElement(LoadingState, { variant: 'card', rows: 1 }),
    );
    expect(countSkeletons(html)).toBe(5);
    expect(html).not.toContain('animate-spin');
  });
});

describe('EmptyState', () => {
  it('渲染标题与描述，并打通 ui/empty 的接入路径', () => {
    const html = render(
      React.createElement(EmptyState, {
        title: '暂无待审批预约',
        description: '系统排班运行平稳',
      }),
    );
    expect(html).toContain('data-slot="empty-state"');
    expect(html).toContain('data-slot="empty-title"');
    expect(html).toContain('data-slot="empty-description"');
    expect(html).toContain('暂无待审批预约');
    expect(html).toContain('系统排班运行平稳');
  });

  it('action 插槽可传任意节点', () => {
    const html = render(
      React.createElement(EmptyState, {
        title: '暂无排班数据',
        action: React.createElement(
          'button',
          { type: 'button' },
          '选择直播间',
        ),
      }),
    );
    expect(html).toContain('data-slot="empty-content"');
    expect(html).toContain('选择直播间');
  });

  it('未传可选字段时不渲染对应的空节点', () => {
    const html = render(React.createElement(EmptyState, { title: '暂无数据' }));
    expect(html).not.toContain('data-slot="empty-content"');
    expect(html).not.toContain('data-slot="empty-icon"');
  });
});

describe('ErrorState', () => {
  it('渲染标题、描述与可用的重试按钮', () => {
    const html = render(React.createElement(ErrorState, { onRetry: noop }));
    expect(html).toContain('data-slot="error-state"');
    expect(html).toContain('role="alert"');
    expect(html).toContain('数据加载失败');
    expect(html).toContain('重试');
    // 有回调时按钮不禁用，且不带降级标记
    expect(html).not.toContain('disabled=""');
    expect(html).not.toContain('data-retry-unavailable');
  });

  it('未传 onRetry 时不得静默降级为纯文案', () => {
    mockLogger.error.mockClear();
    const html = render(
      React.createElement(ErrorState, {
        onRetry: undefined as unknown as () => void,
      }),
    );
    // 不是「只有文案」：按钮仍在，但明确不可点，并带可断言的降级标记
    expect(html).toContain('重试');
    expect(html).toContain('disabled=""');
    expect(html).toContain('data-retry-unavailable="true"');
    // 同时留下开发期可见的信号（实现已从 console.error 收敛为规范要求的 logger）
    expect(mockLogger.error).toHaveBeenCalled();
  });
});

describe('AsyncPanelShell（三态塞进外壳，面板本体不重复写）', () => {
  const body: React.ReactNode = React.createElement('p', null, '面板正文');

  const renderShell = (
    over: Record<string, unknown>,
  ): string =>
    renderToStaticMarkup(
      React.createElement(AsyncPanelShell, fake({
        isLoading: false,
        isError: false,
        onRetry: noop,
        isEmpty: false,
        children: body,
        ...over,
      })),
    );

  it('loading 优先：渲染骨架，不渲染正文', () => {
    const html = renderShell({ isLoading: true });
    expect(html).toContain('data-slot="loading-state"');
    expect(html).not.toContain('面板正文');
  });

  it('error：渲染可重试的错误态，不渲染正文', () => {
    const html = renderShell({ isError: true });
    expect(html).toContain('data-slot="error-state"');
    expect(html).not.toContain('disabled=""');
    expect(html).not.toContain('面板正文');
  });

  it('empty：渲染空态并把标题透传下去', () => {
    const html = renderShell({
      isEmpty: true,
      emptyTitle: '暂无冲突日志',
      emptyDescription: '系统排班运行平稳',
    });
    expect(html).toContain('data-slot="empty-state"');
    expect(html).toContain('暂无冲突日志');
    expect(html).toContain('系统排班运行平稳');
    expect(html).not.toContain('面板正文');
  });

  it('就绪：原样渲染 children，不额外包一层 DOM', () => {
    // 这一条是外壳能被面板采用的前提：面板容器上的 space-y-* 依赖直接子元素，
    // 外壳若多包一层 div，所有面板的间距都会失效。
    expect(renderShell({})).toBe('<p>面板正文</p>');
  });
});
