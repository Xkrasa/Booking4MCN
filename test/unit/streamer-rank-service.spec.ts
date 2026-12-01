import { StreamerScoreService } from '@server/modules/streamer-score/streamer-score.service';
import { getBeijingDateStr, shiftDateStr } from '@shared/booking-window';

/**
 * 主播周期榜取数 —— 口径、降级与缓存。
 *
 * 覆盖与证伪点：
 *  - 传给数仓的是**自然周期区间**（日/月/年各自不同），排序指标原样透传；
 *  - 数仓失败 → `degraded: true` + 空 items，**不折算、不猜**；
 *  - 失败结果不写缓存（否则一次超时会把「数据源不可用」固化 10 分钟）；
 *  - 成功结果写缓存：同一区间 10 分钟内再打开不再打数仓（年榜成本靠它兜底）；
 *  - `scope` 恒为 `all_warehouse`，与旧周榜「只算本周有预约的主播」区分。
 */

const TODAY = getBeijingDateStr();

function makeService(rankingResult: {
  items: Array<{ sphId: string; nickname: string; revenue: number; duration: number }>;
  failed: boolean;
}) {
  const externalStreamer = {
    getStreamerRangeRanking: jest.fn().mockResolvedValue(rankingResult),
  };
  const service = new StreamerScoreService({} as never, externalStreamer as never);
  return { service, externalStreamer };
}

const ITEMS = [
  { sphId: 'sph-1', nickname: '颂一sally', revenue: 48900, duration: 14.6 },
  { sphId: 'sph-2', nickname: '', revenue: 31240, duration: 12.1 },
];

describe('主播周期榜 · 取数', () => {
  it('日维度只查当天，按流水排序，排名从 1 开始', async () => {
    const { service, externalStreamer } = makeService({ items: ITEMS, failed: false });

    const rank = await service.getStreamerRank('day', 'revenue', TODAY);

    expect(externalStreamer.getStreamerRangeRanking).toHaveBeenCalledWith({
      startDate: TODAY,
      endDate: TODAY,
      metric: 'revenue',
      limit: 50,
    });
    expect(rank.periodStart).toBe(TODAY);
    expect(rank.periodEnd).toBe(TODAY);
    expect(rank.scope).toBe('all_warehouse');
    expect(rank.degraded).toBe(false);
    expect(rank.items.map((i) => i.rank)).toEqual([1, 2]);
    // 数仓没给昵称时退回 sphId，不留空串
    expect(rank.items[1].nickname).toBe('sph-2');
  });

  it('月维度查自然月，年维度查自然年，时长维度原样透传', async () => {
    const { service, externalStreamer } = makeService({ items: ITEMS, failed: false });

    await service.getStreamerRank('month', 'duration', TODAY);
    expect(externalStreamer.getStreamerRangeRanking).toHaveBeenLastCalledWith({
      startDate: `${TODAY.slice(0, 7)}-01`,
      endDate: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
      metric: 'duration',
      limit: 50,
    });

    await service.getStreamerRank('year', 'revenue', TODAY);
    expect(externalStreamer.getStreamerRangeRanking).toHaveBeenLastCalledWith({
      startDate: `${TODAY.slice(0, 4)}-01-01`,
      endDate: `${TODAY.slice(0, 4)}-12-31`,
      metric: 'revenue',
      limit: 50,
    });
  });

  it('周维度查自然周（周一–周日），与既有周榜的区间口径一致', async () => {
    const { service, externalStreamer } = makeService({ items: ITEMS, failed: false });

    const rank = await service.getStreamerRank('week', 'revenue', TODAY);

    expect(externalStreamer.getStreamerRangeRanking).toHaveBeenCalledWith({
      startDate: rank.periodStart,
      endDate: rank.periodEnd,
      metric: 'revenue',
      limit: 50,
    });
    // 周一到周日：两端相差 6 天，且起点是周一
    expect(new Date(`${rank.periodStart}T00:00:00Z`).getUTCDay()).toBe(1);
    expect(shiftDateStr(rank.periodStart, 6)).toBe(rank.periodEnd);
  });

  it('区间含今天 → isPartial，结算到昨天（数仓 T+1）', async () => {
    const { service } = makeService({ items: ITEMS, failed: false });

    const today = await service.getStreamerRank('day', 'revenue', TODAY);
    expect(today.isPartial).toBe(true);
    expect(today.settledThrough).toBe(shiftDateStr(TODAY, -1));

    const lastMonth = await service.getStreamerRank('month', 'revenue', shiftDateStr(TODAY, -60));
    expect(lastMonth.isPartial).toBe(false);
  });

  it('数仓失败：degraded + 空列表，绝不返回估算值', async () => {
    const { service } = makeService({ items: [], failed: true });

    const rank = await service.getStreamerRank('year', 'revenue', TODAY);

    expect(rank.degraded).toBe(true);
    expect(rank.items).toEqual([]);
  });

  it('成功结果进缓存：同一区间 10 分钟内只打一次数仓', async () => {
    const { service, externalStreamer } = makeService({ items: ITEMS, failed: false });

    const first = await service.getStreamerRank('day', 'revenue', TODAY);
    const second = await service.getStreamerRank('day', 'revenue', TODAY);

    expect(externalStreamer.getStreamerRangeRanking).toHaveBeenCalledTimes(1);
    expect(second).toBe(first);
  });

  it('失败结果不进缓存：下一次请求会重新尝试数仓', async () => {
    const { service, externalStreamer } = makeService({ items: [], failed: true });

    await service.getStreamerRank('day', 'revenue', TODAY);
    await service.getStreamerRank('day', 'revenue', TODAY);

    expect(externalStreamer.getStreamerRangeRanking).toHaveBeenCalledTimes(2);
  });

  it('不同维度/指标各自成键，不互相污染', async () => {
    const { service, externalStreamer } = makeService({ items: ITEMS, failed: false });

    await service.getStreamerRank('day', 'revenue', TODAY);
    await service.getStreamerRank('day', 'duration', TODAY);

    expect(externalStreamer.getStreamerRangeRanking).toHaveBeenCalledTimes(2);
  });
});
