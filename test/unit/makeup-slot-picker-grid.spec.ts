/**
 * 共享妆造档位网格组件验收（Ticket 03 / E-06 收口）。
 *
 * 渲染 seam：react-dom/server 静态渲染 + React.createElement（.ts 无 JSX），
 * 覆盖 5 档卡片的状态呈现、6px 倒角（rounded-md）、禁用态与推荐标记。
 */
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import {
  MakeupSlotPickerGrid,
  type MakeupSlotItemState,
} from '@/components/schedule/MakeupSlotPickerGrid';

const render = (element: React.ReactElement): string =>
  renderToStaticMarkup(element);

const sampleSlots: MakeupSlotItemState[] = [
  {
    slotIndex: 1,
    slotName: '第1档 10:00-11:30',
    selected: false,
    disabled: false,
    recommended: true,
    availableLabel: '空闲可选',
  },
  {
    slotIndex: 2,
    slotName: '第2档 12:00-13:30',
    selected: true,
    disabled: false,
    availableLabel: '空闲可选',
  },
  {
    slotIndex: 3,
    slotName: '第3档 14:00-15:30',
    selected: false,
    disabled: true,
    occupant: {
      summary: '已约 · 小桃',
    },
  },
  {
    slotIndex: 4,
    slotName: '第4档 16:00-17:30',
    selected: false,
    disabled: true,
    maintenance: {
      label: '设备检修',
      reason: '补光灯更换',
    },
  },
  {
    slotIndex: 5,
    slotName: '第5档 18:00-19:30',
    selected: false,
    disabled: true,
    outOfWindow: true,
  },
];

describe('MakeupSlotPickerGrid：共享妆造档位网格', () => {
  it('统一渲染 5 个档位、6px 倒角（rounded-md）与推荐标记，不含 rounded-lg 膨胀倒角', () => {
    const html = render(
      React.createElement(MakeupSlotPickerGrid, {
        slots: sampleSlots,
        onSelect: () => {},
        columnsClassName: 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2',
      }),
    );

    expect(html).toContain('data-slot="makeup-slot-picker-grid"');
    expect(html).toContain('lg:grid-cols-3');
    expect(html).toContain('rounded-md');
    expect(html).not.toContain('rounded-lg');
    expect(html).toContain('第1档 10:00-11:30');
    expect(html).toContain('推荐');
    expect(html).toContain('空闲可选');
    expect(html).toContain('已约 · 小桃');
    expect(html).toContain('maintenance-stripes');
    expect(html).toContain('维保中');
    expect(html).toContain('开播前 2 小时外');
    expect(html).toContain('disabled=""');
  });

  it('selected + occupant 时保留琥珀占用底色与选中环而非隐去冲突提醒', () => {
    const html = render(
      React.createElement(MakeupSlotPickerGrid, {
        slots: [
          {
            slotIndex: 1,
            slotName: '第1档',
            selected: true,
            disabled: false,
            occupant: { summary: '妆造师：小美' },
          },
        ],
        onSelect: () => {},
      }),
    );

    expect(html).toContain('bg-tone-attention-50');
    expect(html).toContain('ring-2');
    expect(html).toContain('妆造师：小美');
  });

  it('loading=true 时输出骨架屏并标注 aria-busy', () => {
    const html = render(
      React.createElement(MakeupSlotPickerGrid, {
        slots: [],
        loading: true,
        onSelect: () => {},
      }),
    );

    expect(html).toContain('aria-busy="true"');
    expect(html).toContain('rounded-md');
  });
});
