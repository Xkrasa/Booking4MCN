/**
 * DataTable 组件验收。
 *
 * 渲染 seam：react-dom/server 静态渲染 + React.createElement（.ts 无 JSX、jest 为
 * node 环境），先例 async-state-components.spec.ts；本文件因此被排除出
 * tsconfig.test.json 的 typecheck（仓库既有约定，见该文件 exclude 列表）。
 * 只断言外部行为：表头/行/单元格渲染、数字列规格、三态插槽切换；
 * 不断言内部实现。
 */
// error-state 导入了 @/lib/logger，此处 mock 保持单测隔离。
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

import { DataTable, type DataTableColumn } from '@/components/business-ui/data-table';

interface Row {
  id: string;
  name: string;
  amount: number;
}

const rows: Row[] = [
  { id: 'r1', name: '甲', amount: 1234.5 },
  { id: 'r2', name: '乙', amount: 0 },
];

const columns: DataTableColumn<Row>[] = [
  { key: 'name', header: '名称' },
  { key: 'amount', header: '金额', align: 'right' },
];

const render = (element: React.ReactElement): string =>
  renderToStaticMarkup(element);

const base = {
  columns,
  data: rows,
  rowKey: (row: Row) => row.id,
};

const count = (html: string, marker: string): number =>
  (html.match(new RegExp(marker, 'g')) ?? []).length;

describe('DataTable：数据渲染', () => {
  it('渲染表头与数据行，缺省取 row[key]，空值显示 —', () => {
    const html = render(React.createElement(DataTable, base));
    expect(html).toContain('>名称</th>');
    expect(html).toContain('>金额</th>');
    // 表头行 + 2 数据行
    expect(count(html, 'data-slot="table-row"')).toBe(3);
    expect(html).toContain('>甲</td>');
    expect(html).toContain('>1234.5</td>');
    expect(html).toContain('>0</td>');
  });

  it('cell 渲染器优先于缺省取值', () => {
    const cols: DataTableColumn<Row>[] = [
      { key: 'name', header: '名称', cell: (row) => `#${row.name}` },
    ];
    const html = render(
      React.createElement(DataTable, { ...base, columns: cols, data: [rows[0]!] }),
    );
    expect(html).toContain('>#甲</td>');
  });

  it('表头使用 12px 常规标签样式，不使用 uppercase 或 tracking-wider', () => {
    const html = render(React.createElement(DataTable, base));
    const ths = html.match(/<th[\s>][^>]*>/g) ?? [];
    expect(ths.length).toBeGreaterThan(0);
    for (const th of ths) {
      expect(th).toContain('text-xs');
      expect(th).not.toContain('uppercase');
      expect(th).not.toContain('tracking-wider');
    }
  });

  it('右对齐列：td 带 text-right + font-sans + tabular-nums', () => {
    const html = render(React.createElement(DataTable, base));
    const tds = html.match(/<td[^>]*>/g) ?? [];
    const amountTd = tds.find((td) => td.includes('text-right'));
    expect(amountTd).toBeDefined();
    expect(amountTd).toContain('font-sans');
    expect(amountTd).toContain('tabular-nums');
    expect(amountTd).not.toContain('font-mono');
  });

  it('行规格：发丝线与 hover 走语义令牌', () => {
    const html = render(React.createElement(DataTable, base));
    expect(html).toContain('border-border/60');
    expect(html).toContain('hover:bg-muted/40');
  });

  it('rowDetail：在行下方渲染通栏明细行（colSpan=列数，bg-muted/20）', () => {
    const html = render(
      React.createElement(DataTable, {
        ...base,
        rowDetail: (row: Row) =>
          row.id === 'r1' ? `明细：${row.name}` : null,
      }),
    );
    expect(html).toContain('明细：甲');
    expect(html).not.toContain('明细：乙');
    // React 19 的 renderToStaticMarkup 会保留 colSpan 的驼峰 casing
    const detailTds = (html.match(/col[sS]pan="2"/g) ?? []).length;
    expect(detailTds).toBe(1);
  });
});

describe('DataTable：三态插槽', () => {
  it('isLoading → table 骨架，不渲染真实表格', () => {
    const html = render(
      React.createElement(DataTable, { ...base, isLoading: true, loadingRows: 3 }),
    );
    expect(html).toContain('data-slot="loading-state"');
    expect(html).toContain('aria-busy="true"');
    expect(html).not.toContain('data-slot="table-body"');
  });

  it('空数据 → EmptyState（可配文案）', () => {
    const html = render(
      React.createElement(DataTable, {
        ...base,
        data: [],
        emptyTitle: '暂无封禁记录',
      }),
    );
    expect(html).toContain('data-slot="empty-state"');
    expect(html).toContain('暂无封禁记录');
  });

  it('error → ErrorState（role=alert + 重试按钮 + 错误详情透传）', () => {
    const html = render(
      React.createElement(DataTable, {
        ...base,
        error: new Error('boom'),
        onRetry: () => {},
      }),
    );
    expect(html).toContain('data-slot="error-state"');
    expect(html).toContain('role="alert"');
    expect(html).toContain('>重试</button>');
    expect(html).toContain('boom');
  });
});
