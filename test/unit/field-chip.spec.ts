/**
 * FieldChip 类别标签组件验收。
 *
 * 渲染 seam：react-dom/server 静态渲染 + React.createElement（.ts 无 JSX、jest 为
 * node 环境），先例见 async-state-components.spec.ts。
 * 守住三件事：① 家族映射严格等于三档制配方；② 不引入裸色阶类名；③
 * className 覆写经 tailwind-merge 去重生效。
 */
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import {
  FieldChip,
  FAMILY_CLASSES,
  type FieldChipFamily,
} from '@/components/business-ui/field-chip';

const render = (element: React.ReactElement): string =>
  renderToStaticMarkup(element);

describe('FieldChip：三档制配方', () => {
  it('每个家族的类名严格等于 bg-50/80 + border-200 + text-700', () => {
    const families = Object.keys(FAMILY_CLASSES) as FieldChipFamily[];
    expect(families.length).toBeGreaterThan(0);

    for (const family of families) {
      expect(FAMILY_CLASSES[family]).toBe(
        `bg-tone-${family}-50/80 border-tone-${family}-200 text-tone-${family}-700`,
      );
    }
  });

  it('不引入裸色阶类名（令牌纪律）', () => {
    const bare = /\b(?:bg|text|border)-(?:blue|red|amber|green|zinc|indigo|purple|rose|emerald|sky|orange|yellow)-\d{2,3}\b/;
    for (const cls of Object.values(FAMILY_CLASSES)) {
      expect(cls).not.toMatch(bare);
    }
  });

  it('渲染：输出配方类、data-slot 与内容', () => {
    const html = render(
      React.createElement(FieldChip, { family: 'external' }, '外部'),
    );
    expect(html).toContain('data-slot="field-chip"');
    expect(html).toContain(FAMILY_CLASSES.external);
    expect(html).toContain('>外部</span>');
  });

  it('className 覆写：微字号经 tailwind-merge 替换基线 text-xs', () => {
    const html = render(
      React.createElement(
        FieldChip,
        { family: 'ok', className: 'text-[10px] font-semibold' },
        '准时',
      ),
    );
    expect(html).toContain('text-[10px]');
    expect(html).not.toContain('text-xs');
    expect(html).toContain('font-semibold');
  });
});
