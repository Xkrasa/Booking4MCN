import { BadRequestException, ConflictException } from '@nestjs/common';
import { AdminScheduleService } from '@server/modules/admin-schedule/admin-schedule.service';
import { RoomMaintenanceService } from '@server/modules/room-maintenance/room-maintenance.service';

type ForceCreateBody = Parameters<AdminScheduleService['forceCreateBooking']>[0];
type InsertValues = Record<string, unknown>;

function makeHarness(options: {
  occupants?: Array<Record<string, unknown>>;
  maintenance?: Array<Record<string, unknown>>;
  auditError?: Error;
} = {}) {
  const inserted: InsertValues[] = [];
  const auditRecord = options.auditError
    ? jest.fn().mockRejectedValue(options.auditError)
    : jest.fn().mockResolvedValue({ persisted: true });
  const tx = {
    select: jest.fn().mockReturnThis(),
    from: jest.fn().mockReturnThis(),
    where: jest.fn().mockReturnThis(),
    for: jest.fn().mockResolvedValue(options.occupants ?? []),
    execute: jest.fn().mockResolvedValue(options.maintenance ?? []),
    insert: jest.fn(() => ({
      values: (values: InsertValues) => ({
        returning: async () => {
          inserted.push(values);
          return [{ id: 'forced-1' }];
        },
      }),
    })),
  };
  const roomQuery = {
    from: jest.fn().mockReturnThis(),
    where: jest.fn().mockReturnThis(),
    limit: jest.fn().mockResolvedValue([{ id: 'room-1', name: '直播间A' }]),
  };
  const db = {
    select: jest.fn(() => roomQuery),
    transaction: jest.fn(async (callback: (executor: unknown) => Promise<unknown>) =>
      callback(tx),
    ),
  };
  const service = new AdminScheduleService(
    db as never,
    {} as never,
    {} as never,
    { record: auditRecord } as never,
    new RoomMaintenanceService(db as never),
  );
  const body: ForceCreateBody = {
    roomId: 'room-1',
    bookingDate: '2030-01-02',
    startHour: 10,
    endHour: 12,
    streamerNickname: '  主播甲  ',
    bookingType: 'streamer',
  };
  const create = (
    overrides: Partial<ForceCreateBody> = {},
    userId = 'admin-1',
    operator = '管理员乙',
  ) => service.forceCreateBooking({ ...body, ...overrides }, userId, operator);

  return { create, inserted, auditRecord, tx };
}

describe('管理员强制创建行为快照', () => {
  it('普通强创缺 SphID 落 SPH_ADMIN，并保留 confirmed 与登录管理员归属', async () => {
    const { create, inserted } = makeHarness();

    await create();

    expect(inserted).toHaveLength(1);
    expect(inserted[0]).toMatchObject({
      streamerNickname: '主播甲',
      streamerSphId: 'SPH_ADMIN',
      operatorName: '管理员乙',
      status: 'confirmed',
      bookedBy: 'admin-1',
    });
  });

  it('试播强创缺 SphID 落 TRIAL', async () => {
    const { create, inserted } = makeHarness();

    await create({ bookingType: 'trial', streamerSphId: '  ' });

    expect(inserted[0]).toMatchObject({
      bookingType: 'trial',
      streamerSphId: 'TRIAL',
      status: 'confirmed',
    });
  });

  it.each([
    ['请求体优先', '指定运营', '管理员乙', '指定运营'],
    ['请求体空白时取当前管理员', '  ', '管理员乙', '管理员乙'],
    ['身份也为空时取管理员', '', '', '管理员'],
  ])('运营名缺省链：%s', async (_label, requested, actor, expected) => {
    const { create, inserted } = makeHarness();

    await create({ operatorName: requested }, 'admin-1', actor);

    expect(inserted[0]?.operatorName).toBe(expected);
  });

  it('超过六小时仍恒为 confirmed，不进入待审批或评分置换', async () => {
    const { create, inserted } = makeHarness();

    await create({ startHour: 0, endHour: 24 });

    expect(inserted[0]).toMatchObject({ startHour: 0, endHour: 24, status: 'confirmed' });
  });

  it('审计写 booking.create，审计失败不回滚已创建的预约', async () => {
    const { create, inserted, auditRecord } = makeHarness({
      auditError: new Error('audit unavailable'),
    });

    const result = await create();

    expect(result).toEqual({ success: true, message: '管理员排班已强制创建', id: 'forced-1' });
    expect(inserted).toHaveLength(1);
    expect(auditRecord).toHaveBeenCalledWith(
      expect.objectContaining({
        bookingId: 'forced-1',
        actorId: 'admin-1',
        action: 'booking.create',
      }),
    );
  });

  it('时段冲突返回 409，且不插入、不写审计', async () => {
    const { create, inserted, auditRecord } = makeHarness({
      occupants: [
        {
          id: 'other',
          bookingDate: '2030-01-02',
          startHour: 11,
          endHour: 13,
          streamerNickname: '占用主播',
          streamerSphId: 'sph-other',
          operatorName: '运营乙',
          status: 'confirmed',
          bookedBy: 'u-other',
          createdAt: new Date('2029-12-01T00:00:00Z'),
        },
      ],
    });

    const promise = create();

    await expect(promise).rejects.toBeInstanceOf(ConflictException);
    await expect(promise).rejects.toThrow('请先处理冲突再强制插入');
    expect(inserted).toHaveLength(0);
    expect(auditRecord).not.toHaveBeenCalled();
  });

  it('active 维保冲突（含跨多日中间日裁剪）返回 409，且不插入、不写审计', async () => {
    const { create, inserted, auditRecord } = makeHarness({
      maintenance: [{
        id: 'm-1',
        room_type: 'live',
        room_id: 'room-1',
        room_name: '直播间A',
        start_date: '2030-01-01',
        end_date: '2030-01-03',
        start_minute: 23 * 60,
        end_minute: 8 * 60,
        maintenance_type: 'repair',
        reason: '灯光改造',
        contact_person: null,
        status: 'active',
        created_by: null,
        created_at: new Date(),
      }],
    });

    const promise = create();

    await expect(promise).rejects.toBeInstanceOf(ConflictException);
    await expect(promise).rejects.toThrow('灯光改造');
    expect(inserted).toHaveLength(0);
    expect(auditRecord).not.toHaveBeenCalled();
  });

  it.each([
    [{ startHour: -1, endHour: 10 }],
    [{ startHour: 1.5, endHour: 10 }],
    [{ startHour: 10, endHour: 25 }],
    [{ startHour: 10, endHour: 10 }],
  ])('非法起止小时返回 400：%p', async (hours) => {
    const { create, inserted, auditRecord } = makeHarness();

    await expect(create(hours)).rejects.toBeInstanceOf(BadRequestException);
    expect(inserted).toHaveLength(0);
    expect(auditRecord).not.toHaveBeenCalled();
  });
});
