import { LiveAttendanceService } from '@server/modules/live-attendance/live-attendance.service';
import { MakeupAttendanceService } from '@server/modules/makeup-attendance/makeup-attendance.service';
import { AdminScheduleService } from '@server/modules/admin-schedule/admin-schedule.service';
import { resolveLiveBookingTypeLabel } from '@shared/booking-type-labels';

import { fake } from '../helpers/test-doubles';
/**
 * 管理数据面板四功能服务端测试：
 *  01 封禁违规明细 / 02 取消原因与取消记录 / 04 类型徽标词表
 */

const recentDate = (offsetDays: number): string =>
  new Date(Date.now() - offsetDays * 86400000).toISOString().slice(0, 10);

describe('管理数据面板增强 — 封禁违规明细', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-09-11T12:00:00+08:00'));
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  let service: LiveAttendanceService;
  let mockDb: Record<string, jest.Mock>;

  beforeEach(() => {
    mockDb = {
      select: jest.fn().mockReturnThis(),
      from: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      limit: jest.fn().mockResolvedValue([]),
      execute: jest.fn().mockResolvedValue([]),
    };
    service = new LiveAttendanceService(
      fake(mockDb),
      fake({ getLiveDurationMap: jest.fn() }),
      fake({ ensureExists: jest.fn() }),
    );
  });

  it('getBannedStreamersWithViolations: 月阶梯封禁项携带当月违规明细（过滤 on_time、按月匹配、日期升序）', async () => {
    const d2 = recentDate(2);
    const d1 = recentDate(4);
    const otherMonthDate = '2026-08-05';
    // getBannedStreamers 内三段查询
    mockDb.execute
      // listMonthlyLiveAttendanceRecords（首次调用，getBannedStreamers 内）
      .mockResolvedValueOnce([
        {
          sph_id: 'sphA',
          nickname: '主播A',
          operator_name: '运营甲',
          verdict: 'breach',
          breach_date: d1,
          start_hour: 14,
          end_hour: 18,
        },
        {
          sph_id: 'sphA',
          nickname: '主播A',
          operator_name: '运营甲',
          verdict: 'breach',
          breach_date: d2,
          start_hour: 19,
          end_hour: 21,
        },
        {
          sph_id: 'sphA',
          nickname: '主播A',
          operator_name: '运营甲',
          verdict: 'late',
          breach_date: d2,
          start_hour: 20,
          end_hour: 22,
        },
        {
          sph_id: 'sphA',
          nickname: '主播A',
          operator_name: '运营甲',
          verdict: 'on_time',
          breach_date: d2,
          start_hour: 10,
          end_hour: 12,
        },
        // 其他主播/其他月记录：不进入明细
        {
          sph_id: 'sphB',
          nickname: '主播B',
          operator_name: '运营乙',
          verdict: 'breach',
          breach_date: otherMonthDate,
          start_hour: 14,
          end_hour: 16,
        },
      ])
      // 豁免记录
      .mockResolvedValueOnce([])
      // 手动封禁表
      .mockResolvedValueOnce([])
      // 明细方法内的 listMonthlyLiveAttendanceRecords（第二次全量拉取）
      .mockResolvedValueOnce([
        {
          sph_id: 'sphA',
          nickname: '主播A',
          operator_name: '运营甲',
          verdict: 'breach',
          breach_date: d1,
          start_hour: 14,
          end_hour: 18,
        },
        {
          sph_id: 'sphA',
          nickname: '主播A',
          operator_name: '运营甲',
          verdict: 'breach',
          breach_date: d2,
          start_hour: 19,
          end_hour: 21,
        },
        {
          sph_id: 'sphA',
          nickname: '主播A',
          operator_name: '运营甲',
          verdict: 'late',
          breach_date: d2,
          start_hour: 20,
          end_hour: 22,
        },
        {
          sph_id: 'sphA',
          nickname: '主播A',
          operator_name: '运营甲',
          verdict: 'on_time',
          breach_date: d2,
          start_hour: 10,
          end_hour: 12,
        },
        {
          sph_id: 'sphB',
          nickname: '主播B',
          operator_name: '运营乙',
          verdict: 'breach',
          breach_date: otherMonthDate,
          start_hour: 14,
          end_hour: 16,
        },
      ]);

    const res = await service.getBannedStreamersWithViolations();
    const monthly = res.items.find(
      (i) => i.nickname === '主播A' && i.banType === 'monthly_auto',
    );
    expect(monthly).toBeDefined();
    expect(monthly?.banScore).toBe(2); // 2 breach + 1 late = 2 + floor(1/2) = 2 分
    expect(monthly?.violations).toHaveLength(3);
    expect(monthly?.violations?.[0]).toMatchObject({
      bookingDate: d1,
      startHour: 14,
      endHour: 18,
      verdict: 'breach',
      operatorName: '运营甲',
    });
    expect(monthly?.violations?.[2]?.verdict).toBe('late');
    // on_time 不出现在明细中
    expect(
      monthly?.violations?.some((v) => v.verdict === 'on_time'),
    ).toBe(false);
  });

  it('getBannedStreamersWithViolations: 无月阶梯封禁时不额外拉取明细', async () => {
    mockDb.execute
      .mockResolvedValueOnce([]) // liveStats 空
      .mockResolvedValueOnce([]) // 豁免
      .mockResolvedValueOnce([]); // 手动封禁
    const res = await service.getBannedStreamersWithViolations();
    expect(res.items).toHaveLength(0);
    // 仅 3 次查询，未追加明细拉取
    expect(mockDb.execute).toHaveBeenCalledTimes(3);
  });
});

