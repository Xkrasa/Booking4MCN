import {
  clipMaintenanceBlockToDate,
  getMaintenanceBlockHours,
  formatMaintenanceRange,
  isValidMakeupArtistSlotId,
  maintenanceBlockOverlapsDay,
  MAINTENANCE_TYPE_LABELS,
  resolveMakeupArtistSlotId,
  resolveMakeupArtistSlotLabel,
} from '@shared/room-maintenance';
import { RoomMaintenanceService } from '@server/modules/room-maintenance/room-maintenance.service';
import { fake } from '../helpers/test-doubles';
import { getBookingDaySegments, minutesOverlap } from '@shared/time-interval';
import {
  MAKEUP_SLOTS,
  MAKEUP_SLOT_MINUTES,
  MAKEUP_SLOT_START_MINUTES,
  formatMakeupSlotLabel,
  getMakeupSlotTimeRange,
} from '@shared/makeup-booking';
import { DEBUG_SLOTS, DEBUG_SLOT_MINUTES } from '@shared/debug-booking';

/**
 * 房间维保（OOO）时间计算测试：
 * - 跨午夜预约拆段（维保拦截按日逐段判定）
 * - 分钟区间重叠判定（半开区间，边界相接不重叠）
 * - 维保块覆盖小时集合（日历渲染）
 * - 妆造档位分钟区间与档位开始时间一致性
 */
