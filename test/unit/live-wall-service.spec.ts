import { LiveWallService } from '@server/modules/live-wall/live-wall.service';
import { liveBooking, liveRoom } from '@server/database/schema';

/**
 * 直播间大屏读服务 —— 降级与口径。
 *
 * 覆盖与证伪点：
 *  - 数仓不可用时**房间与预约照常返回**，只有 `degraded.metrics` 变 true（端点不得 500）；
 *  - 数仓无记录 → `todayMetric` 为 null（不是 0）；
 *  - 只为「此刻占用格子」的主播查指标，不为整周/整房间的主播查；
 *  - 本周合计按日期去重（数仓是「主播×日期」粒度），且取消场次列出但不计入合计。
 */

type Row = Record<string, unknown>;

function chainBuilder(rows: Row[]) {
  const builder: Record<string, jest.Mock> = {
    select: jest.fn().mockReturnThis(),
    from: jest.fn().mockReturnThis(),
    leftJoin: jest.fn().mockReturnThis(),
    where: jest.fn().mockReturnThis(),
    orderBy: jest.fn(async () => rows),
  };
  builder.then = ((onFulfilled: (rows: Row[]) => unknown) =>
    Promise.resolve(rows).then(onFulfilled)) as never;
  return builder;
}

// 北京时间 2026-11-04 21:00
const NOW = new Date('2026-11-04T13:00:00Z');

const roomsRows: Row[] = [
  { id: 'room-1', name: 'B12楼（A1）', floor: 'B12', sortOrder: 1 },
  { id: 'room-2', name: 'B12-A2', floor: 'B12', sortOrder: 2 },
];

const occupyingBooking: Row = {
  id: 'b-1',
  roomId: 'room-1',
  bookingDate: '2026-11-04',
  startHour: 20,
  endHour: 23,
  streamerNickname: '颂一sally',
  streamerSphId: 'sph-1',
  operatorName: '小李',
  bookingType: 'streamer',
  status: 'confirmed',
};

// 空闲房间的下一场：同一个主播、更晚的时段（不应让它被当成占用）
const upcomingBooking: Row = {
  ...occupyingBooking,
  id: 'b-2',
  roomId: 'room-2',
  startHour: 22,
  endHour: 23,
  streamerSphId: 'sph-2',
};

function makeService(options: {
  bookings?: Row[];
  metricResult?: { map: Map<string, { revenue: number; duration: number }>; degraded: boolean };
  weekRows?: Row[];
  /** 本周榜单的上榜名单查询结果（liveBooking 的去重投影） */
  rankRows?: Row[];
  /** 数仓区间聚合的返回（周期榜同款取数层） */
  rangeResult?: {
    items: Array<{ sphId: string; nickname: string; revenue: number; duration: number }>;
    failed: boolean;
  };
  /** 数仓是否已配置（未配置时「没数据」必须算降级，而不是「今天还没流水」） */
  warehouseConfigured?: boolean;
}) {
  const tableBuilders = new Map<unknown, Record<string, jest.Mock>>([
    [liveRoom, chainBuilder(roomsRows)],
    [liveBooking, chainBuilder(options.bookings ?? [occupyingBooking, upcomingBooking])],
    // 本周抽屉同表查询：用同一 builder 的 orderBy 结果无法区分，故单独给一份
  ]);

  const weekBuilder = chainBuilder(options.weekRows ?? []);
  const rankBuilder = chainBuilder(options.rankRows ?? []);
  const routeByProjection = (fields?: unknown) => ({
    from: (table: unknown) => {
      const builder = tableBuilders.get(table) ?? chainBuilder([]);
      // 带 roomName 的投影即「本周详情」路径（leftJoin 只在这条路径上）
      if (fields && typeof fields === 'object' && 'roomName' in (fields as Row)) {
        return weekBuilder;
      }
      // 带 nickname 的投影即「本周榜单」的上榜名单路径（selectDistinct）
      if (fields && typeof fields === 'object' && 'nickname' in (fields as Row)) {
        return rankBuilder;
      }
      return builder;
    },
  });
  const select = jest.fn().mockImplementation(routeByProjection);

  const externalStreamer = {
    getRevenueDurationRangeMap: jest
      .fn()
      .mockResolvedValue(
        options.metricResult ?? { map: new Map(), degraded: false },
      ),
    getDailyRevenueMap: jest.fn().mockResolvedValue(new Map()),
    getLiveDurationMap: jest.fn().mockResolvedValue(new Map()),
    getStreamerRangeRanking: jest
      .fn()
      .mockResolvedValue(options.rangeResult ?? { items: [], failed: false }),
    isWarehouseConfigured: jest.fn().mockReturnValue(options.warehouseConfigured ?? true),
  };

  const service = new LiveWallService(
    { select, selectDistinct: select } as never,
    externalStreamer as never,
  );
  return { service, externalStreamer, select };
}