describe('管理数据面板增强 — 妆造违规明细', () => {
  it('listMakeupViolations: 按真实落库词表过滤正常记录（映射为驼峰字段）', async () => {
    const mockDb = {
      execute: jest.fn().mockResolvedValue([
        {
          booking_date: '2026-09-01',
          slot_index: 2,
          slot_name: '14:00-16:00',
          artist_name: '许诺',
          verdict: 'breach',
          booking_id: 'b-1',
          reason: '设备故障',
          waived_at: null,
          waive_reason: null,
        },
        {
          booking_date: '2026-09-02',
          slot_index: 3,
          slot_name: '16:00-18:00',
          artist_name: '许诺',
          verdict: 'late',
          booking_id: 'b-2',
          reason: null,
          waived_at: '2026-09-28T00:00:00.000Z',
          waive_reason: '误判核实',
        },
      ]),
    };
    const service = new MakeupAttendanceService(fake(mockDb));
    const res = await service.listMakeupViolations('主播庚', 'sphA');
    expect(res).toHaveLength(2);
    expect(res[0]).toEqual({
      bookingId: 'b-1',
      bookingDate: '2026-09-01',
      slotIndex: 2,
      slotName: '14:00-16:00',
      artistName: '许诺',
      verdict: 'breach',
      waived: false,
      waiveReason: null,
      reason: '设备故障',
    });
    expect(res[1]?.verdict).toBe('late');
    // 豁免只加标记不改记录（#5）：已豁免场次保留在明细中并携带原因
    expect(res[1]?.waived).toBe(true);
    expect(res[1]?.waiveReason).toBe('误判核实');
    // 落库词表只有 normal/late/breach：drizzle sql 模板的参数化形式不断言文本，
    // 改钉服务源码的过滤谓词（删掉该谓词即红），与白名单接线锚点同形
    const serviceSource = require('fs').readFileSync(
      require('path').join(__dirname, '../../server/modules/makeup-attendance/makeup-attendance.service.ts'),
      'utf-8',
    );
    expect(serviceSource).toContain("verdict <> 'normal'");
    expect(serviceSource).not.toContain("verdict <> 'on_time'");
  });
});

describe('管理数据面板增强 — 取消记录面板', () => {
  it('listCancelLogs: live/makeup 合并、日期倒序、分页切片', async () => {
    const liveRows = [
      {
        id: 'l1',
        bookingDate: '2026-09-10',
        startHour: 14,
        endHour: 16,
        roomName: '直播间 1',
        streamerNickname: '主播A',
        operatorName: '运营甲',
        cancelReason: '档期冲突',
      },
      {
        id: 'l2',
        bookingDate: '2026-09-09',
        startHour: 10,
        endHour: 12,
        roomName: '直播间 2',
        streamerNickname: '主播B',
        operatorName: '运营乙',
        cancelReason: '审批驳回：评分不足',
      },
    ];
    const makeupRows = [
      {
        id: 'm1',
        bookingDate: '2026-09-11',
        slotName: '12:00-14:00',
        artistName: '许诺',
        roomName: '化妆间 1',
        associatedNickname: '主播A',
        operatorName: '运营甲',
        cancelReason: '[爽约·不足2小时取消] 临时有事',
      },
    ];
    // 每次调用 listCancelLogs 会消耗 2 次 db.select（Promise.all live + makeup）；
    // 用例内调了两次（page1 + page2），按调用序奇偶轮转返回
    const selectChain = (rows: Array<Record<string, unknown>>) => {
      const c: Record<string, jest.Mock> = {};
      c.from = jest.fn().mockReturnValue(c);
      c.leftJoin = jest.fn().mockReturnValue(c);
      c.where = jest.fn().mockResolvedValue(rows);
      return c;
    };
    let selectCallIndex = 0;
    const mockDb = {
      select: jest.fn().mockImplementation(() => {
        selectCallIndex += 1;
        return selectChain(selectCallIndex % 2 === 1 ? liveRows : makeupRows);
      }),
    };
    const service = new AdminScheduleService(
      fake(mockDb),
      fake({}),
      fake({}),
      fake({}),
      fake({}),
    );
    const res = await service.listCancelLogs({
      startDate: '2026-09-09',
      endDate: '2026-09-11',
      page: 1,
      pageSize: 2,
    });
    expect(res.total).toBe(3);
    expect(res.items).toHaveLength(2);
    // 日期倒序：09-11 妆造在前
    expect(res.items[0]).toMatchObject({
      id: 'm1',
      domain: 'makeup',
      slot: '12:00-14:00',
    });
    expect(res.items[1]?.domain).toBe('live');
    // 分页第 2 页
    const page2 = await service.listCancelLogs({
      startDate: '2026-09-09',
      endDate: '2026-09-11',
      page: 2,
      pageSize: 2,
    });
    expect(page2.items).toHaveLength(1);
    expect(page2.items[0]?.cancelReason).toBe('审批驳回：评分不足');
  });
});

describe('管理数据面板增强 — 类型徽标词表', () => {
  it('resolveLiveBookingTypeLabel: 未知类型兜底正式', () => {
    expect(resolveLiveBookingTypeLabel('trial')).toBe('新人试播');
    // 工单 13：与「调试预约」（占用调试师档期）区分，文案明确为「直播间调试/彩排」（占用直播间）
    expect(resolveLiveBookingTypeLabel('debug')).toBe('直播间调试/彩排');
    expect(resolveLiveBookingTypeLabel('short_video')).toBe('短视频');
    expect(resolveLiveBookingTypeLabel('streamer')).toBe('正常入会');
    expect(resolveLiveBookingTypeLabel(null)).toBe('正常入会');
    expect(resolveLiveBookingTypeLabel(undefined)).toBe('正常入会');
    expect(resolveLiveBookingTypeLabel('unknown_x')).toBe('正常入会');
  });
});
