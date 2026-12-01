import { MakeupAttendanceService } from '@server/modules/makeup-attendance/makeup-attendance.service';
import { LiveAttendanceService } from '@server/modules/live-attendance/live-attendance.service';
import { AdminScheduleService } from '@server/modules/admin-schedule/admin-schedule.service';
import { getStreamerStatusMapQuery } from '@server/modules/admin-schedule/schedule-grid-query';
import { computeActiveMonthlyBans } from '@shared/live-attendance';

import { fake } from '../helpers/test-doubles';
/**
 * 单场违约豁免（#5）+ 考勤人工原因（#15）的行为测试。
 *
 * 覆盖与证伪点：
 *  - 计分排除：妆造 getMakeupBreachScore 的计分 SQL 必带 `waived_at IS NULL`
 *    （删掉该条件本文件第一条用例变红）；
 *  - 妆造豁免：4 分主播豁免 1 场 → 折算分下降 → 既有纠偏清除系统封禁（banLifted: true）；
 *  - 妆造豁免校验：正常 / 试播 / 已豁免 的场次逐条拒绝且文案列明；原因必填；
 *  - 直播豁免：已豁免记录不计入月阶梯折算（2 分中豁免 1 场 → 封禁消失，派生计算自然生效）；
 *  - 直播改判：只标注原因不改判（reason-only）可行；无考勤行且只给原因 → 400；
 *  - 妆造录入：人工原因随 record 落库；
 *  - 展示链路：getStreamerStatusMap 把人工原因透出为 attendanceReason。
 */

const UUID_A = '11111111-1111-4111-8111-111111111111';
const UUID_B = '22222222-2222-4222-8222-222222222222';
const UUID_C = '33333333-3333-4333-8333-333333333333';

describe('#5 妆造域 — 单场豁免', () => {
  const makeupServiceWith = (executed: jest.Mock, audit = jest.fn()) =>
    new MakeupAttendanceService(
      fake({ execute: executed }),
      fake({ record: audit }),
    );

  it('getMakeupBreachScore 计分排除已豁免场次（SQL 带 waived_at IS NULL；删掉该条件本用例变红）', async () => {
    const executed = jest.fn().mockResolvedValueOnce([]);
    const service = makeupServiceWith(executed);
    await service.getMakeupBreachScore('甲主播', 'sphA');
    expect(JSON.stringify(executed.mock.calls)).toContain('waived_at IS NULL');
  });

  it('豁免 1 场后自动重算并清除系统封禁（banLifted: true），原因与聊天图落库、审计留痕', async () => {
    const executed = jest
      .fn()
      // 1. 加载目标场次
      .mockResolvedValueOnce([
        {
          booking_id: UUID_A,
          verdict: 'breach',
          waived_at: null,
          booking_date: '2026-09-20',
          booking_type: 'streamer',
          associated_nickname: '甲主播',
          associated_sph_id: 'sphA',
        },
      ])
      // 2. 豁免前：系统自动封禁行存在
      .mockResolvedValueOnce([{ ok: 1 }])
      // 3. UPDATE 豁免
      .mockResolvedValueOnce([])
      // 4. evaluateMakeupBan → getMakeupBreachScore：豁免后 0 分（<4）
      .mockResolvedValueOnce([])
      // 5. 纠偏 DELETE ... RETURNING 清除系统封禁行
      .mockResolvedValueOnce([{ id: 'ban-1', nickname: '甲主播' }])
      // 6. 豁免后：封禁行已消失
      .mockResolvedValueOnce([]);
    const audit = jest.fn().mockResolvedValue(undefined);
    const service = makeupServiceWith(executed, audit);

    const res = await service.waiveAttendance({
      bookingIds: [UUID_A],
      reason: '聊天记录核实为误判',
      imageUrl: 'https://example.com/chat.png',
      operatorName: '管理员张三',
      actorUserId: 'u-1',
    });

    expect(res.success).toBe(true);
    expect(res.waivedCount).toBe(1);
    expect(res.banLifted).toBe(true);
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'ban.waive' }),
    );
    const flat = JSON.stringify(executed.mock.calls);
    expect(flat).toContain('聊天记录核实为误判');
    expect(flat).toContain('https://example.com/chat.png');
  });

  it('折算分仍 ≥4 时封禁保留（banLifted: false）', async () => {
    const executed = jest
      .fn()
      .mockResolvedValueOnce([
        {
          booking_id: UUID_A,
          verdict: 'breach',
          waived_at: null,
          booking_date: '2026-09-20',
          booking_type: 'streamer',
          associated_nickname: '甲主播',
          associated_sph_id: 'sphA',
        },
      ])
      .mockResolvedValueOnce([{ ok: 1 }]) // 豁免前有封禁
      .mockResolvedValueOnce([]) // UPDATE
      // evaluateMakeupBan：豁免后仍 4 分 → 查豁免记录（无）→ 查已有封禁行（有）→ 跳过
      .mockResolvedValueOnce([
        { verdict: 'breach' },
        { verdict: 'breach' },
        { verdict: 'breach' },
        { verdict: 'breach' },
      ])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ ok: 1 }])
      // 豁免后封禁仍在
      .mockResolvedValueOnce([{ ok: 1 }]);
    const service = makeupServiceWith(executed);

    const res = await service.waiveAttendance({
      bookingIds: [UUID_A],
      reason: '部分豁免',
      operatorName: '管理员',
    });
    expect(res.banLifted).toBe(false);
  });

  it('豁免校验：正常 / 试播 / 已豁免的场次逐条拒绝并给中文文案', async () => {
    const executed = jest.fn().mockResolvedValueOnce([
      {
        booking_id: UUID_A,
        verdict: 'normal',
        waived_at: null,
        booking_date: '2026-09-20',
        booking_type: 'streamer',
        associated_nickname: '甲',
        associated_sph_id: 'sphA',
      },
      {
        booking_id: UUID_B,
        verdict: 'breach',
        waived_at: null,
        booking_date: '2026-09-21',
        booking_type: 'trial',
        associated_nickname: '甲',
        associated_sph_id: 'sphA',
      },
      {
        booking_id: UUID_C,
        verdict: 'late',
        waived_at: '2026-09-28T00:00:00.000Z',
        booking_date: '2026-09-22',
        booking_type: 'streamer',
        associated_nickname: '甲',
        associated_sph_id: 'sphA',
      },
    ]);
    const service = makeupServiceWith(executed);
    await expect(
      service.waiveAttendance({ bookingIds: [UUID_A, UUID_B, UUID_C], reason: '误判' }),
    ).rejects.toThrow(/正常履约.*试播.*已被豁免/);
  });

  it('豁免原因为必填（「解除的时候标明解除的原因」）', async () => {
    const service = makeupServiceWith(jest.fn());
    await expect(
      service.waiveAttendance({ bookingIds: [UUID_A], reason: '   ' }),
    ).rejects.toThrow('请填写豁免原因');
  });
});

