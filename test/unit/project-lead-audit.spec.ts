import {
  isFridayOverrideWindow,
  isMakeupOverrideWindow,
  isDateBookable,
  getCurrentWeekMonday,
  getNextWeekMonday,
  getBeijingDateStr,
} from '@shared/booking-window';
import {
  recommendMakeupSlotByLiveStartHour,
  getMakeupSlotName,
  calcBanScore,
  judgeMakeupAttendance,
} from '@shared/makeup-booking';
import { canPairMakeupWithLive } from '@shared/combined-booking';
import { resolveReplacementOutcome } from '@shared/replacement';
import { groupScheduleForMobile } from '@shared/booking-grid';
import { buildUserProfile, resolveUserRoles } from '@server/common/roles';
import { resetStaffSnapshotForTests } from '@server/common/staff-registry';
import { seedStaffRoster } from './support/staff-roster';
import type { ScheduleResponse } from '@shared/admin-schedule';

describe('🔍 项目负责人全链路业务与边界深度审计测试', () => {
  describe('1. 直播时段与冲突抢占决策 (resolveReplacementOutcome)', () => {
    it('新主播评分严格高于原主播且 ≤ 6小时：允许替换 (replace)', () => {
      expect(resolveReplacementOutcome({ newScore: 85, occupantScores: [80], duration: 4 })).toBe(
        'replace',
      );
      expect(resolveReplacementOutcome({ newScore: 90, occupantScores: [89.9], duration: 6 })).toBe(
        'replace',
      );
    });

    it('新主播评分未胜出（低于或相等）：拒绝替换 (reject_score)', () => {
      expect(resolveReplacementOutcome({ newScore: 80, occupantScores: [85], duration: 4 })).toBe(
        'reject_score',
      );
      expect(resolveReplacementOutcome({ newScore: 80, occupantScores: [80], duration: 4 })).toBe(
        'reject_score',
      );
    });

    it('超长时段（> 6小时）：禁止抢占替换，必须走管理员人工审批 (reject_long_duration)', () => {
      expect(resolveReplacementOutcome({ newScore: 95, occupantScores: [70], duration: 7 })).toBe(
        'reject_long_duration',
      );
      expect(resolveReplacementOutcome({ newScore: 95, occupantScores: [70], duration: 8 })).toBe(
        'reject_long_duration',
      );
    });
  });

  describe('2. 妆造开播智能推荐与联动适用性 (recommendMakeupSlotByLiveStartHour & canPairMakeupWithLive)', () => {
    it('开播时间精准映射 5 大标准妆造档位', () => {
      // 档位整体后移（2026-10-28）：13:00-14:30 / 14:40-16:10 / 16:20-17:50 / 18:30-20:00 / 20:10-21:40
      // 规则：取「结束时间早于开播整点」的最大档位；15:00 及之前退回第 1 档
      expect(recommendMakeupSlotByLiveStartHour(13)).toBe(1);
      expect(recommendMakeupSlotByLiveStartHour(15)).toBe(1);
      // 16:00-17:00 -> 档位 2（14:40-16:10）
      expect(recommendMakeupSlotByLiveStartHour(16)).toBe(2);
      expect(recommendMakeupSlotByLiveStartHour(17)).toBe(2);
      // 18:00-19:00 -> 档位 3（16:20-17:50）
      expect(recommendMakeupSlotByLiveStartHour(18)).toBe(3);
      expect(recommendMakeupSlotByLiveStartHour(19)).toBe(3);
      // 20:00-21:00 -> 档位 4（18:30-20:00）
      expect(recommendMakeupSlotByLiveStartHour(20)).toBe(4);
      expect(recommendMakeupSlotByLiveStartHour(21)).toBe(4);
      // 22:00 及之后 -> 档位 5（20:10-21:40）
      expect(recommendMakeupSlotByLiveStartHour(22)).toBe(5);
    });

    it('联动适用性校验：单日单时段直播适用联动，多天或多时段不适用', () => {
      expect(
        canPairMakeupWithLive({
          bookingType: 'streamer',
          dateCount: 1,
          intervalCount: 1,
          durationHours: 4,
        }).ok,
      ).toBe(true);

      // 多天不适用
      expect(
        canPairMakeupWithLive({
          bookingType: 'streamer',
          dateCount: 3,
          intervalCount: 1,
          durationHours: 4,
        }).ok,
      ).toBe(false);

      // 零时段不适用
      expect(
        canPairMakeupWithLive({
          bookingType: 'streamer',
          dateCount: 1,
          intervalCount: 0,
          durationHours: 0,
        }).ok,
      ).toBe(false);
    });
  });

  describe('3. 考勤判定与违约封禁算分机制 (judgeMakeupAttendance & calcBanScore)', () => {
    it('迟到阈值 ≤ 15 分钟记迟到，> 15 分钟记违约', () => {
      const slot1Start = 11 * 60; // 660 min
      expect(judgeMakeupAttendance(slot1Start, slot1Start + 10)).toBe('late');
      expect(judgeMakeupAttendance(slot1Start, slot1Start + 15)).toBe('late');
      expect(judgeMakeupAttendance(slot1Start, slot1Start + 16)).toBe('breach');
      expect(judgeMakeupAttendance(slot1Start, slot1Start + 45)).toBe('breach');
    });

    it('违约折算评分：违约 1 次算 1 分，迟到 1 次算 0.5 分；累计 ≥ 2 分触发封禁', () => {
      expect(calcBanScore(0, 0)).toBe(0);
      expect(calcBanScore(1, 0)).toBe(1);
      expect(calcBanScore(0, 2)).toBe(1);
      expect(calcBanScore(2, 0)).toBe(2); // 违约 2 次 -> 2 分 (封禁)
      expect(calcBanScore(1, 2)).toBe(2); // 违约 1 次 + 迟到 2 次 -> 2 分 (封禁)
      expect(calcBanScore(0, 4)).toBe(2); // 迟到 4 次 -> 2 分 (封禁)
      expect(calcBanScore(1, 3)).toBe(2); // 违约 1 次 + 迟到 3 次 -> 1 + floor(1.5) = 2 (封禁)
    });
  });

  describe('4. 移动端分组排班数据聚合 (groupScheduleForMobile)', () => {
    it('根据房间 ID 准确过滤并按日期分组', () => {
      const weekDays = ['2026-08-24', '2026-08-25'];
      const dailySchedule: Record<string, ScheduleResponse> = {
        '2026-08-24': {
          rooms: [{ id: 'room-1', name: '直播间1' }],
          timeSlots: [
            {
              label: '09:00',
              bookings: [
                {
                  bookingId: 'b-1',
                  roomId: 'room-1',
                  startHour: 9,
                  endHour: 12,
                  streamerNickname: '主播A',
                  status: 'confirmed',
                  operatorName: '运营甲',
                  compositeScore: 0,
                  monthlyRevenue: 0,
                },
                {
                  bookingId: 'b-2',
                  roomId: 'room-2', // 其他房间
                  startHour: 9,
                  endHour: 12,
                  streamerNickname: '主播B',
                  status: 'confirmed',
                  operatorName: '运营乙',
                  compositeScore: 0,
                  monthlyRevenue: 0,
                },
              ],
            },
          ],
        },
        '2026-08-25': {
          rooms: [{ id: 'room-1', name: '直播间1' }],
          timeSlots: [],
        },
      };

      const groups = groupScheduleForMobile(weekDays, dailySchedule, 'room-1');
      expect(groups).toHaveLength(2);
      expect(groups[0].items).toHaveLength(1);
      expect(groups[0].items[0].cell.streamerNickname).toBe('主播A');
      expect(groups[1].items).toHaveLength(0);
    });
  });

  describe('5. 用户角色与权限体系 (buildUserProfile & 名册角色)', () => {
    beforeEach(() => {
      resetStaffSnapshotForTests();
      seedStaffRoster([
        { userId: 'some-artist-id', name: '许诺', roles: [{ role: 'makeup_artist' }] },
        { userId: 'normal-op-id', name: '普通运营张三', roles: [{ role: 'operator' }] },
      ]);
    });

    afterAll(() => {
      resetStaffSnapshotForTests();
    });

    it('管理员白名单用户正确赋予 admin 角色及全量权限', () => {
      const profile = buildUserProfile('1000000000000001', '管理员乙');
      expect(profile.roles).toContain('admin');
      expect(profile.permissions).toContain('schedule.admin');
      expect(profile.permissions).toContain('schedule.read');
    });

    it('妆造师按名册角色识别为 makeup_artist 并具备考勤判定权限', () => {
      expect(resolveUserRoles('some-artist-id')).toContain('makeup_artist');
      const profile = buildUserProfile('some-artist-id', '许诺');
      expect(profile.roles).toContain('makeup_artist');
      expect(profile.permissions).toContain('schedule.feedback');
    });

    it('普通运营用户被赋予 operator 角色', () => {
      const profile = buildUserProfile('normal-op-id', '普通运营张三');
      expect(profile.roles).toEqual(['operator']);
      expect(profile.permissions).toContain('live_booking.create');
      expect(profile.permissions).not.toContain('schedule.admin');
    });
  });
});
