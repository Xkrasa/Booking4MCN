import {
  buildLiveWallRooms,
  buildWeeklyRankItems,
  isLiveWallWeeklyRankResponse,
  liveWallBookingDates,
  LIVE_WALL_NOT_INTEGRATED,
  type LiveWallBookingDescriptor,
  type LiveWallRoomDescriptor,
} from '@shared/live-wall';

/**
 * 直播间大屏 —— 格子判定矩阵。
 *
 * 覆盖与证伪点：
 *  - 占用归属只看预约：confirmed 与 pending_approval 都占位（ADR-0001）；
 *  - 跨午夜：昨天 22:00-02:00 在今天 01:00 仍占位，进度按「已播 3h / 共 4h」；
 *  - 半开区间：20:00-22:00 与 22:00-24:00 相邻，22:00 落在第二场；
 *  - 数仓无记录 → todayMetric 为 null（删掉这条等同于允许把「没数据」写成 0）；
 *  - 脏数据（同房间同小时两条占用）取「开始得最晚」的那条，保证确定性；
 *  - v1 的 observed/playState 恒为 unknown / not_integrated。
 */

const TODAY = '2026-11-04';
const ROOM_A: LiveWallRoomDescriptor = { id: 'room-a', name: 'B12-A1', floor: 'B12', sortOrder: 1 };
const ROOM_B: LiveWallRoomDescriptor = { id: 'room-b', name: 'B12-A2', floor: 'B12', sortOrder: 2 };
const ROOM_C: LiveWallRoomDescriptor = { id: 'room-c', name: 'B13-A1', floor: 'B13', sortOrder: 1 };

function booking(
  overrides: Partial<LiveWallBookingDescriptor> = {},
): LiveWallBookingDescriptor {
  return {
    id: 'b-1',
    roomId: 'room-a',
    bookingDate: TODAY,
    startHour: 20,
    endHour: 23,
    streamerNickname: '颂一sally',
    streamerSphId: 'sph_demo_005',
    operatorName: '小李',
    bookingType: 'streamer',
    status: 'confirmed',
    ...overrides,
  };
}

function build(
  bookings: LiveWallBookingDescriptor[],
  hour: number,
  metrics: Array<[string, { revenue: number | null; duration: number | null }]> = [],
) {
  return buildLiveWallRooms({
    rooms: [ROOM_A, ROOM_B, ROOM_C],
    bookings,
    today: TODAY,
    hour,
    todayMetrics: new Map(metrics),
  });
}

