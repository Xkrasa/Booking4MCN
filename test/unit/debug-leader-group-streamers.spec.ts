import type { PostgresJsDatabase } from '@server/platform';
import { StreamerScoreService } from '@server/modules/streamer-score/streamer-score.service';
import { ExternalStreamerService } from '@server/modules/external-streamer/external-streamer.service';
import { fake } from '../helpers/test-doubles';

/**
 * 线上调试组长的主播候选范围：数仓组名（如「组长甲组」）包含本人姓名的主播全集。
 *
 * 这里守住两条不变量：
 * 1. 组长不走「本地评分表前 200 + 关键词穿透」路径——那会把没被预约过的组员挡在下拉外；
 * 2. 数仓组查询不可用时回退既有全量口径，不让页面因为一次抖动变成空列表。
 */

function dbReturning(sequence: unknown[][]): PostgresJsDatabase {
  let index = 0;
  const chain: Record<string, unknown> = {};
  const passthrough = () => chain;
  Object.assign(chain, {
    from: passthrough,
    where: passthrough,
    orderBy: passthrough,
    limit: passthrough,
    then: (resolve: (value: unknown[]) => unknown) =>
      Promise.resolve(sequence[index++] ?? []).then(resolve),
  });
  return fake<PostgresJsDatabase>({ select: () => chain });
}

function makeService(input: {
  dbRows?: unknown[][];
  group?: { items: Array<{ nickname: string; sphId: string }>; available: boolean };
}): {
  service: StreamerScoreService;
  getStreamersByGroup: jest.Mock;
} {
  const getStreamersByGroup = jest.fn(async () =>
    input.group ?? { items: [], available: false },
  );
  const external = fake<ExternalStreamerService>({ getStreamersByGroup });
  const service = new StreamerScoreService(
    dbReturning(input.dbRows ?? []),
    external,
  );
  return { service, getStreamersByGroup };
}

describe('线上调试组长：主播候选按组内范围取数', () => {
  it('组查询成功：返回组内全部主播，包括没有本地评分档案的组员', async () => {
    const { service, getStreamersByGroup } = makeService({
      // 本地只给 SPH_A 建过档；SPH_B 从未被预约过
      dbRows: [
        [
          {
            id: 'db-a',
            sphId: 'SPH_A',
            compositeScore: '88',
            grade: 'A',
            lateCount: 0,
            onTimeCount: 3,
          },
        ],
      ],
      group: {
        items: [
          { nickname: '组员A', sphId: 'SPH_A' },
          { nickname: '组员B', sphId: 'SPH_B' },
        ],
        available: true,
      },
    });

    const res = await service.listStreamers('', {
      groupLeaderName: '组长甲',
    });

    expect(getStreamersByGroup).toHaveBeenCalledWith('组长甲', '');
    expect(res.items.map((i) => i.sphId)).toEqual(['SPH_A', 'SPH_B']);
    // 有档案的用真实评分；未建档的给中性兜底（下拉不展示评分，不影响判权）
    expect(res.items[0]).toMatchObject({ id: 'db-a', compositeScore: 88, grade: 'A' });
    expect(res.items[1]).toMatchObject({
      id: 'SPH_B',
      compositeScore: 0,
      grade: 'B',
    });
  });

  it('组查询带回关键词：由数仓过滤昵称，不在本地截断组员', async () => {
    const { service, getStreamersByGroup } = makeService({
      group: { items: [{ nickname: '组员小美', sphId: 'SPH_MEI' }], available: true },
    });

    const res = await service.listStreamers('小美', {
      groupLeaderName: '组长甲',
    });

    expect(getStreamersByGroup).toHaveBeenCalledWith('组长甲', '小美');
    expect(res.items.map((i) => i.nickname)).toEqual(['组员小美']);
  });

  it('数仓不可用：回退既有全量口径，不把组长锁成空列表', async () => {
    const { service } = makeService({
      // 第 1 次是本地评分表列表，第 2 次是总数
      dbRows: [
        [
          {
            id: 'db-1',
            nickname: '全量主播',
            sphId: 'SPH_1',
            compositeScore: '70',
            grade: 'B',
            lateCount: 0,
            onTimeCount: 0,
          },
        ],
        [{ total: 1 }],
      ],
      group: { items: [], available: false },
    });

    const res = await service.listStreamers('', {
      groupLeaderName: '组长甲',
    });

    expect(res.items.map((i) => i.sphId)).toEqual(['SPH_1']);
    expect(res.total).toBe(1);
  });

  it('普通角色（无 scope）不触发组查询，维持既有口径', async () => {
    const { service, getStreamersByGroup } = makeService({
      dbRows: [[], [{ total: 0 }]],
    });

    await service.listStreamers('', {});

    expect(getStreamersByGroup).not.toHaveBeenCalled();
  });
});
