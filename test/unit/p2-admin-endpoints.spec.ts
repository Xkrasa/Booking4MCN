import { BadRequestException } from '@nestjs/common';
import { listLiveAttendanceByDate } from '@server/modules/live-attendance/live-attendance-query';
import { getMakeupStreamerLedger } from '@server/modules/makeup-attendance/makeup-ledger-query';
import { listCancelLogsQuery } from '@server/modules/admin-schedule/admin-panel-query';
import { fake } from '../helpers/test-doubles';

describe('P2 后端新增/升级查询接口回归测试', () => {
  describe('listLiveAttendanceByDate', () => {
    it('非法日期格式直接抛 400', async () => {
      const mockDb = { select: jest.fn(), execute: jest.fn() };
      await expect(
        listLiveAttendanceByDate(fake(mockDb), '2026/11/01'),
      ).rejects.toThrow(BadRequestException);
    });

    it('当日无已确认预约时不额外查 attendance_log', async () => {
      const chain: Record<string, jest.Mock> = {};
      chain.from = jest.fn().mockReturnValue(chain);
      chain.leftJoin = jest.fn().mockReturnValue(chain);
      chain.where = jest.fn().mockReturnValue(chain);
      chain.orderBy = jest.fn().mockResolvedValue([]);
      const mockDb = {
        select: jest.fn().mockReturnValue(chain),
        execute: jest.fn(),
      };
      const res = await listLiveAttendanceByDate(fake(mockDb), '2026-11-20');
      expect(res).toEqual({ date: '2026-11-20', items: [] });
      expect(mockDb.execute).not.toHaveBeenCalled();
    });

    it('合并预约与考勤判定，映射 absent -> breach 并保留 waived 标记', async () => {
      const chain: Record<string, jest.Mock> = {};
      chain.from = jest.fn().mockReturnValue(chain);
      chain.leftJoin = jest.fn().mockReturnValue(chain);
      chain.where = jest.fn().mockReturnValue(chain);
      chain.orderBy = jest.fn().mockResolvedValue([
        {
          id: 'b-1',
          bookingDate: '2026-11-20',
          startHour: 14,
          endHour: 16,
          roomName: '直播间1',
          streamerNickname: '主播甲',
          streamerSphId: 'sph-1',
          operatorName: '运营A',
          bookingType: 'streamer',
        },
        {
          id: 'b-2',
          bookingDate: '2026-11-20',
          startHour: 18,
          endHour: 20,
          roomName: '直播间2',
          streamerNickname: '主播乙',
          streamerSphId: 'sph-2',
          operatorName: '运营B',
          bookingType: 'trial',
        },
      ]);
      const mockDb = {
        select: jest.fn().mockReturnValue(chain),
        execute: jest.fn().mockResolvedValue([
          {
            booking_id: 'b-1',
            verdict: 'absent',
            reason: '临时有事',
            waived_at: '2026-11-21T00:00:00.000Z',
          },
        ]),
      };
      const res = await listLiveAttendanceByDate(fake(mockDb), '2026-11-20');
      expect(res.items).toHaveLength(2);
      expect(res.items[0]).toMatchObject({
        bookingId: 'b-1',
        verdict: 'breach',
        reason: '临时有事',
        waived: true,
      });
      expect(res.items[1]).toMatchObject({
        bookingId: 'b-2',
        verdict: null,
        waived: false,
      });
    });
  });

  describe('getMakeupStreamerLedger', () => {
    it('空关键词返回 found=false 且不查库', async () => {
      const mockDb = { execute: jest.fn() };
      const res = await getMakeupStreamerLedger(fake(mockDb), '   ');
      expect(res.found).toBe(false);
      expect(mockDb.execute).not.toHaveBeenCalled();
    });

    it('排除已豁免场次计分并识别系统自动封禁与手动全站封禁', async () => {
      const mockDb = {
        execute: jest
          .fn()
          // 1. identity exact lookup
          .mockResolvedValueOnce([{ nickname: '主播庚', sph_id: 'sph-demo' }])
          // 2. makeup attendance non-normal records
          .mockResolvedValueOnce([
            {
              booking_id: 'm-1',
              booking_date: '2026-11-18',
              slot_index: 2,
              slot_name: '第2档 14:40-16:10',
              artist_name: '妆造师A',
              verdict: 'breach',
              reason: '未到场',
              waived_at: null,
              waived_by: null,
              waive_reason: null,
              waive_image_url: null,
            },
            {
              booking_id: 'm-2',
              booking_date: '2026-11-10',
              slot_index: 1,
              slot_name: '第1档 13:00-14:30',
              artist_name: '妆造师A',
              verdict: 'breach',
              reason: '系统误判',
              waived_at: '2026-11-11T08:00:00.000Z',
              waived_by: '管理员',
              waive_reason: '核实豁免',
              waive_image_url: null,
            },
            {
              booking_id: 'm-3',
              booking_date: '2026-11-05',
              slot_index: 3,
              slot_name: '第3档 16:20-17:50',
              artist_name: '妆造师B',
              verdict: 'late',
              reason: null,
              waived_at: null,
              waived_by: null,
              waive_reason: null,
              waive_image_url: null,
            },
            {
              booking_id: 'm-4',
              booking_date: '2026-11-01',
              slot_index: 4,
              slot_name: '第4档 18:30-20:00',
              artist_name: '妆造师B',
              verdict: 'late',
              reason: null,
              waived_at: null,
              waived_by: null,
              waive_reason: null,
              waive_image_url: null,
            },
          ])
          // 3. makeup_streamer_ban lookup
          .mockResolvedValueOnce([
            { banned_by: '管理员张三', ban_reason: '手动全站限制' },
          ]),
      };

      const res = await getMakeupStreamerLedger(fake(mockDb), '主播庚');
      expect(res.found).toBe(true);
      expect(res.nickname).toBe('主播庚');
      expect(res.sphId).toBe('sph-demo');
      // 1 未豁免 breach + 2 未豁免 late => banScore = 1 + floor(2/2) = 2
      expect(res.totalBreach).toBe(1);
      expect(res.totalLate).toBe(2);
      expect(res.banScore).toBe(2);
      expect(res.records).toHaveLength(4);
      expect(res.records[1]?.waived).toBe(true);
      expect(res.banned).toBe(true);
      expect(res.bannedLabel).toContain('管理员手动全站封禁');
    });
  });

  describe('listCancelLogsQuery 扩展域与时间维度', () => {
    const makeChain = (rows: Array<Record<string, unknown>>) => {
      const c: Record<string, jest.Mock> = {};
      c.from = jest.fn().mockReturnValue(c);
      c.leftJoin = jest.fn().mockReturnValue(c);
      c.where = jest.fn().mockResolvedValue(rows);
      return c;
    };

    it('includeDebug=true 且 dateBy=cancelledAt 时合并三域并按取消时间倒序排列', async () => {
      const liveRows = [
        {
          id: 'l-1',
          bookingDate: '2026-11-25',
          startHour: 14,
          endHour: 16,
          roomName: '直播间1',
          streamerNickname: '主播A',
          operatorName: '运营1',
          bookedBy: 'op1',
          recordedAt: new Date('2026-11-20T09:00:00.000Z'),
          cancelReason: '档期调整',
        },
      ];
      const makeupRows: Array<Record<string, unknown>> = [];
      const debugRows = [
        {
          id: 'd-1',
          bookingDate: '2026-11-22',
          slotName: '第1档 10:00-11:00',
          technicianName: '调试师甲',
          streamerNickname: '主播B',
          operatorName: '运营2',
          bookedBy: 'op2',
          recordedAt: new Date('2026-11-21T10:00:00.000Z'),
          cancelReason: '主播改期',
        },
      ];
      let idx = 0;
      const datasets = [liveRows, makeupRows, debugRows];
      const mockDb = {
        select: jest.fn().mockImplementation(() => {
          const rows = datasets[idx] ?? [];
          idx += 1;
          return makeChain(rows);
        }),
      };

      const res = await listCancelLogsQuery(fake(mockDb), {
        startDate: '2026-11-01',
        endDate: '2026-11-30',
        page: 1,
        pageSize: 10,
        domain: 'all',
        dateBy: 'cancelledAt',
        includeDebug: true,
      });

      expect(mockDb.select).toHaveBeenCalledTimes(3);
      expect(res.total).toBe(2);
      // d-1 取消时间更晚（11-21 vs 11-20），排在第一位
      expect(res.items[0]).toMatchObject({
        id: 'd-1',
        domain: 'debug',
        roomName: '调试师甲',
      });
      expect(res.items[1]).toMatchObject({
        id: 'l-1',
        domain: 'live',
      });
    });

    it('domain=debug 时仅查询 debugBooking 一张表', async () => {
      const mockDb = {
        select: jest.fn().mockReturnValue(
          makeChain([
            {
              id: 'd-only',
              bookingDate: '2026-11-22',
              slotName: '第2档',
              technicianName: '调试师乙',
              streamerNickname: '主播C',
              operatorName: '运营3',
              bookedBy: 'op3',
              recordedAt: new Date('2026-11-21T12:00:00.000Z'),
              cancelReason: '临时取消',
            },
          ]),
        ),
      };
      const res = await listCancelLogsQuery(fake(mockDb), {
        startDate: '2026-11-01',
        endDate: '2026-11-30',
        page: 1,
        pageSize: 10,
        domain: 'debug',
        dateBy: 'cancelledAt',
      });
      expect(mockDb.select).toHaveBeenCalledTimes(1);
      expect(res.items).toHaveLength(1);
      expect(res.items[0]?.domain).toBe('debug');
    });
  });
});
