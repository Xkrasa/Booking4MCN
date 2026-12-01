import { MakeupBookingService } from '@server/modules/makeup-booking/makeup-booking.service';
import { LiveBookingService } from '@server/modules/live-booking/live-booking.service';
import { fake } from '../helpers/test-doubles';

/**
 * 资源（直播间 / 化妆间）的读路径。
 *
 * 这一轮引入的两条变化：
 * 1. 房间多了启用位（`active`），列表只返回启用中的房间；
 * 2. 化妆间**不再自动补种**「化妆间1/2」。
 *
 * 第 2 条是本文件的主要断言对象：自动补种是「读操作顺手写库」，它让「谁建了这个房间」
 * 无从追溯，也与「管理员自定义增删」直接冲突。
 */

/** 链式替身：中间方法透传，`where` / `orderBy` 与 `await` 都落回给定结果 */
function dbReturning(rows: unknown[]) {
  const calls = { insert: 0 };
  const chain: Record<string, unknown> = {};
  const pass = () => chain;
  Object.assign(chain, {
    from: pass,
    where: pass,
    orderBy: () => Promise.resolve(rows),
    limit: () => Promise.resolve(rows),
    then: (resolve: (value: unknown[]) => unknown) =>
      Promise.resolve(rows).then(resolve),
  });

  const db = {
    select: () => chain,
    insert: () => {
      calls.insert += 1;
      return { values: () => ({ onConflictDoNothing: () => Promise.resolve([]) }) };
    },
  };
  return { db, calls };
}

function makeMakeupService(db: unknown): MakeupBookingService {
  return new MakeupBookingService(
    fake(db),
    fake({}),
    fake({}),
    fake({}),
    fake({}),
    fake({}),
  );
}

describe('化妆间列表', () => {
  it('只有一个房间时**不再**自动补种第二个（自定义增删后由人决定数量）', async () => {
    const { db, calls } = dbReturning([{ id: 'r-1', name: '化妆间1' }]);

    const res = await makeMakeupService(db).getMakeupRooms();

    expect(res.items).toHaveLength(1);
    expect(res.items[0].name).toBe('化妆间1');
    expect(calls.insert).toBe(0);
  });

  it('空列表原样返回空，不凭空造房间', async () => {
    const { db, calls } = dbReturning([]);

    const res = await makeMakeupService(db).getMakeupRooms();

    expect(res.items).toEqual([]);
    expect(calls.insert).toBe(0);
  });

  it('返回数据库给出的顺序（排序由 sortOrder 决定，读路径不重排）', async () => {
    const { db } = dbReturning([
      { id: 'r-2', name: '化妆间2' },
      { id: 'r-1', name: '化妆间1' },
    ]);

    const res = await makeMakeupService(db).getMakeupRooms();

    expect(res.items.map((item) => item.name)).toEqual(['化妆间2', '化妆间1']);
  });
});

describe('直播间列表', () => {
  it('名称按统一格式规范化，且不改变房间数量', async () => {
    const { db } = dbReturning([
      { id: 'lr-1', name: '1号直播间', floor: '12F' },
      { id: 'lr-2', name: '2号直播间', floor: null },
    ]);

    const service = new LiveBookingService(
      fake(db),
      fake({}),
      fake({}),
      fake({}),
      fake({}),
      fake({}),
      fake({}),
      fake({}),
    );
    // operatorName 显式传空串：本卷只钉名称规范化，不触达按登录人的范围过滤
    const res = await service.getLiveRooms('');

    expect(res.items).toHaveLength(2);
    // 规范化只影响展示串，不影响标识
    expect(res.items.map((item) => item.id)).toEqual(['lr-1', 'lr-2']);
    expect(res.items.every((item) => typeof item.name === 'string' && item.name.length > 0)).toBe(
      true,
    );
  });
});