describe('直播间大屏 · 读服务', () => {
  it('数仓指标缺失时 todayMetric 为 null，房间与占用照常返回', async () => {
    const { service } = makeService({
      metricResult: { map: new Map(), degraded: false },
    });

    const wall = await service.getWall(NOW);

    expect(wall.today).toBe('2026-11-04');
    expect(wall.currentHour).toBe(21);
    expect(wall.rooms).toHaveLength(2);
    expect(wall.degraded.metrics).toBe(false);

    const [roomA, roomB] = wall.rooms;
    expect(roomA.bookingStatus).toBe('confirmed');
    expect(roomA.todayMetric).toBeNull();
    // 房间名规范化与「下一场」提示
    expect(roomA.roomName).toBe('B12-A1');
    expect(roomB.bookingStatus).toBeNull();
    expect(roomB.nextBooking).toEqual({
      date: '2026-11-04',
      startHour: 22,
      streamerNickname: '颂一sally',
    });
  });

  it('数仓不可用（degraded）时仍返回完整房间墙，只置 degraded.metrics', async () => {
    const { service } = makeService({
      metricResult: { map: new Map(), degraded: true },
    });

    const wall = await service.getWall(NOW);

    expect(wall.rooms).toHaveLength(2);
    expect(wall.rooms[0].bookingStatus).toBe('confirmed');
    expect(wall.degraded.metrics).toBe(true);
  });

  it('只为此刻占用格子的主播查指标，且只查今天一天', async () => {
    const { service, externalStreamer } = makeService({
      metricResult: {
        map: new Map([['sph-1|2026-11-04', { revenue: 12300, duration: 1.2 }]]),
        degraded: false,
      },
    });

    const wall = await service.getWall(NOW);

    expect(externalStreamer.getRevenueDurationRangeMap).toHaveBeenCalledTimes(1);
    // sph-2 只在 22:00 才开始，此刻没有占用，不该进入查询
    expect(externalStreamer.getRevenueDurationRangeMap).toHaveBeenCalledWith(
      ['sph-1'],
      ['2026-11-04'],
    );
    expect(externalStreamer.getDailyRevenueMap).not.toHaveBeenCalled();
    expect(wall.rooms[0].todayMetric).toEqual({ revenue: 12300, duration: 1.2 });
  });

  it('0 间在播也是正常响应：全部空闲、不报错', async () => {
    const { service } = makeService({ bookings: [] });

    const wall = await service.getWall(NOW);

    expect(wall.rooms).toHaveLength(2);
    expect(wall.rooms.every((r) => r.bookingStatus === null)).toBe(true);
    expect(wall.rooms.every((r) => r.nextBooking === null)).toBe(true);
  });

  it('数仓未配置也算降级：不能让「没接数仓」长得像「今天还没有流水」', async () => {
    const { service } = makeService({
      metricResult: { map: new Map(), degraded: false },
      warehouseConfigured: false,
    });

    const wall = await service.getWall(NOW);

    expect(wall.degraded.metrics).toBe(true);
    expect(wall.rooms[0].todayMetric).toBeNull();
  });

  it('抽屉同样把「数仓未配置」标成降级', async () => {
    const { service } = makeService({
      weekRows: [
        {
          id: 'w-1',
          bookingDate: '2026-11-02',
          startHour: 20,
          endHour: 23,
          operatorName: '小李',
          status: 'confirmed',
          roomName: 'B12-A1',
        },
      ],
      metricResult: { map: new Map(), degraded: false },
      warehouseConfigured: false,
    });

    const week = await service.getStreamerWeek('sph-1', '2026-11-02');

    expect(week.degraded.metrics).toBe(true);
  });

  it('本周合计按日期去重，取消场次列出但不计入合计', async () => {
    const { service } = makeService({
      weekRows: [
        {
          id: 'w-1',
          bookingDate: '2026-11-02',
          startHour: 20,
          endHour: 23,
          operatorName: '小李',
          status: 'confirmed',
          roomName: 'B12-A1',
        },
        {
          id: 'w-2',
          bookingDate: '2026-11-02',
          startHour: 23,
          endHour: 24,
          operatorName: '小李',
          status: 'confirmed',
          roomName: 'B12-A2',
        },
        {
          id: 'w-3',
          bookingDate: '2026-11-03',
          startHour: 19,
          endHour: 22,
          operatorName: '小王',
          status: 'cancelled',
          roomName: 'B12-A1',
        },
      ],
      metricResult: {
        map: new Map([
          ['sph-1|2026-11-02', { revenue: 5000, duration: 4 }],
          ['sph-1|2026-11-03', { revenue: 9999, duration: 9 }],
        ]),
        degraded: false,
      },
    });

    const week = await service.getStreamerWeek('sph-1', '2026-11-02');

    expect(week.weekStart).toBe('2026-11-02');
    expect(week.weekEnd).toBe('2026-11-08');
    expect(week.bookings).toHaveLength(3);
    // 同一天两场：流水只算一次；取消那天不进合计
    expect(week.totals).toEqual({
      revenue: 5000,
      duration: 4,
      bookedHours: 4,
      count: 2,
    });
    // 取消场次仍然逐场列出，供事后解释
    expect(week.bookings[2]).toMatchObject({
      status: 'cancelled',
      revenue: 9999,
    });
  });
});