describe('直播间大屏 · 格子判定', () => {
  it('已确认占用：显示主播、进度与今日指标', () => {
    const [roomA] = build([booking()], 21, [
      ['sph_demo_005', { revenue: 12300, duration: 1.2 }],
    ]);

    expect(roomA.bookingStatus).toBe('confirmed');
    expect(roomA.booking?.streamerNickname).toBe('颂一sally');
    expect(roomA.progress).toEqual({ elapsedHours: 1, totalHours: 3 });
    expect(roomA.todayMetric).toEqual({ revenue: 12300, duration: 1.2 });
    expect(roomA.nextBooking).toBeNull();
  });

  it('待审批同样占位（ADR-0001），且不读该主播的今日指标以外的推断', () => {
    const [roomA] = build([booking({ status: 'pending_approval' })], 21);

    expect(roomA.bookingStatus).toBe('pending_approval');
    expect(roomA.todayMetric).toBeNull();
  });

  it('数仓无该主播当天记录时 todayMetric 为 null，而不是 0', () => {
    const [roomA] = build([booking()], 21, [['其他人', { revenue: 100, duration: 1 }]]);

    expect(roomA.todayMetric).toBeNull();
  });

  it('指标存在但某个字段缺失时保留 null（不补零）', () => {
    const [roomA] = build([booking()], 21, [
      ['sph_demo_005', { revenue: null, duration: 0 }],
    ]);

    expect(roomA.todayMetric).toEqual({ revenue: null, duration: 0 });
  });

  it('空闲房间给出下一场：当天剩余优先，否则取次日最近的一场；都没有则为 null', () => {
    const rooms = build(
      [
        booking({ id: 'b-later', startHour: 22, endHour: 23 }),
        booking({ id: 'b-tomorrow', bookingDate: '2026-11-05', startHour: 9, endHour: 12, streamerNickname: '阿宁' }),
      ],
      21,
    );

    const roomA = rooms.find((r) => r.roomId === 'room-a');
    expect(roomA?.bookingStatus).toBeNull();
    expect(roomA?.nextBooking).toEqual({ date: TODAY, startHour: 22, streamerNickname: '颂一sally' });

    // 次日那场不会顶掉当天剩余的那一场
    const rooms2 = build(
      [booking({ id: 'b-tomorrow', bookingDate: '2026-11-05', startHour: 9, endHour: 12, streamerNickname: '阿宁' })],
      21,
    );
    expect(rooms2[0].nextBooking).toEqual({ date: '2026-11-05', startHour: 9, streamerNickname: '阿宁' });

    const rooms3 = build([booking({ startHour: 8, endHour: 11 })], 21);
    expect(rooms3[0].nextBooking).toBeNull();
  });

  it('跨午夜：昨天 22:00-02:00 在今天 01:00 仍占位，进度按已播 3 小时算', () => {
    const [roomA] = build(
      [booking({ bookingDate: '2026-11-03', startHour: 22, endHour: 2 })],
      1,
    );

    expect(roomA.bookingStatus).toBe('confirmed');
    expect(roomA.progress).toEqual({ elapsedHours: 3, totalHours: 4 });
  });

  it('半开区间：相邻两场在交界小时只命中后一场', () => {
    const rooms = build(
      [
        booking({ id: 'b-early', startHour: 20, endHour: 22 }),
        booking({ id: 'b-late', startHour: 22, endHour: 24, streamerSphId: 'sph-late' }),
      ],
      22,
    );

    expect(rooms[0].booking?.id).toBe('b-late');
  });

  it('脏数据：同房间同一小时两条占用取「开始得最晚」的那条', () => {
    const rooms = build(
      [
        booking({ id: 'b-old', startHour: 19, endHour: 23 }),
        booking({ id: 'b-new', startHour: 20, endHour: 23 }),
      ],
      21,
    );

    expect(rooms[0].booking?.id).toBe('b-new');
  });

  it('已取消/被替换的预约不占位、也不算下一场', () => {
    const rooms = build(
      [
        booking({ id: 'b-cancelled', status: 'cancelled' }),
        booking({ id: 'b-replaced', status: 'replaced', startHour: 22 }),
      ],
      21,
    );

    expect(rooms[0].bookingStatus).toBeNull();
    expect(rooms[0].nextBooking).toBeNull();
  });

  it('按楼层 → sortOrder 排序，房间顺序与屏幕位置稳定（含自然数字楼层 2F < 10F）', () => {
    const rooms = build([], 21);
    expect(rooms.map((r) => r.roomName)).toEqual(['B12-A1', 'B12-A2', 'B13-A1']);

    const multiFloor = buildLiveWallRooms({
      rooms: [
        { id: 'r10', name: '10F-1', floor: '10F', sortOrder: 1 },
        { id: 'r2', name: '2F-1', floor: '2F', sortOrder: 1 },
        { id: 'r1', name: '1F-1', floor: '1F', sortOrder: 1 },
      ],
      bookings: [],
      today: TODAY,
      hour: 21,
      todayMetrics: new Map(),
    });
    expect(multiFloor.map((r) => r.floor)).toEqual(['1F', '2F', '10F']);
  });

  it('v1 恒为未观测、未接入画面', () => {
    const rooms = build([booking()], 21);

    expect(rooms[0].observed).toEqual({ live: 'unknown', at: null, sourceAt: null });
    expect(rooms[0].playState).toBe(LIVE_WALL_NOT_INTEGRATED);
    expect(rooms[1].observed.live).toBe('unknown');
  });

  it('空闲房间不携带今日指标（指标属于此刻占用者）', () => {
    const rooms = build([], 21, [['sph_demo_005', { revenue: 1, duration: 1 }]]);
    expect(rooms[0].todayMetric).toBeNull();
  });
});

describe('直播间大屏 · 查询日期范围', () => {
  it('覆盖前一天（跨午夜）、当天、次日（下一场）', () => {
    expect(liveWallBookingDates('2026-11-04')).toEqual(['2026-11-03', '2026-11-04', '2026-11-05']);
  });

  it('跨月边界也按自然日推算', () => {
    expect(liveWallBookingDates('2026-03-01')).toEqual(['2026-02-28', '2026-03-01', '2026-03-02']);
  });
});

/**
 * 本周榜单合成（大屏子页）。
 *
 * 覆盖与证伪点：
 *  - 上榜名单是唯一 scope 来源：名单外的数仓行丢弃、名单内无记录者保留为 null；
 *  - null 沉底（「没数据」不冒充 0，也不压过 0）；
 *  - 同值破序链：主指标 → 次指标 → sphId（确定性）；
 *  - rank 恒为 1..N 连续。
 */