describe('#5 直播域 — 单场豁免与派生解除', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-09-28T12:00:00+08:00'));
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  const liveServiceWith = (executed: jest.Mock, audit = jest.fn()) =>
    new LiveAttendanceService(
      fake({ execute: executed }),
      fake({}),
      fake({}),
      fake({ record: audit }),
    );

  /** 一条直播考勤记录行（新查询形状：含豁免与人工原因字段）。日期贴近基准日，
   *  否则 7 天封禁窗口会过期（today 取的是 2026-09-28） */
  const rec = (over: Record<string, unknown> = {}) => ({
    booking_id: 'b1',
    sph_id: 'sphX',
    nickname: '甲主播',
    operator_name: '运营A',
    verdict: 'breach',
    breach_date: '2026-09-25',
    start_hour: 20,
    end_hour: 22,
    waived_at: null,
    waive_reason: null,
    reason: null,
    ...over,
  });

  it('getBannedStreamers：已豁免记录不计入月阶梯折算（2 分中豁免 1 场 → 不再封禁；删掉跳过逻辑变红）', async () => {
    // 对照：两场都不豁免 → 2 分 → 触发 7 天封禁
    const executed = jest
      .fn()
      .mockResolvedValueOnce([rec(), rec({ booking_id: 'b2', breach_date: '2026-09-26' })])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([]);
    const service = liveServiceWith(executed);
    const res = await service.getBannedStreamers();
    expect(res.items.filter((i) => i.nickname === '甲主播')).toHaveLength(1);

    // 豁免其中 1 场 → 1 分 → 不再达到阈值
    const executed2 = jest
      .fn()
      .mockResolvedValueOnce([
        rec({ waived_at: '2026-09-28T00:00:00.000Z', waive_reason: '误判' }),
        rec({ booking_id: 'b2', breach_date: '2026-09-26' }),
      ])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([]);
    const service2 = liveServiceWith(executed2);
    const res2 = await service2.getBannedStreamers();
    expect(res2.items.filter((i) => i.nickname === '甲主播')).toHaveLength(0);
  });

  it('getBannedStreamersWithViolations：明细保留已豁免场次并携带标记', async () => {
    // 3 场违约中 1 场已豁免 → 折算 2 分 → 封禁仍生效；明细应列出 3 场（含已豁免那条）
    const rows = [
      rec(),
      rec({ booking_id: 'b2', breach_date: '2026-09-26' }),
      rec({
        booking_id: 'b3',
        breach_date: '2026-09-27',
        waived_at: '2026-09-28T00:00:00.000Z',
        waive_reason: '误判',
      }),
    ];
    const executed = jest
      .fn()
      .mockResolvedValueOnce(rows)
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      // 明细路径的二次读取
      .mockResolvedValueOnce(rows);
    const service = liveServiceWith(executed);
    const res = await service.getBannedStreamersWithViolations();
    const item = res.items.find((i) => i.nickname === '甲主播');
    expect(item).toBeDefined();
    expect(item?.violations).toHaveLength(3);
    const waivedOne = item?.violations?.find((v) => v.waived);
    expect(waivedOne?.bookingId).toBe('b3');
    expect(waivedOne?.waiveReason).toBe('误判');
  });

  it('waiveAttendance：豁免后不达标 → banLifted: true，并写审计', async () => {
    const executed = jest
      .fn()
      // 1. 加载目标场次（booking_id 必须与入参 UUID 一致）
      .mockResolvedValueOnce([
        {
          booking_id: UUID_A,
          verdict: 'breach',
          waived_at: null,
          booking_date: '2026-09-25',
          booking_type: 'streamer',
          streamer_sph_id: 'sphX',
          streamer_nickname: '甲主播',
        },
      ])
      // 2. 豁免前 getBannedStreamers：2 分 → 封禁
      .mockResolvedValueOnce([rec(), rec({ booking_id: 'b2', breach_date: '2026-09-26' })])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      // 3. UPDATE 豁免
      .mockResolvedValueOnce([])
      // 4. 豁免后 getBannedStreamers：1 分 → 无封禁
      .mockResolvedValueOnce([
        rec({ waived_at: '2026-09-28T00:00:00.000Z' }),
        rec({ booking_id: 'b2', breach_date: '2026-09-26' }),
      ])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([]);
    const audit = jest.fn().mockResolvedValue(undefined);
    const service = liveServiceWith(executed, audit);

    const res = await service.waiveAttendance({
      bookingIds: [UUID_A],
      reason: '误判核实',
      operatorName: '管理员',
      actorUserId: 'u-1',
    });

    expect(res.waivedCount).toBe(1);
    expect(res.banLifted).toBe(true);
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'ban.waive' }),
    );
    expect(JSON.stringify(executed.mock.calls)).toContain('误判核实');
  });

  it('waiveAttendance：守约场次不可豁免', async () => {
    const executed = jest.fn().mockResolvedValueOnce([
      {
        booking_id: UUID_A,
        verdict: 'on_time',
        waived_at: null,
        booking_date: '2026-09-25',
        booking_type: 'streamer',
        streamer_sph_id: 'sphX',
        streamer_nickname: '甲主播',
      },
    ]);
    const service = liveServiceWith(executed);
    await expect(
      service.waiveAttendance({ bookingIds: [UUID_A], reason: '误判' }),
    ).rejects.toThrow('守约场次');
  });
});

