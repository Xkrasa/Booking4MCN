import { NotFoundException } from '@nestjs/common';
import { AdminScheduleService } from '@server/modules/admin-schedule/admin-schedule.service';

import { fake } from '../helpers/test-doubles';
/**
 * 管理员强制删除化妆预约（方案 A，04 卡死清理入口）测试。
 * 契约：无已过/状态前置（不预查预约内容，直接按 id 置 cancelled），
 * 未命中抛 404；reason 优先于默认文案。
 */

interface UpdateDbMock {
  update: jest.Mock;
  set: jest.Mock;
  where: jest.Mock;
  returning: jest.Mock;
}

const makeUpdateDb = (rows: Array<{ id: string }>): UpdateDbMock => {
  const db: Record<string, jest.Mock> = {
    update: jest.fn(),
    set: jest.fn(),
    where: jest.fn(),
    returning: jest.fn().mockResolvedValue(rows),
  };
  for (const fn of Object.values(db)) fn.mockReturnThis();
  db.returning.mockResolvedValue(rows);
  return db as unknown as UpdateDbMock;
};

const makeService = (db: UpdateDbMock): AdminScheduleService =>
  new AdminScheduleService(
    fake(db),
    fake({}),
    fake({}),
    fake({}),
    fake({}),
  );

describe('AdminScheduleService.deleteMakeupBooking（管理员强制删除化妆预约）', () => {
  it('命中 → 直接置 cancelled，无已过/状态前置（update 前无任何 select 状态查询）', async () => {
    const db = makeUpdateDb([{ id: 'b-1' }]);
    const service = makeService(db);

    const res = await service.deleteMakeupBooking('b-1', 'u-1', '管理员甲');

    expect(res).toEqual({ success: true, message: '化妆预约已删除（标记为取消）' });
    expect(db.update).toHaveBeenCalledTimes(1);
    expect(db.set).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'cancelled' }),
    );
    // 全程只有一条 update 语句，未先查询预约状态/日期
    expect(Object.keys(db).filter((k) => k === 'select')).toHaveLength(0);
  });

  it('传入 reason → cancelReason 用传入原因', async () => {
    const db = makeUpdateDb([{ id: 'b-2' }]);
    const service = makeService(db);

    await service.deleteMakeupBooking('b-2', 'u-1', '管理员甲', '主播档位冲突，管理员清理');

    expect(db.set).toHaveBeenCalledWith(
      expect.objectContaining({ cancelReason: '主播档位冲突，管理员清理' }),
    );
  });

  it('reason 为空白 → cancelReason 兑底「管理员强制取消」', async () => {
    const db = makeUpdateDb([{ id: 'b-3' }]);
    const service = makeService(db);

    await service.deleteMakeupBooking('b-3', 'u-1', '管理员甲', '   ');

    expect(db.set).toHaveBeenCalledWith(
      expect.objectContaining({ cancelReason: '管理员强制取消' }),
    );
  });

  it('未命中（returning 空）→ NotFoundException 404', async () => {
    const db = makeUpdateDb([]);
    const service = makeService(db);

    await expect(
      service.deleteMakeupBooking('b-404', 'u-1', '管理员甲'),
    ).rejects.toThrow(NotFoundException);
  });

  it('userId 为空时 updatedBy 回兑 operator', async () => {
    const db = makeUpdateDb([{ id: 'b-4' }]);
    const service = makeService(db);

    await service.deleteMakeupBooking('b-4', '', '管理员乙');

    expect(db.set).toHaveBeenCalledWith(
      expect.objectContaining({ updatedBy: '管理员乙' }),
    );
  });
});
