import { readFileSync } from 'fs';
import { join } from 'path';
import { MakeupBookingService } from '@server/modules/makeup-booking/makeup-booking.service';

import { fake } from '../helpers/test-doubles';
/**
 * 2026-10-09 审查报告修复批次的行为测试。
 *
 * 覆盖（按拍板结论）：
 * - 审查 #3：改时段接口 bookingType 收紧为枚举校验；
 * - 决策 3A：妆造普通取消作废已录考勤（豁免口径），并触发封禁重算；
 * - 决策 1A / #11 / #7 的源码锚（替换式一行改动，配合 e2e 与全量回归锁定）。
 */

const BOOKING_ID = 'bk-makeup-audit';
const USER_ID = 'u-owner';

const readSrc = (rel: string) =>
  readFileSync(join(__dirname, '../..', rel), 'utf-8');

describe('ForceUpdateScheduleDto.bookingType — 枚举校验（审查 #3）', () => {
  it('改时段 DTO 的 bookingType 用 @IsEnum（此前 @IsString 可把任意类型写进 live_booking）', () => {
    const src = readSrc('server/dto/booking.dto.ts');
    const seg = src.slice(src.indexOf('export class ForceUpdateScheduleDto'));
    expect(seg).toContain('@IsEnum(BookingTypeEnum)');
    // 不得回退为自由字符串
    expect(seg).not.toMatch(/@IsString\(\)\s*\r?\n\s*@IsOptional\(\)\s*\r?\n\s*bookingType/);
  });
});

describe('妆造普通取消 — 作废已录考勤（决策3A）', () => {
  // 远期日期：未过档、非临期 → isNoShow=false，走作废分支
  const targetRow = {
    id: BOOKING_ID,
    bookingDate: '2026-12-31',
    slotIndex: 3,
    status: 'confirmed',
    bookedBy: USER_ID,
    operatorName: '运营甲',
    associatedNickname: '小鱼',
    associatedSphId: 'SPH1',
    artistName: '妆造师A',
    cancelReason: null,
  };

  function makeCancelService(waivedRows: unknown[]) {
    const evaluateMakeupBan = jest.fn().mockResolvedValue(undefined);
    const enqueue = jest.fn().mockResolvedValue(undefined);
    const auditRecord = jest.fn().mockResolvedValue(undefined);

    const selectChain = {
      from: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      limit: jest.fn().mockResolvedValue([targetRow]),
    };
    const tx = {
      update: jest.fn().mockReturnThis(),
      set: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      returning: jest.fn().mockResolvedValue([{ id: BOOKING_ID }]),
      // 作废 UPDATE 走 tx.execute，RETURNING 行数即作废条数
      execute: jest.fn().mockResolvedValue(waivedRows),
    };
    const db = {
      select: jest.fn(() => selectChain),
      transaction: jest.fn((fn: (t: unknown) => Promise<unknown>) => fn(tx)),
      execute: jest.fn().mockResolvedValue([]),
    };

    const service = new MakeupBookingService(
      fake(db),
      fake({}),
      fake({}),
      fake({ evaluateMakeupBan }),
      fake({ enqueue }),
      fake({ record: auditRecord }),
    );
    return { service, tx, evaluateMakeupBan, auditRecord };
  }

  it('已录考勤的预约被普通取消 → 考勤按豁免口径作废，并重算封禁', async () => {
    const { service, tx, evaluateMakeupBan, auditRecord } = makeCancelService([
      { booking_id: 'a-1' },
      { booking_id: 'a-2' },
    ]);

    const res = await service.cancelBooking(BOOKING_ID, USER_ID, '行程冲突');

    expect(res.success).toBe(true);
    expect(res.isNoShow).toBe(false);
    expect(res.message).toContain('已录考勤作废');
    // 预约行的考勤标签显式置空（作废语义），而不是 undefined（保留旧值）
    expect(tx.set).toHaveBeenCalledWith(
      expect.objectContaining({ attendanceStatus: null }),
    );
    // 作废后按提交后的事实重算封禁（折算分跌破门槛时内建纠偏自动清封禁行）
    expect(evaluateMakeupBan).toHaveBeenCalledTimes(1);
    expect(evaluateMakeupBan).toHaveBeenCalledWith('小鱼', 'SPH1');
    // 审计留作废计数
    expect(auditRecord).toHaveBeenCalledWith(
      expect.objectContaining({
        afterState: expect.objectContaining({ waivedAttendanceCount: 2 }),
      }),
    );
  });

  it('无已录考勤的普通取消 → 不触发封禁重算，提示保持原样', async () => {
    const { service, evaluateMakeupBan } = makeCancelService([]);

    const res = await service.cancelBooking(BOOKING_ID, USER_ID, '临时有事');

    expect(res.message).toBe('已取消');
    expect(evaluateMakeupBan).not.toHaveBeenCalled();
  });
});

describe('源码锚 — 一行式修复的回归锁定', () => {
  it('决策1A：直播三处落库统一走构造接缝，不再手拼运营名', () => {
    const src = readSrc('server/modules/live-booking/live-booking.service.ts');
    // 归一化下沉到 live-booking-command 之后，这条锚只守"接线还在"：
    // 普通创建 / 置换 / 联动三处都必须先算命令、再由同一个 values 构造器落库。
    // 具体取值规则由 test/unit/live-booking-command.spec.ts 直接锁住。
    expect(src.split('normalizeLiveBookingCommand(').length - 1).toBe(3);
    expect(src.split('liveBookingInsertValues(').length - 1).toBe(3);
  });

  it('决策1A：妆造创建落库使用归一化后的运营名', () => {
    const src = readSrc('server/modules/makeup-booking/makeup-booking.service.ts');
    expect(src).toContain('const resolvedOperatorName =');
    expect(src).toContain('operatorName: resolvedOperatorName');
  });

  it('审查#11：被置换记录的保留方匹配带时段条件', () => {
    const src = readSrc('server/modules/live-booking/live-booking.service.ts');
    expect(src).toContain('l.timeSlot === expectedSlot');
  });

  it('审查#7：取消记录查询有 92 天跨度上限', () => {
    const src = readSrc(
      'server/modules/admin-schedule/admin-schedule.controller.ts',
    );
    expect(src).toContain("diff(dayjs(start), 'day') > 92");
  });
});