describe('#15 直播改判 — 人工原因', () => {
  let service: LiveAttendanceService;
  let mockDb: {
    select: jest.Mock;
    from: jest.Mock;
    where: jest.Mock;
    limit: jest.Mock;
    execute: jest.Mock;
  };

  beforeEach(() => {
    mockDb = {
      select: jest.fn().mockReturnThis(),
      from: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      limit: jest
        .fn()
        .mockResolvedValue([{ id: 'b-1', sphId: 'sphA', nickname: '甲主播' }]),
      execute: jest.fn().mockResolvedValue([]),
    };
    service = new LiveAttendanceService(
      fake(mockDb),
      fake({}),
      fake({ ensureExists: jest.fn().mockResolvedValue(undefined) }),
    );
  });

  it('只标注原因不改判：更新 reason 并返回原判定', async () => {
    mockDb.execute
      .mockResolvedValueOnce([{ verdict: 'late' }])
      .mockResolvedValueOnce([]);
    const res = await service.updateAttendance('b-1', { reason: '堵车' }, '管理员');
    expect(res.message).toBe('人工原因已更新');
    expect(res.verdict).toBe('late');
    expect(JSON.stringify(mockDb.execute.mock.calls)).toContain('堵车');
    // 只标注原因不应触发守约/迟到计数校正
    expect(JSON.stringify(mockDb.execute.mock.calls)).not.toContain(
      'streamer_score',
    );
  });

  it('改判 + 标注原因：verdict 与 reason 同时更新', async () => {
    mockDb.execute
      .mockResolvedValueOnce([{ verdict: 'on_time' }])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([]);
    const res = await service.updateAttendance(
      'b-1',
      { verdict: 'on_time', reason: '已核实守约' },
      '管理员',
    );
    expect(res.verdict).toBe('on_time');
    expect(JSON.stringify(mockDb.execute.mock.calls)).toContain('已核实守约');
  });

  it('无考勤行且只给原因 → 400（先有判定才能标注原因）', async () => {
    mockDb.execute.mockResolvedValueOnce([]);
    await expect(
      service.updateAttendance('b-1', { reason: '堵车' }, '管理员'),
    ).rejects.toThrow('该预约暂无考勤判定记录');
  });

  it('verdict 与 reason 全缺 → 400', async () => {
    await expect(service.updateAttendance('b-1', {}, '管理员')).rejects.toThrow(
      '请提供考勤状态或人工原因',
    );
  });
});

