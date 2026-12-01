import {
  clipMaintenanceBlockToDate,
  mergeBatchMaintenanceItems,
  splitMaintenanceBlock,
} from '@shared/room-maintenance';

describe('时段管控 — 跨日/跨时段维保精准裁剪 splitMaintenanceBlock', () => {
  it('不重叠的日期或分钟区间 → untouched', () => {
    const block = {
      startDate: '2026-11-26',
      endDate: '2026-11-28',
      startMinute: 600,
      endMinute: 1080,
    };
    expect(splitMaintenanceBlock(block, '2026-11-25', 600, 660)).toEqual({
      overlapped: false,
      remainders: [],
    });
    expect(splitMaintenanceBlock(block, '2026-11-26', 540, 600)).toEqual({
      overlapped: false,
      remainders: [],
    });
  });

  it('单日精确覆盖 → 无残余片段（直接结束原记录）', () => {
    const res = splitMaintenanceBlock(
      {
        startDate: '2026-11-26',
        endDate: '2026-11-26',
        startMinute: 600,
        endMinute: 660,
      },
      '2026-11-26',
      600,
      660,
    );
    expect(res).toEqual({ overlapped: true, remainders: [] });
  });

  it('单日多小时段放开中间 1 小时 → 拆成左右两段', () => {
    const res = splitMaintenanceBlock(
      {
        startDate: '2026-11-26',
        endDate: '2026-11-26',
        startMinute: 540,
        endMinute: 780,
      },
      '2026-11-26',
      600,
      660,
    );
    expect(res.overlapped).toBe(true);
    expect(res.remainders).toEqual([
      {
        startDate: '2026-11-26',
        endDate: '2026-11-26',
        startMinute: 540,
        endMinute: 600,
      },
      {
        startDate: '2026-11-26',
        endDate: '2026-11-26',
        startMinute: 660,
        endMinute: 780,
      },
    ]);
  });

  it('跨多日记录（11-26 09:00 ~ 11-29 18:00）在中间日 11-27 放开 10:00-11:00 → 保留其余全部日期与时段', () => {
    const block = {
      startDate: '2026-11-26',
      endDate: '2026-11-29',
      startMinute: 540,
      endMinute: 1080,
    };
    const res = splitMaintenanceBlock(block, '2026-11-27', 600, 660);
    expect(res.overlapped).toBe(true);
    expect(res.remainders).toEqual([
      {
        startDate: '2026-11-26',
        endDate: '2026-11-26',
        startMinute: 540,
        endMinute: 1440,
      },
      {
        startDate: '2026-11-27',
        endDate: '2026-11-27',
        startMinute: 0,
        endMinute: 600,
      },
      {
        startDate: '2026-11-27',
        endDate: '2026-11-27',
        startMinute: 660,
        endMinute: 1440,
      },
      {
        startDate: '2026-11-28',
        endDate: '2026-11-28',
        startMinute: 0,
        endMinute: 1440,
      },
      {
        startDate: '2026-11-29',
        endDate: '2026-11-29',
        startMinute: 0,
        endMinute: 1080,
      },
    ]);

    // 校验裁剪后的每日本地有效区间精确等价（仅 11-27 少了 600..660）
    const clipUnion = (date: string) =>
      res.remainders
        .map((r) => clipMaintenanceBlockToDate(r, date))
        .filter((x): x is NonNullable<typeof x> => x !== null);
    expect(clipUnion('2026-11-26')).toEqual([{ startMinute: 540, endMinute: 1440 }]);
    expect(clipUnion('2026-11-27')).toEqual([
      { startMinute: 0, endMinute: 600 },
      { startMinute: 660, endMinute: 1440 },
    ]);
    expect(clipUnion('2026-11-28')).toEqual([{ startMinute: 0, endMinute: 1440 }]);
    expect(clipUnion('2026-11-29')).toEqual([{ startMinute: 0, endMinute: 1080 }]);
  });
});

describe('时段管控 — 批量合并 mergeBatchMaintenanceItems', () => {
  it('同房间相邻或重叠小时合并为连续区间，不同房间或不连续段保持独立', () => {
    const merged = mergeBatchMaintenanceItems([
      { roomId: 'r1', startMinute: 600, endMinute: 660 },
      { roomId: 'r1', startMinute: 540, endMinute: 600 },
      { roomId: 'r1', startMinute: 780, endMinute: 840 },
      { roomId: 'r2', startMinute: 540, endMinute: 600 },
    ]);
    expect(merged).toEqual([
      { roomId: 'r1', startMinute: 540, endMinute: 660 },
      { roomId: 'r1', startMinute: 780, endMinute: 840 },
      { roomId: 'r2', startMinute: 540, endMinute: 600 },
    ]);
  });
});