describe('直播间大屏 · 本周榜单合成', () => {
  const booked = [
    { sphId: 'sph-a', nickname: '主播乙' },
    { sphId: 'sph-b', nickname: '苏栀' },
    { sphId: 'sph-c', nickname: '顾念念' },
  ];

  it('按所选指标降序，rank 连续', () => {
    const items = buildWeeklyRankItems(
      booked,
      [
        { sphId: 'sph-a', revenue: 100, duration: 10 },
        { sphId: 'sph-b', revenue: 300, duration: 5 },
        { sphId: 'sph-c', revenue: 200, duration: 8 },
      ],
      'revenue',
    );
    expect(items.map((i) => [i.sphId, i.rank])).toEqual([
      ['sph-b', 1],
      ['sph-c', 2],
      ['sph-a', 3],
    ]);
    // 两个指标值都随身携带，切换排名依据不需要重新取数
    expect(items[0]).toMatchObject({ revenue: 300, duration: 5 });
  });

  it('时长维度同理', () => {
    const items = buildWeeklyRankItems(
      booked,
      [
        { sphId: 'sph-a', revenue: 100, duration: 10.5 },
        { sphId: 'sph-b', revenue: 300, duration: 5 },
        { sphId: 'sph-c', revenue: 200, duration: 8 },
      ],
      'duration',
    );
    expect(items.map((i) => i.sphId)).toEqual(['sph-a', 'sph-c', 'sph-b']);
  });

  it('主指标同值用次指标破序，再同按 sphId（确定性）', () => {
    const items = buildWeeklyRankItems(
      booked,
      [
        { sphId: 'sph-c', revenue: 200, duration: 3 },
        { sphId: 'sph-a', revenue: 200, duration: 8 },
        { sphId: 'sph-b', revenue: 200, duration: 8 },
      ],
      'revenue',
    );
    // a 与 b 流水、时长都同 → sphId 升序；c 时长低 → 沉到 a/b 之后
    expect(items.map((i) => i.sphId)).toEqual(['sph-a', 'sph-b', 'sph-c']);
  });

  it('数仓无记录者保留在榜：指标 null、排在有数据者之后（名单内按 sphId 升序）', () => {
    const items = buildWeeklyRankItems(
      [
        { sphId: 'sph-z', nickname: '阿稚（试播）' },
        ...booked,
        { sphId: 'sph-m', nickname: '江离' },
      ],
      // 只给了 sph-a 的数仓行：b/c/m/z 都属「约了但查无数据」，全部保留且按 sphId 排在后面
      [{ sphId: 'sph-a', revenue: 100, duration: 10 }],
      'revenue',
    );
    expect(items.map((i) => [i.sphId, i.rank, i.revenue, i.duration])).toEqual([
      ['sph-a', 1, 100, 10],
      ['sph-b', 2, null, null],
      ['sph-c', 3, null, null],
      ['sph-m', 4, null, null],
      ['sph-z', 5, null, null],
    ]);
    expect(items[4].nickname).toBe('阿稚（试播）');
  });

  it('名单外的数仓行被丢弃（取数间隙预约被取消的竞态不该把人带上榜）', () => {
    const items = buildWeeklyRankItems(
      [{ sphId: 'sph-a', nickname: '主播乙' }],
      [
        { sphId: 'sph-a', revenue: 100, duration: 10 },
        { sphId: 'sph-ghost', revenue: 99999, duration: 99 },
      ],
      'revenue',
    );
    expect(items).toHaveLength(1);
    expect(items[0].sphId).toBe('sph-a');
  });

  it('名单去重且空昵称回退 sphId', () => {
    const items = buildWeeklyRankItems(
      [
        { sphId: 'sph-a', nickname: '主播乙' },
        { sphId: 'sph-a', nickname: '主播乙' },
        { sphId: 'sph-x', nickname: '' },
      ],
      [],
      'duration',
    );
    expect(items).toHaveLength(2);
    expect(items.map((i) => i.nickname)).toEqual(['主播乙', 'sph-x']);
  });

  it('空名单 → 空榜单（服务层在名单为空时甚至不该去打数仓）', () => {
    expect(buildWeeklyRankItems([], [{ sphId: 'sph-a', revenue: 1, duration: 1 }], 'revenue')).toEqual([]);
  });
});

describe('直播间大屏 · 本周榜单形状守卫', () => {
  const valid = {
    metric: 'revenue',
    weekStart: '2026-11-30',
    weekEnd: '2026-12-06',
    scope: 'booked_this_week',
    items: [],
    metricAsOf: '2026-11-30T10:00:00.000Z',
    settledThrough: '2026-11-29',
    isPartial: true,
    degraded: false,
  };

  it('合法响应通过', () => {
    expect(isLiveWallWeeklyRankResponse(valid)).toBe(true);
  });

  it('HTML 字符串（会话过期的网关回包）与缺字段响应被拒', () => {
    expect(isLiveWallWeeklyRankResponse('<html>登录页</html>')).toBe(false);
    expect(isLiveWallWeeklyRankResponse({ ...valid, items: '不是数组' })).toBe(false);
    expect(isLiveWallWeeklyRankResponse({ ...valid, degraded: undefined })).toBe(false);
    expect(isLiveWallWeeklyRankResponse(null)).toBe(false);
  });
});