describe('#15 妆造录入 — 人工原因', () => {
  it('record：原因随录入写库（落库参数含原因，覆盖式更新）', async () => {
    const executed = jest.fn().mockResolvedValue([]);
    const db = {
      select: jest.fn().mockReturnThis(),
      from: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      limit: jest.fn().mockResolvedValue([
        {
          id: 'b1',
          bookingDate: '2026-09-20',
          slotIndex: 1,
          artistName: '妆造师A',
          associatedNickname: '甲主播',
          associatedSphId: 'sphA',
          status: 'confirmed',
        },
      ]),
      update: jest.fn().mockReturnThis(),
      set: jest.fn().mockReturnThis(),
      execute: executed,
    };
    const service = new MakeupAttendanceService(fake(db), fake({
      record: jest.fn().mockResolvedValue(undefined),
    }));

    // 档位 1 开始 13:00（2026-10-28 起）；到岗 13:05 → 迟到 5 分钟
    const res = await service.record('b1', '13:05', '管理员', 'u-1', '补妆超时');
    expect(res.verdict).toBe('late');
    expect(JSON.stringify(executed.mock.calls)).toContain('补妆超时');
  });
});

describe('#15 展示链路 — ScheduleCell 的人工原因', () => {
  it('getStreamerStatusMapQuery：考勤行的 reason 透出为 attendanceReason，未标注为 null', async () => {
    const executed = jest.fn().mockResolvedValueOnce([
      { booking_id: 'b1', verdict: 'breach', reason: '设备故障' },
      { booking_id: 'b2', verdict: 'late', reason: null },
    ]);
    const map = await getStreamerStatusMapQuery(
      fake({ execute: executed }),
      ['b1', 'b2'],
      ['2026-09-20'],
      false,
    );

    expect(map.get('b1')?.attendanceReason).toBe('设备故障');
    expect(map.get('b1')?.status).toBe('breach');
    expect(map.get('b2')?.attendanceReason).toBeNull();
    expect(map.get('b2')?.status).toBe('late');
  });
});

describe('#5 展示链路 — 解封与豁免记录', () => {
  it('listBanLiftRecords：ban_lift_record 的时间列必须是平台审计列 _created_at（写成 created_at 时线上 500，2026-09-28 实测）', async () => {
    const executed = jest
      .fn()
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([]);
    const service = new AdminScheduleService(
      fake({ execute: executed }),
      fake({}),
      fake({}),
      fake({}),
      fake({}),
    );
    const res = await service.listBanLiftRecords('makeup');
    expect(res.items).toEqual([]);
    expect(JSON.stringify(executed.mock.calls)).toContain('_created_at');
  });
});

describe('#5 直播月阶梯 — 已豁免场次不计分（单源计分）', () => {
  it('豁免 1 场违约后折算分降到 1，不再产生生效封禁', () => {
    const bans = computeActiveMonthlyBans(
      [
        { date: '2026-11-09', verdict: 'breach', waived: true },
        { date: '2026-11-05', verdict: 'late' },
        { date: '2026-11-11', verdict: 'late' },
      ],
      '2026-11-13',
      new Set(),
    );
    expect(bans).toEqual([]);
  });

  it('未豁免记录仍按 2 分触发 7 天阶梯封禁', () => {
    const bans = computeActiveMonthlyBans(
      [
        { date: '2026-11-09', verdict: 'breach' },
        { date: '2026-11-05', verdict: 'late' },
        { date: '2026-11-11', verdict: 'late' },
      ],
      '2026-11-13',
      new Set(),
    );
    expect(bans).toHaveLength(1);
    expect(bans[0]?.month).toBe('2026-11');
    expect(bans[0]?.banScore).toBe(2);
    expect(bans[0]?.banDays).toBe(7);
  });
});