/**
 * 本周榜单（大屏子页）——装配与降级。
 *
 * 覆盖与证伪点：
 *  - 上榜名单来自本周有效预约去重；占位 sphId（TRIAL 等哨兵）不进名单；
 *  - 名单多大就查多大（limit = 名单长度），sphIds 全量传给数仓；
 *  - 数仓 failed / 未配置 → degraded: true + 空 items（绝不折算，ADR-0021 纪律）；
 *  - 本周无有效预约 → 空 items + degraded: false，且不打数仓；
 *  - 数仓行取整：流水到元、时长两位小数；
 *  - 同 sphId 多昵称取字典序最小（同一份输入永远同一份输出）。
 * （ACTIVE 状态过滤在 SQL where 里，mock 不执行 SQL：由 http 门禁与集成测试把守。）
 */
describe('直播间大屏 · 本周榜单（装配与降级）', () => {
  const rankRow = (sphId: string, nickname: string): Row => ({ sphId, nickname });

  it('装配：名单 × 数仓聚合 → 排好序的榜单，区间为本周', async () => {
    const { service, externalStreamer } = makeService({
      rankRows: [rankRow('sph-1', '颂一sally'), rankRow('sph-2', '阿宁'), rankRow('sph-3', '无名')],
      rangeResult: {
        items: [
          { sphId: 'sph-2', nickname: '阿宁', revenue: 200.4, duration: 10.555 },
          { sphId: 'sph-1', nickname: '颂一sally', revenue: 500, duration: 8 },
        ],
        failed: false,
      },
    });

    const rank = await service.getWeeklyRank('revenue', NOW);

    expect(rank.weekStart).toBe('2026-11-02');
    expect(rank.weekEnd).toBe('2026-11-08');
    expect(rank.scope).toBe('booked_this_week');
    expect(rank.metricAsOf).toBe(NOW.toISOString());
    expect(rank.settledThrough).toBe('2026-11-03');
    expect(rank.isPartial).toBe(true);
    expect(rank.degraded).toBe(false);
    // sph-3 无数仓记录 → 保留在榜、null、排在有数据者之后；流水到元、时长两位
    expect(rank.items).toEqual([
      { sphId: 'sph-1', nickname: '颂一sally', rank: 1, revenue: 500, duration: 8 },
      { sphId: 'sph-2', nickname: '阿宁', rank: 2, revenue: 200, duration: 10.56 },
      { sphId: 'sph-3', nickname: '无名', rank: 3, revenue: null, duration: null },
    ]);
    // 名单多大就查多大：榜是 scope 完整的
    expect(externalStreamer.getStreamerRangeRanking).toHaveBeenCalledWith({
      startDate: '2026-11-02',
      endDate: '2026-11-08',
      metric: 'revenue',
      limit: 3,
      sphIds: ['sph-1', 'sph-2', 'sph-3'],
    });
  });

  it('占位 sphId（TRIAL 等哨兵）不进名单：它不是可解析身份，上榜只会是一行神秘「—」', async () => {
    const { service, externalStreamer } = makeService({
      rankRows: [rankRow('sph-1', '颂一sally'), rankRow('TRIAL', '新人试播')],
      rangeResult: {
        items: [{ sphId: 'sph-1', nickname: 'x', revenue: 1, duration: 1 }],
        failed: false,
      },
    });

    const rank = await service.getWeeklyRank('revenue', NOW);

    expect(rank.items.map((item) => item.sphId)).toEqual(['sph-1']);
    expect(externalStreamer.getStreamerRangeRanking).toHaveBeenCalledWith(
      expect.objectContaining({ limit: 1, sphIds: ['sph-1'] }),
    );
  });

  it('同一 sphId 多昵称（改名）取 zh-CN 字典序最小，同一份输入永远同一份输出', async () => {
    const { service } = makeService({
      rankRows: [rankRow('sph-1', '新昵称'), rankRow('sph-1', '旧昵称')],
      rangeResult: { items: [], failed: false },
    });

    const rank = await service.getWeeklyRank('duration', NOW);

    expect(rank.items).toHaveLength(1);
    expect(rank.items[0].nickname).toBe('旧昵称');
  });

  it('数仓 failed → degraded: true + 空 items，绝不折算', async () => {
    const { service } = makeService({
      rankRows: [rankRow('sph-1', '颂一sally')],
      rangeResult: { items: [], failed: true },
    });

    const rank = await service.getWeeklyRank('revenue', NOW);

    expect(rank.degraded).toBe(true);
    expect(rank.items).toEqual([]);
  });

  it('数仓未配置也算降级', async () => {
    const { service } = makeService({
      rankRows: [rankRow('sph-1', '颂一sally')],
      warehouseConfigured: false,
    });

    const rank = await service.getWeeklyRank('revenue', NOW);

    expect(rank.degraded).toBe(true);
    expect(rank.items).toEqual([]);
  });

  it('本周没有有效预约：空榜 + 不降级，且不打数仓', async () => {
    const { service, externalStreamer } = makeService({ rankRows: [] });

    const rank = await service.getWeeklyRank('duration', NOW);

    expect(rank.items).toEqual([]);
    expect(rank.degraded).toBe(false);
    expect(rank.isPartial).toBe(true);
    expect(externalStreamer.getStreamerRangeRanking).not.toHaveBeenCalled();
  });
});
