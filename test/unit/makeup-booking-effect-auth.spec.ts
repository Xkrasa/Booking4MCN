import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { MakeupBookingService } from '@server/modules/makeup-booking/makeup-booking.service';
import { resetStaffSnapshotForTests } from '@server/common/staff-registry';
import { seedStaffRoster } from './support/staff-roster';

import { fake } from '../helpers/test-doubles';
const BOOKING_ID = 'bk-1';
const ADMIN_USER_ID = '1000000000000001';

interface TargetRow {
  status: string;
  bookedBy: string | null;
  operatorName: string | null;
  associatedSphId: string;
  artistName: string;
}

describe('MakeupBookingService.updateMakeupEffect — 反馈编辑归属授权', () => {
  let service: MakeupBookingService;
  let mockDb: {
    select: jest.Mock;
    from: jest.Mock;
    where: jest.Mock;
    limit: jest.Mock;
    update: jest.Mock;
    set: jest.Mock;
    returning: jest.Mock;
    execute: jest.Mock;
  };
  let mockMakeupAttendanceService: { evaluateMakeupBan: jest.Mock };

  /** 目标预约行（select 链第 1 次 limit 返回） */
  const targetRow = (overrides: Partial<TargetRow> = {}): TargetRow => ({
    status: 'confirmed',
    bookedBy: 'u-mao',
    operatorName: '管理员甲',
    associatedSphId: 'sph_demo_006',
    artistName: '妆造师A',
    ...overrides,
  });

  beforeEach(() => {
    mockDb = {
      select: jest.fn().mockReturnThis(),
      from: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      limit: jest.fn().mockResolvedValue([]),
      update: jest.fn().mockReturnThis(),
      set: jest.fn().mockReturnThis(),
      returning: jest.fn().mockResolvedValue([{ id: BOOKING_ID }]),
      execute: jest.fn().mockResolvedValue([]),
    };
    mockMakeupAttendanceService = {
      evaluateMakeupBan: jest.fn().mockResolvedValue(undefined),
    };
    // 妆造师身份来自名册（`makeup_artist` 角色挂在 userId 上）。
    // 只种 `u-pei`：其余用例用的 `u-zhu` / `u-mao` 在名册里没有角色，
    // 因此走「运营」分支——这正是那些用例要覆盖的路径。
    // 档位归属：2026-09-29 起**临时放宽**（不再比对名册展示名）。
    // `u-pei` 的名册展示名与 `targetRow` 的 artistName 曾要求一致（妆造师A），
    // 放宽后不一致也放行——「回归守护」用例专门覆盖该形态。
    resetStaffSnapshotForTests();
    seedStaffRoster([
      { userId: 'u-pei', name: '妆造师A', roles: [{ role: 'makeup_artist' }] },
    ]);
    service = new MakeupBookingService(
      fake(mockDb),
      fake({}),
      fake({}),
      fake(mockMakeupAttendanceService),
      fake({}),
      fake({}),
    );
  });

  it('现任责任运营（预约时 operatorName 匹配）可保存上镜图', async () => {
    mockDb.limit.mockResolvedValueOnce([
      targetRow({ operatorName: '郑七', bookedBy: 'u-mao' }),
    ]);

    const res = await service.updateMakeupEffect(
      BOOKING_ID,
      { onscreenImage: 'https://img.example/a.png' },
      'u-zhu',
      '郑七',
    );

    expect(res.success).toBe(true);
    expect(mockDb.update).toHaveBeenCalled();
    expect(mockDb.limit).toHaveBeenCalledTimes(1);
  });

  it('数仓现任责任运营（operatorName/bookedBy 均不匹配）可保存上镜图 — 国舞小栀 case', async () => {
    mockDb.limit
      .mockResolvedValueOnce([
        targetRow({ operatorName: '管理员甲', bookedBy: 'u-mao' }),
      ])
      .mockResolvedValueOnce([{ operator: '郑七' }]);

    const res = await service.updateMakeupEffect(
      BOOKING_ID,
      { onscreenImage: 'https://img.example/a.png' },
      'u-zhu',
      '郑七',
    );

    expect(res.success).toBe(true);
    expect(mockDb.update).toHaveBeenCalled();
  });

  it('无关运营被 403 拒绝（文案含责任运营口径）', async () => {
    mockDb.limit
      .mockResolvedValueOnce([
        targetRow({ operatorName: '管理员甲', bookedBy: 'u-mao' }),
      ])
      .mockResolvedValueOnce([{ operator: '管理员甲' }]);

    const promise = service.updateMakeupEffect(
      BOOKING_ID,
      { onscreenImage: 'https://img.example/a.png' },
      'u-zhu',
      '郑七',
    );
    await expect(promise).rejects.toBeInstanceOf(ForbiddenException);
    await expect(promise).rejects.toThrow(/仅创建人或责任运营/);
    expect(mockDb.update).not.toHaveBeenCalled();
  });

  it('bookedBy 本人可保存上镜图（不查数仓）', async () => {
    mockDb.limit.mockResolvedValueOnce([
      targetRow({ bookedBy: 'u-zhu', operatorName: '管理员甲' }),
    ]);

    const res = await service.updateMakeupEffect(
      BOOKING_ID,
      { onscreenImage: 'https://img.example/a.png' },
      'u-zhu',
      '郑七',
    );

    expect(res.success).toBe(true);
    expect(mockDb.limit).toHaveBeenCalledTimes(1);
  });

  it('管理员传 attendanceStatus 放行并同步考勤（不回归）', async () => {
    mockDb.limit
      .mockResolvedValueOnce([
        targetRow({ bookedBy: 'u-mao', operatorName: '管理员甲' }),
      ])
      .mockResolvedValueOnce([
        {
          id: BOOKING_ID,
          bookingDate: '2026-09-02',
          slotIndex: 0,
          artistName: '妆造师A',
          associatedNickname: '国舞小栀',
          associatedSphId: 'sph_demo_006',
        },
      ]);

    const res = await service.updateMakeupEffect(
      BOOKING_ID,
      { attendanceStatus: 'on_time' },
      ADMIN_USER_ID,
      '管理员甲',
    );

    expect(res.success).toBe(true);
    expect(mockDb.execute).toHaveBeenCalled();
    expect(mockMakeupAttendanceService.evaluateMakeupBan).toHaveBeenCalledWith(
      '国舞小栀',
      'sph_demo_006',
    );
  });

  it('妆造师传妆造效果图放行（不回归）', async () => {
    mockDb.limit.mockResolvedValueOnce([
      targetRow({ bookedBy: 'u-mao', operatorName: '管理员甲', artistName: '妆造师A' }),
    ]);

    const res = await service.updateMakeupEffect(
      BOOKING_ID,
      { makeupEffectImage: 'https://img.example/effect.png' },
      'u-pei',
      '妆造师A',
    );

    expect(res.success).toBe(true);
    expect(mockDb.update).toHaveBeenCalled();
  });

  it('妆造师写非本人档位考勤 → 403 拒绝', async () => {
    seedStaffRoster([
      { userId: 'u-pei', name: '妆造师A', roles: [{ role: 'makeup_artist' }] },
      { userId: 'u-other-artist', name: '妆造师B', roles: [{ role: 'makeup_artist' }] },
    ]);
    mockDb.limit.mockResolvedValueOnce([
      targetRow({ artistName: '妆造师A' }),
    ]);

    const promise = service.updateMakeupEffect(
      BOOKING_ID,
      { attendanceStatus: 'absent' },
      'u-other-artist',
      '妆造师B',
    );
    await expect(promise).rejects.toBeInstanceOf(ForbiddenException);
    await expect(promise).rejects.toThrow('仅可编辑本人档位的妆造反馈与考勤');
    expect(mockDb.update).not.toHaveBeenCalled();
  });

  it('名册展示名与预约 artistName 不同时，通过负责工位 artistSlots 归属放行', async () => {
    seedStaffRoster([
      {
        userId: 'u-pei',
        name: '许诺',
        artistSlots: '妆造师A,妆造师B',
        roles: [{ role: 'makeup_artist' }],
      },
    ]);
    mockDb.limit.mockResolvedValueOnce([
      targetRow({ artistName: '妆造师A' }),
    ]);

    const res = await service.updateMakeupEffect(
      BOOKING_ID,
      { makeupEffectImage: 'https://img.example/effect.png' },
      'u-pei',
      '许诺',
    );

    expect(res.success).toBe(true);
    expect(mockDb.update).toHaveBeenCalled();
  });

  it('名册展示名与预约 artistName 不一致且未配置 artistSlots → 403 拒绝', async () => {
    seedStaffRoster([
      { userId: 'u-pei', name: '许诺', roles: [{ role: 'makeup_artist' }] },
    ]);
    mockDb.limit.mockResolvedValueOnce([
      targetRow({ artistName: '妆造师A' }),
    ]);

    const promise = service.updateMakeupEffect(
      BOOKING_ID,
      { makeupEffectImage: 'https://img.example/effect.png' },
      'u-pei',
      '许诺',
    );
    await expect(promise).rejects.toBeInstanceOf(ForbiddenException);
    expect(mockDb.update).not.toHaveBeenCalled();
  });

  it('妆造师写本人档位考勤放行并记审计', async () => {
    seedStaffRoster([
      { userId: 'u-pei', name: '妆造师A', roles: [{ role: 'makeup_artist' }] },
    ]);
    const mockAudit = { record: jest.fn().mockResolvedValue({}) };
    service = new MakeupBookingService(
      fake(mockDb),
      fake({}),
      fake({}),
      fake(mockMakeupAttendanceService),
      fake({}),
      fake(mockAudit),
    );
    mockDb.limit
      .mockResolvedValueOnce([
        targetRow({ artistName: '妆造师A' }),
      ])
      .mockResolvedValueOnce([
        {
          id: BOOKING_ID,
          bookingDate: '2026-09-02',
          slotIndex: 1,
          artistName: '妆造师A',
          associatedNickname: '国舞小栀',
          associatedSphId: 'sph_demo_006',
        },
      ]);

    const res = await service.updateMakeupEffect(
      BOOKING_ID,
      { attendanceStatus: 'late' },
      'u-pei',
      '妆造师A',
    );

    expect(res.success).toBe(true);
    expect(mockAudit.record).toHaveBeenCalledWith(
      expect.objectContaining({ actorId: 'u-pei', action: 'makeup.attendance' }),
    );
  });

  it('预约行不存在 → 404', async () => {
    mockDb.limit.mockResolvedValueOnce([]);

    await expect(
      service.updateMakeupEffect(
        BOOKING_ID,
        { onscreenImage: 'https://img.example/a.png' },
        'u-zhu',
        '郑七',
      ),
    ).rejects.toThrow(NotFoundException);
  });

  it('状态非 confirmed → 400「当前预约状态不可编辑」（2026-09-11 拆分）', async () => {
    mockDb.limit.mockResolvedValueOnce([targetRow({ status: 'cancelled' })]);

    const promise = service.updateMakeupEffect(
      BOOKING_ID,
      { onscreenImage: 'https://img.example/a.png' },
      'u-zhu',
      '郑七',
    );
    await expect(promise).rejects.toBeInstanceOf(BadRequestException);
    await expect(promise).rejects.toThrow('当前预约状态不可编辑');
  });

  it('复查更新未命中（并发竞态）→ 409「预约状态已变化，请刷新后重试」（2026-09-11 拆分）', async () => {
    mockDb.limit.mockResolvedValueOnce([
      targetRow({ bookedBy: 'u-zhu', operatorName: '管理员甲' }),
    ]);
    mockDb.returning.mockResolvedValueOnce([]);

    const promise = service.updateMakeupEffect(
      BOOKING_ID,
      { onscreenImage: 'https://img.example/a.png' },
      'u-zhu',
      '郑七',
    );
    await expect(promise).rejects.toBeInstanceOf(ConflictException);
    await expect(promise).rejects.toThrow('预约状态已变化，请刷新后重试');
  });
});
