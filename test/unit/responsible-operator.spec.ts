import { fake } from '../helpers/test-doubles';
import {
  isResponsibleBookingOwner,
  OPERATOR_PLACEHOLDER_NAMES,
} from '@server/common/responsible-operator';

describe('isResponsibleBookingOwner — 预约归属判定真值表', () => {
  let mockDb: { select: jest.Mock; from: jest.Mock; where: jest.Mock; limit: jest.Mock };

  /** 数仓 streamer_score 查询按调用序返回 operator 行 */
  const warehouseReturns = (rows: { operator: string | null }[]): void => {
    for (const row of rows) {
      mockDb.limit.mockResolvedValueOnce(rows.length > 0 ? [row] : []);
    }
  };

  beforeEach(() => {
    mockDb = {
      select: jest.fn().mockReturnThis(),
      from: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      limit: jest.fn().mockResolvedValue([]),
    };
  });

  it('bookedBy 本人 → 直接放行且不查数仓', async () => {
    const res = await isResponsibleBookingOwner(fake(mockDb), {
      bookedBy: 'u-1',
      operatorName: '管理员甲',
      sphId: 'sphX',
      userId: 'u-1',
      userName: '郑七',
    });
    expect(res).toBe(true);
    expect(mockDb.limit).not.toHaveBeenCalled();
  });

  it('预约时 operatorName 匹配（数仓查无记录）→ 放行', async () => {
    warehouseReturns([]);
    const res = await isResponsibleBookingOwner(fake(mockDb), {
      bookedBy: 'u-other',
      operatorName: '郑七',
      sphId: 'sphX',
      userId: 'u-1',
      userName: '郑七',
    });
    expect(res).toBe(true);
  });

  it('数仓现任责任运营匹配（operatorName 与 bookedBy 均不匹配）→ 放行', async () => {
    warehouseReturns([{ operator: '郑七' }]);
    const res = await isResponsibleBookingOwner(fake(mockDb), {
      bookedBy: 'u-1',
      operatorName: '管理员甲',
      sphId: 'sph_demo_006',
      userId: 'u-2',
      userName: '郑七',
    });
    expect(res).toBe(true);
    expect(mockDb.where).toHaveBeenCalled();
  });

  it('三者皆不匹配 → 拒绝', async () => {
    warehouseReturns([{ operator: '管理员甲' }]);
    const res = await isResponsibleBookingOwner(fake(mockDb), {
      bookedBy: 'u-1',
      operatorName: '管理员甲',
      sphId: 'sphX',
      userId: 'u-2',
      userName: '郑七',
    });
    expect(res).toBe(false);
  });

  it('数仓 operator 为占位值 → 不放行', async () => {
    const placeholder = [...OPERATOR_PLACEHOLDER_NAMES][0];
    warehouseReturns([{ operator: placeholder }]);
    const res = await isResponsibleBookingOwner(fake(mockDb), {
      bookedBy: 'u-1',
      operatorName: null,
      sphId: 'sphX',
      userId: 'u-2',
      userName: placeholder,
    });
    expect(res).toBe(false);
  });

  it('trial sphId 查无记录 → 退化为 bookedBy/operatorName 判定', async () => {
    warehouseReturns([]);
    const res = await isResponsibleBookingOwner(fake(mockDb), {
      bookedBy: 'u-2',
      operatorName: '管理员甲',
      sphId: 'TRIAL',
      userId: 'u-2',
      userName: '郑七',
    });
    expect(res).toBe(true);
    const res2 = await isResponsibleBookingOwner(fake(mockDb), {
      bookedBy: 'u-1',
      operatorName: '管理员甲',
      sphId: 'TRIAL',
      userId: 'u-2',
      userName: '郑七',
    });
    expect(res2).toBe(false);
  });

  it('userName 空串 → 仅 bookedBy 生效', async () => {
    const res = await isResponsibleBookingOwner(fake(mockDb), {
      bookedBy: 'u-1',
      operatorName: '郑七',
      sphId: 'sphX',
      userId: 'u-2',
      userName: '',
    });
    expect(res).toBe(false);
    expect(mockDb.limit).not.toHaveBeenCalled();
  });

  it('sphId 空串 → 不查数仓、仅前两条生效', async () => {
    const res = await isResponsibleBookingOwner(fake(mockDb), {
      bookedBy: 'u-1',
      operatorName: '郑七',
      sphId: '',
      userId: 'u-2',
      userName: '郑七',
    });
    expect(res).toBe(true);
    expect(mockDb.limit).not.toHaveBeenCalled();
  });
});
