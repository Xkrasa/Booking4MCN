import { BadRequestException } from '@nestjs/common';
import type { PostgresJsDatabase } from '@server/platform';
import { fake } from '../helpers/test-doubles';
import { assertNotMakeupBanned } from '@server/common/makeup-ban-guard';
import { MakeupBookingService } from '@server/modules/makeup-booking/makeup-booking.service';
import { RoomMaintenanceService } from '@server/modules/room-maintenance/room-maintenance.service';
import { assertNoBookingConflictForBatch } from '@server/modules/room-maintenance/maintenance-conflict-check';
import { ResourceAdminService } from '@server/modules/staff/resource-admin.service';
import {
  getAdminDebugSlotBoard,
  toggleAdminDebugSlot,
} from '@server/modules/debug-booking/debug-slot-admin';
import { resetStaffSnapshotForTests } from '@server/common/staff-registry';
import { seedDefaultStaffRoster } from './support/staff-roster';
import { debugBooking, debugSlotOpening } from '@server/database/schema';
import {
  resolveMakeupArtistNameBySlotId,
  resolveMakeupArtistSlotId,
} from '@shared/room-maintenance';

describe('P0/P1 管理端逻辑加固回归测试', () => {
  describe('手动全站封禁与妆造自动封禁隔离', () => {
    it('assertNotMakeupBanned 命中管理员手动全站封禁时提示全站封禁，不误报累计违约', async () => {
      const execute = jest.fn().mockResolvedValue([{ banned_by: '管理员乙' }]);
      const evaluateMakeupBan = jest.fn();
      await expect(
        assertNotMakeupBanned(
          {
            db: fake({ execute }),
            makeupAttendanceService: { evaluateMakeupBan },
          },
          'sph123',
          '测试主播',
        ),
      ).rejects.toThrow('该主播已被管理员全站封禁');
      expect(evaluateMakeupBan).not.toHaveBeenCalled();
    });

    it('unbanMakeup 拒绝经妆造入口解除管理员手动全站封禁', async () => {
      const execute = jest.fn().mockResolvedValueOnce([
        {
          id: 'ban-1',
          nickname: '主播甲',
          sph_id: 'sph1',
          banned_by: '管理员乙',
        },
      ]);
      const service = new MakeupBookingService(
        fake({ execute }),
        fake({}),
        fake({}),
        fake({}),
        fake({}),
        fake({}),
      );
      await expect(service.unbanMakeup('ban-1', '管理员')).rejects.toThrow(
        '管理员手动全站封禁',
      );
      expect(execute).toHaveBeenCalledTimes(1);
    });
  });

  describe('妆造工位精确匹配与调休预约冲突拦截', () => {
    it('resolveMakeupArtistSlotId 不再误匹配含字母 A/B 的普通姓名', () => {
      expect(resolveMakeupArtistSlotId('妆造师A')).toBe('artist_a');
      expect(resolveMakeupArtistSlotId('化妆台 B (妆造师B)')).toBe('artist_b');
      expect(resolveMakeupArtistSlotId('Amy')).toBe('Amy');
      expect(resolveMakeupArtistSlotId('Bob')).toBe('Bob');
      expect(resolveMakeupArtistNameBySlotId('artist_a')).toBe('妆造师A');
    });

    it('assertNoBookingConflictForBatch 拦截已有预约的妆造工位批量暂停', async () => {
      const chain: Record<string, unknown> = {};
      Object.assign(chain, {
        from: () => chain,
        where: () =>
          Promise.resolve([
            {
              artistName: '妆造师A',
              slotIndex: 2,
              associatedNickname: '主播小红',
            },
          ]),
      });
      const db = fake<PostgresJsDatabase>({
        select: () => chain,
      } as unknown as PostgresJsDatabase);

      await expect(
        assertNoBookingConflictForBatch(db, 'artist', '2026-11-26', [
          { roomId: 'artist_a', startMinute: 880, endMinute: 970 },
        ]),
      ).rejects.toThrow('妆造师A 所选档位已有预约（主播小红）');
    });
  });

  describe('维保台账过期自动归档', () => {
    it('end_date 早于北京今日的 active 记录对外归档为 finished', async () => {
      const execute = jest.fn().mockResolvedValue([
        {
          id: 'm-expired',
          room_type: 'live',
          room_id: 'r1',
          room_name: '1号房',
          start_date: '2020-01-01',
          end_date: '2020-01-02',
          start_minute: 0,
          end_minute: 1440,
          maintenance_type: 'repair',
          reason: '历史维保',
          contact_person: null,
          status: 'active',
          created_by: 'admin',
          created_at: new Date('2020-01-01T00:00:00Z'),
        },
      ]);
      const service = new RoomMaintenanceService(fake({ execute }));
      const res = await service.listMaintenance();
      expect(res.items[0]?.status).toBe('finished');
    });
  });

  describe('调试师周末未加开档位不被跨日调休误标为已暂停', () => {
    const SATURDAY = '2026-11-21';

    beforeEach(() => {
      resetStaffSnapshotForTests();
      seedDefaultStaffRoster();
    });

    afterAll(() => {
      resetStaffSnapshotForTests();
    });

    function makeDebugDeps(pausedSlots: number[]) {
      const reopened: Array<{ roomId: string; date: string; startMinute: number; endMinute: number }> = [];
      const inserted: Array<Record<string, unknown>> = [];
      const chain: Record<string, unknown> = {};
      let selected: unknown[] = [];
      Object.assign(chain, {
        from: (table: unknown) => {
          selected = table === debugSlotOpening || table === debugBooking ? [] : [];
          return chain;
        },
        where: () => chain,
        limit: () => chain,
        then: (resolve: (value: unknown[]) => unknown) =>
          Promise.resolve(selected).then(resolve),
      });
      const db = fake<PostgresJsDatabase>({
        select: () => chain,
        insert: () => ({
          values: (values: Record<string, unknown>) => {
            inserted.push(values);
            return { onConflictDoNothing: async () => undefined };
          },
        }),
      } as unknown as PostgresJsDatabase);
      const maintenance = fake<RoomMaintenanceService>({
        listPausedDebugSlots: async () => pausedSlots,
        reopenSlotRange: async (
          _rt: unknown,
          roomId: string,
          date: string,
          startMinute: number,
          endMinute: number,
        ) => {
          reopened.push({ roomId, date, startMinute, endMinute });
          return 1;
        },
      });
      return { deps: { db, maintenance }, reopened, inserted };
    }

    it('周末未加开但有跨日调休时仍展示 closed（休息），点击加开时顺带放开重叠调休', async () => {
      const { deps, reopened, inserted } = makeDebugDeps([1, 2]);
      const board = await getAdminDebugSlotBoard(deps, SATURDAY);
      const techA = board.technicians.find((t) => t.technicianId === 'debug_a');
      expect(techA?.slots.find((s) => s.slotIndex === 1)?.state).toBe('closed');

      const res = await toggleAdminDebugSlot(
        deps,
        { date: SATURDAY, technicianId: 'debug_a', slotIndex: 1 },
        { userId: 'u-admin', userName: '管理员' },
      );
      expect(res.state).toBe('open');
      expect(reopened).toHaveLength(1);
      expect(inserted).toHaveLength(1);
    });
  });

  describe('排班资源排序参数校验', () => {
    it('拒绝空列表与重复 ID', async () => {
      const service = new ResourceAdminService(fake({}), fake({}), fake({}));
      await expect(
        service.reorder({ kind: 'live', orderedIds: [] }, { userId: 'u1' }),
      ).rejects.toThrow(BadRequestException);
      await expect(
        service.reorder(
          { kind: 'live', orderedIds: ['r1', 'r1'] },
          { userId: 'u1' },
        ),
      ).rejects.toThrow('重复');
    });
  });
});