describe('房间维保 - 跨午夜拆段与区间重叠', () => {
  describe('getBookingDaySegments', () => {
    it('普通时段（同日）拆为单段', () => {
      const segs = getBookingDaySegments('2026-08-21', 13, 17);
      expect(segs).toEqual([{ date: '2026-08-21', startMinute: 780, endMinute: 1020 }]);
    });

    it('跨午夜时段（20:00-02:00）拆为当日尾段 + 次日头段', () => {
      const segs = getBookingDaySegments('2026-08-21', 20, 2);
      expect(segs).toHaveLength(2);
      expect(segs[0]).toEqual({ date: '2026-08-21', startMinute: 1200, endMinute: 1440 });
      expect(segs[1]).toEqual({ date: '2026-08-22', startMinute: 0, endMinute: 120 });
    });

    it('跨午夜拆段跨月边界（8 月末 -> 9 月初）', () => {
      const segs = getBookingDaySegments('2026-08-31', 22, 4);
      expect(segs[1].date).toBe('2026-09-01');
    });

    it('整天时段（0-24）为单段全覆盖', () => {
      const segs = getBookingDaySegments('2026-08-21', 0, 24);
      expect(segs).toEqual([{ date: '2026-08-21', startMinute: 0, endMinute: 1440 }]);
    });
  });

  describe('minutesOverlap（半开区间）', () => {
    it('相交重叠', () => {
      expect(minutesOverlap(660, 750, 700, 800)).toBe(true);
    });

    it('包含关系重叠', () => {
      expect(minutesOverlap(600, 900, 660, 750)).toBe(true);
      expect(minutesOverlap(660, 750, 600, 900)).toBe(true);
    });

    it('边界相接不重叠（end == start）', () => {
      expect(minutesOverlap(660, 750, 750, 855)).toBe(false);
    });

    it('完全不相交', () => {
      expect(minutesOverlap(0, 360, 660, 750)).toBe(false);
    });
  });

  describe('getMaintenanceBlockHours（日历小时覆盖）', () => {
    const block = (start: number, end: number) => ({
      id: 'm1',
      roomType: 'live' as const,
      roomId: 'r1',
      roomName: 'A1',
      startMinute: start,
      endMinute: end,
      maintenanceType: 'repair' as const,
      reason: '测试',
    });

    it('整小时维保覆盖对应小时', () => {
      expect(getMaintenanceBlockHours(block(780, 1020))).toEqual(new Set([13, 14, 15, 16]));
    });

    it('半点边界按实际覆盖取小时（14:30-16:00 覆盖 14/15，不含 16 点整格）', () => {
      expect(getMaintenanceBlockHours(block(870, 960))).toEqual(new Set([14, 15]));
    });

    it('全天维保覆盖 0-23', () => {
      expect(getMaintenanceBlockHours(block(0, 1440)).size).toBe(24);
    });
  });

  describe('妆造档位分钟区间', () => {
    it('各档位区间与开始时间一致', () => {
      for (const idx of [1, 2, 3, 4, 5]) {
        expect(MAKEUP_SLOT_MINUTES[idx].start).toBe(MAKEUP_SLOT_START_MINUTES[idx]);
      }
    });

    it('相邻档位区间互不重叠（留有转场间隙）', () => {
      for (let i = 1; i < 5; i++) {
        expect(minutesOverlap(
          MAKEUP_SLOT_MINUTES[i].start,
          MAKEUP_SLOT_MINUTES[i].end,
          MAKEUP_SLOT_MINUTES[i + 1].start,
          MAKEUP_SLOT_MINUTES[i + 1].end,
        )).toBe(false);
      }
    });

    /**
     * 与调试域同一形态：展示文案由分钟区间派生，「与既有展示串逐档一致」
     * 是防漂移的钉子（单边改动即变红）。
     */
    it('档位时段文案由分钟区间派生，五档逐档写死', () => {
      // 与调试域同一形态：写死文案 + 另一条一致性断言（单靠后者，两侧一起改错不会红）
      const expected = [
        '第1档 13:00-14:30',
        '第2档 14:40-16:10',
        '第3档 16:20-17:50',
        '第4档 18:30-20:00',
        '第5档 20:10-21:40',
      ];
      expected.forEach((label, index) => {
        expect(formatMakeupSlotLabel(index + 1)).toBe(label);
      });
      expect(getMakeupSlotTimeRange(1)).toBe('13:00-14:30');
    });

    it('档位派生文案与既有展示串逐档一致', () => {
      for (const slot of MAKEUP_SLOTS) {
        expect(formatMakeupSlotLabel(slot.index)).toBe(slot.name);
      }
    });

    it('未知档位返回空串——不把非法档号伪装成合法显示', () => {
      expect(formatMakeupSlotLabel(0)).toBe('');
      expect(formatMakeupSlotLabel(6)).toBe('');
      expect(getMakeupSlotTimeRange(0)).toBe('');
      // 接口缺字段时运行期可能拿到 undefined（类型层不可见），与调试域同口径
      expect(formatMakeupSlotLabel(undefined as unknown as number)).toBe('');
    });
  });

  describe('展示辅助', () => {
    it('formatMaintenanceRange 输出 HH:mm-HH:mm', () => {
      expect(formatMaintenanceRange(660, 750)).toBe('11:00-12:30');
      expect(formatMaintenanceRange(0, 1440)).toBe('00:00-24:00');
    });

    it('MAINTENANCE_TYPE_LABELS 覆盖六种维保类型（含人员调休 leave，#9）', () => {
      expect(Object.keys(MAINTENANCE_TYPE_LABELS).sort()).toEqual(
        ['acoustic', 'cleaning', 'closed', 'leave', 'repair', 'reserved'],
      );
      expect(MAINTENANCE_TYPE_LABELS.leave).toBe('调休');
    });
  });

  describe('maintenanceBlockOverlapsDay（调试档期暂停命中）', () => {
    const onDay = (date: string, startMinute: number, endMinute: number) => ({
      startDate: date,
      endDate: date,
      startMinute,
      endMinute,
    });
    const hitSlot = (
      block: Parameters<typeof maintenanceBlockOverlapsDay>[0],
      date: string,
      slotIndex: number,
    ) => {
      const range = DEBUG_SLOT_MINUTES[slotIndex];
      return maintenanceBlockOverlapsDay(block, date, range.start, range.end);
    };

    it('单档暂停：只命中该档位，相邻档位不受影响', () => {
      const slot5 = DEBUG_SLOT_MINUTES[5]; // 19:00-20:00
      const block = onDay('2026-09-26', slot5.start, slot5.end);
      expect(hitSlot(block, '2026-09-26', 5)).toBe(true);
      expect(hitSlot(block, '2026-09-26', 4)).toBe(false);
      expect(hitSlot(block, '2026-09-26', 6)).toBe(false);
    });

    it('端点相接不算命中（暂停 18:00-19:00 不影响 19:00 档）', () => {
      const slot4 = DEBUG_SLOT_MINUTES[4]; // 18:00-19:00
      const slot5 = DEBUG_SLOT_MINUTES[5]; // 19:00-20:00
      const block = onDay('2026-09-26', slot4.start, slot4.end);
      expect(hitSlot(block, '2026-09-26', 5)).toBe(false);
      expect(hitSlot(block, '2026-09-26', 4)).toBe(true);
    });

    it('整天暂停（15:00-24:00）命中当日全部 9 个档位', () => {
      const first = DEBUG_SLOT_MINUTES[1];
      const last = DEBUG_SLOT_MINUTES[9];
      const block = onDay('2026-09-26', first.start, last.end);
      for (const slot of DEBUG_SLOTS) {
        expect(hitSlot(block, '2026-09-26', slot.index)).toBe(true);
      }
    });

    it('跨日期暂停：首日按录入区间、中间日整天、末日按录入区间', () => {
      // 2026-09-25 23:00 起，持续到 2026-09-27 16:00
      const block = {
        startDate: '2026-09-25',
        endDate: '2026-09-27',
        startMinute: 1380,
        endMinute: 16 * 60,
      };
      // 首日：23:00-24:00 → 命中第 9 档，不命中第 8 档（端点相接）
      expect(hitSlot(block, '2026-09-25', 9)).toBe(true);
      expect(hitSlot(block, '2026-09-25', 8)).toBe(false);
      // 中间日：整天封闭 → 全部命中
      for (const slot of DEBUG_SLOTS) {
        expect(hitSlot(block, '2026-09-26', slot.index)).toBe(true);
      }
      // 末日：00:00-16:00 → 命中第 1 档，不命中第 2 档
      expect(hitSlot(block, '2026-09-27', 1)).toBe(true);
      expect(hitSlot(block, '2026-09-27', 2)).toBe(false);
    });

    it('暂停区间之外的自然日不命中', () => {
      const block = onDay('2026-09-26', 0, 1440);
      expect(hitSlot(block, '2026-09-25', 1)).toBe(false);
      expect(hitSlot(block, '2026-09-27', 9)).toBe(false);
    });
  });

  describe('clipMaintenanceBlockToDate & RoomMaintenanceService 跨日裁剪', () => {
    it('跨多日且 startMinute > endMinute 时，首日/中间日/尾日各自裁剪为合法半开区间', () => {
      const block = {
        startDate: '2026-09-25',
        endDate: '2026-09-27',
        startMinute: 23 * 60,
        endMinute: 16 * 60,
      };
      expect(clipMaintenanceBlockToDate(block, '2026-09-24')).toBeNull();
      expect(clipMaintenanceBlockToDate(block, '2026-09-25')).toEqual({
        startMinute: 1380,
        endMinute: 1440,
      });
      expect(clipMaintenanceBlockToDate(block, '2026-09-26')).toEqual({
        startMinute: 0,
        endMinute: 1440,
      });
      expect(clipMaintenanceBlockToDate(block, '2026-09-27')).toEqual({
        startMinute: 0,
        endMinute: 960,
      });
      expect(clipMaintenanceBlockToDate(block, '2026-09-28')).toBeNull();
    });

    it('RoomMaintenanceService.getBlocksForDate / getBlocksForDates 对跨日记录按日裁剪且解析化妆台展示名', async () => {
      const rows = [
        {
          id: 'm-cross',
          room_type: 'live',
          room_id: 'room-1',
          room_name: '1号直播间',
          start_date: '2026-09-25',
          end_date: '2026-09-27',
          start_minute: 23 * 60,
          end_minute: 16 * 60,
          maintenance_type: 'repair',
          reason: '设备跨日检修',
          contact_person: null,
          status: 'active',
          created_by: null,
          created_at: new Date(),
        },
        {
          id: 'm-artist',
          room_type: 'artist',
          room_id: 'artist_a',
          room_name: null,
          start_date: '2026-09-26',
          end_date: '2026-09-26',
          start_minute: 780,
          end_minute: 870,
          maintenance_type: 'leave',
          reason: '休假',
          contact_person: null,
          status: 'active',
          created_by: null,
          created_at: new Date(),
        },
      ];
      const service = new RoomMaintenanceService(
        fake({ execute: jest.fn().mockResolvedValue(rows) }),
      );

      const midDay = await service.getBlocksForDate('2026-09-26');
      expect(midDay.items.find((b) => b.id === 'm-cross')).toMatchObject({
        startMinute: 0,
        endMinute: 1440,
      });
      expect(midDay.items.find((b) => b.id === 'm-artist')).toMatchObject({
        roomName: '化妆台 A (妆造师A)',
        startMinute: 780,
        endMinute: 870,
      });

      const batch = await service.getBlocksForDates(['2026-09-25', '2026-09-26', '2026-09-27']);
      expect(batch['2026-09-25'].find((b) => b.id === 'm-cross')).toMatchObject({
        startMinute: 1380,
        endMinute: 1440,
      });
      expect(batch['2026-09-26'].find((b) => b.id === 'm-cross')).toMatchObject({
        startMinute: 0,
        endMinute: 1440,
      });
      expect(batch['2026-09-27'].find((b) => b.id === 'm-cross')).toMatchObject({
        startMinute: 0,
        endMinute: 960,
      });
    });

    it('化妆台单源 helper 正确映射标识与展示名', () => {
      expect(resolveMakeupArtistSlotId('妆造师A')).toBe('artist_a');
      expect(resolveMakeupArtistSlotId('artist_b')).toBe('artist_b');
      expect(resolveMakeupArtistSlotLabel('artist_a')).toBe('化妆台 A (妆造师A)');
      expect(resolveMakeupArtistSlotLabel('unknown')).toBeNull();
      expect(isValidMakeupArtistSlotId('artist_a')).toBe(true);
      expect(isValidMakeupArtistSlotId('妆造师B')).toBe(true);
      expect(isValidMakeupArtistSlotId('artist_z')).toBe(false);
    });
  });

});



