import { BadRequestException } from '@nestjs/common';
import type { PostgresJsDatabase } from '@server/platform';
import {
  formatBanScopeLabel,
  getSyncInfoQuery,
  listBanLiftRecordsQuery,
} from '@server/modules/admin-schedule/admin-panel-query';
import {
  resolveGroupLeader,
  searchStreamerBookingsQuery,
} from '@server/modules/admin-schedule/schedule-grid-query';

describe('admin-schedule extracted read-only query helpers', () => {
  describe('formatBanScopeLabel', () => {
    it('formats makeup count scope keys and live monthly tier scope keys', () => {
      expect(formatBanScopeLabel('makeup', 'count:4')).toBe('累计折算违约 4 分');
      expect(formatBanScopeLabel('makeup', 'legacy-key')).toBe('legacy-key');
      expect(formatBanScopeLabel('live', '2026-11:14')).toBe('2026-11 月阶梯封禁 14 天');
      expect(formatBanScopeLabel('live', 'unknown')).toBe('unknown');
    });
  });

  describe('resolveGroupLeader', () => {
    it('returns null on null/empty or unmatched group names', () => {
      expect(resolveGroupLeader(null)).toBeNull();
      expect(resolveGroupLeader('')).toBeNull();
      expect(resolveGroupLeader('不存在的运营组名称xyz')).toBeNull();
    });
  });

  describe('searchStreamerBookingsQuery', () => {
    it('returns empty list immediately for blank keywords without querying DB', async () => {
      const db = { select: jest.fn() } as unknown as PostgresJsDatabase;
      await expect(searchStreamerBookingsQuery(db, '2026-11-23', '   ')).resolves.toEqual([]);
      expect((db as unknown as { select: jest.Mock }).select).not.toHaveBeenCalled();
    });

    it('rejects invalid or non-canonical weekStart dates', async () => {
      const db = { select: jest.fn() } as unknown as PostgresJsDatabase;
      await expect(
        searchStreamerBookingsQuery(db, '2026-02-31', '苏晚晴'),
      ).rejects.toBeInstanceOf(BadRequestException);
      await expect(
        searchStreamerBookingsQuery(db, undefined, '苏晚晴'),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('maps null roomName to fallback label', async () => {
      const limit = jest.fn().mockResolvedValue([
        {
          bookingId: 'b-1',
          roomId: 'r-1',
          roomName: null,
          bookingDate: '2026-11-24',
          startHour: 14,
          endHour: 16,
          streamerNickname: '小鹿',
          streamerSphId: 'sph-1',
          status: 'confirmed',
        },
      ]);
      const db = {
        select: jest.fn().mockReturnValue({
          from: jest.fn().mockReturnValue({
            leftJoin: jest.fn().mockReturnValue({
              where: jest.fn().mockReturnValue({
                orderBy: jest.fn().mockReturnValue({ limit }),
              }),
            }),
          }),
        }),
      } as unknown as PostgresJsDatabase;

      const items = await searchStreamerBookingsQuery(db, '2026-11-23', '小鹿%');
      expect(items).toHaveLength(1);
      expect(items[0].roomName).toBe('未知直播间');
    });
  });

  describe('getSyncInfoQuery', () => {
    it('aggregates dataset sync watermarks and computes latest lastSyncTime', async () => {
      const t1 = new Date('2026-11-25T08:00:00.000Z');
      const t2 = new Date('2026-11-26T02:30:00.000Z');
      const db = {
        select: jest.fn().mockReturnValue({
          from: jest.fn().mockResolvedValue([
            {
              id: 'scores',
              lastSyncAt: t1,
              lastStatus: 'success',
              lastMessage: 'ok',
            },
            {
              id: 'weekly_revenue',
              lastSyncAt: t2,
              lastStatus: 'failed',
              lastMessage: 'timeout',
            },
          ]),
        }),
      } as unknown as PostgresJsDatabase;

      const info = await getSyncInfoQuery(db);
      expect(info.lastSyncTime).toBe(t2.toISOString());
      expect(info.datasets.find((d) => d.dataset === 'scores')).toEqual({
        dataset: 'scores',
        lastSyncTime: t1.toISOString(),
        status: 'success',
        message: 'ok',
      });
      expect(info.datasets.find((d) => d.dataset === 'weekly_revenue')).toEqual({
        dataset: 'weekly_revenue',
        lastSyncTime: t2.toISOString(),
        status: 'failed',
        message: 'timeout',
      });
    });

    it('returns null lastSyncTime when sync table is empty', async () => {
      const db = {
        select: jest.fn().mockReturnValue({
          from: jest.fn().mockResolvedValue([]),
        }),
      } as unknown as PostgresJsDatabase;

      const info = await getSyncInfoQuery(db);
      expect(info.lastSyncTime).toBeNull();
      expect(info.datasets.every((d) => d.lastSyncTime === null && d.status === null)).toBe(true);
    });
  });

  describe('listBanLiftRecordsQuery', () => {
    it('merges unban + makeup waive + live waive sorted newest first with fallbacks', async () => {
      const execute = jest
        .fn()
        .mockResolvedValueOnce([
          {
            id: 'lift-1',
            domain: 'makeup',
            sph_id: 'sph-1',
            nickname: '小鹿',
            scope_key: 'count:4',
            lifted_by: null,
            reason: null,
            _created_at: '2026-11-24T10:00:00.000Z',
          },
        ])
        .mockResolvedValueOnce([
          {
            booking_id: 'mb-1',
            waived_by: '管理员A',
            waive_reason: '系统误判',
            waive_image_url: 'https://img/1.png',
            waived_at: '2026-11-26T09:00:00.000Z',
            booking_date: '2026-11-25',
            slot_name: '第1档 13:00-14:30',
            associated_nickname: '小花',
            associated_sph_id: 'sph-2',
          },
        ])
        .mockResolvedValueOnce([
          {
            booking_id: 'lb-1',
            waived_by: '管理员B',
            waive_reason: '设备故障',
            waive_image_url: null,
            waived_at: '2026-11-25T12:00:00.000Z',
            booking_date: '2026-11-25',
            start_hour: 9,
            end_hour: 12,
            streamer_nickname: '小月',
            streamer_sph_id: 'sph-3',
          },
        ]);
      const db = { execute } as unknown as PostgresJsDatabase;

      const { items } = await listBanLiftRecordsQuery(db);
      expect(execute).toHaveBeenCalledTimes(3);
      expect(items.map((item) => item.id)).toEqual([
        'makeup-waive-mb-1',
        'live-waive-lb-1',
        'lift-1',
      ]);
      expect(items[1].scopeLabel).toBe('2026-11-25 09:00-12:00');
      expect(items[2]).toMatchObject({
        scopeLabel: '累计折算违约 4 分',
        reason: '（未填写原因）',
        operatorName: '管理员',
      });
    });

    it('skips makeup waive query when domain is live', async () => {
      const execute = jest
        .fn()
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([]);
      const db = { execute } as unknown as PostgresJsDatabase;

      const { items } = await listBanLiftRecordsQuery(db, 'live');
      expect(execute).toHaveBeenCalledTimes(2);
      expect(items).toEqual([]);
    });
  });
});
