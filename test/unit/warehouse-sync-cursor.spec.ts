import { StreamerScoreService } from '@server/modules/streamer-score/streamer-score.service';
import { AdminScheduleService } from '@server/modules/admin-schedule/admin-schedule.service';

type StateRow = {
  id: string;
  lastProbeAt?: Date | null;
  lastSyncAt?: Date | null;
  lastSignature?: string | null;
  lastStatus?: string | null;
  lastMessage?: string | null;
};

class SyncStateDb {
  readonly rows = new Map<string, StateRow>();
  private readonly readQueue: StateRow[][] = [];
  private pendingValues?: StateRow;

  readonly select = jest.fn(() => this);
  readonly from = jest.fn(() => this);
  readonly where = jest.fn(() => this);
  readonly limit = jest.fn(async () => this.readQueue.shift() ?? []);
  readonly insert = jest.fn(() => this);
  readonly values = jest.fn((values: StateRow) => {
    this.pendingValues = values;
    return this;
  });
  readonly onConflictDoUpdate = jest.fn(async ({ set }: { set: Partial<StateRow> }) => {
    const values = this.pendingValues;
    if (!values) throw new Error('missing upsert values');
    const existing = this.rows.get(values.id);
    this.rows.set(values.id, existing ? { ...existing, ...set } : { ...values });
    this.pendingValues = undefined;
  });

  constructor(initialRows: StateRow[] = []) {
    for (const row of initialRows) this.rows.set(row.id, row);
  }

  state(id: string): StateRow | undefined {
    return this.rows.get(id);
  }

  queueStateReads(): void {
    for (const id of ['default', 'scores', 'weekly_revenue']) {
      const row = this.rows.get(id);
      this.readQueue.push(row ? [row] : []);
    }
  }
}

function freshness(signature: string): { maxDate: string; rowCount: number } {
  const [maxDate, rowCount] = signature.split('|');
  return { maxDate, rowCount: Number(rowCount) };
}

function makeService(initialRows: StateRow[] = []) {
  const db = new SyncStateDb(initialRows);
  const external = { getWarehouseFreshness: jest.fn() };
  const service = new StreamerScoreService(db as never, external as never);
  const scores = jest
    .spyOn(service, 'syncScoresFromWarehouse')
    .mockResolvedValue({ success: true, updatedCount: 10, message: '评分成功' });
  const weekly = jest
    .spyOn(service, 'syncWeeklyRevenueFromWarehouse')
    .mockResolvedValue({ success: true, count: 20, message: '周流水成功' });
  return { service, db, external, scores, weekly };
}

describe('数仓独立同步游标', () => {
  it('手动全量同步只捕获一次签名，两侧成功后分别推进', async () => {
    const { service, db, external, scores, weekly } = makeService();
    external.getWarehouseFreshness.mockResolvedValue(freshness('2026-10-24|100'));

    const result = await service.syncAllFromWarehouse();

    expect(result.success).toBe(true);
    expect(external.getWarehouseFreshness).toHaveBeenCalledTimes(1);
    expect(scores).toHaveBeenCalledTimes(1);
    expect(weekly).toHaveBeenCalledTimes(1);
    for (const id of ['scores', 'weekly_revenue']) {
      expect(db.state(id)).toMatchObject({
        id,
        lastSignature: '2026-10-24|100',
        lastStatus: 'success',
      });
      expect(db.state(id)?.lastSyncAt).toBeInstanceOf(Date);
    }
  });

  it('评分成功而周流水失败时保留周流水旧签名，下轮只补偿周流水', async () => {
    const { service, db, external, scores, weekly } = makeService([
      { id: 'scores', lastSignature: '2026-10-23|90' },
      { id: 'weekly_revenue', lastSignature: '2026-10-23|90' },
    ]);
    external.getWarehouseFreshness.mockResolvedValue(freshness('2026-10-24|100'));
    weekly.mockResolvedValueOnce({ success: false, count: 0, message: '周流水源失败' });

    const result = await service.syncAllFromWarehouse();

    expect(result.success).toBe(false);
    expect(db.state('scores')?.lastSignature).toBe('2026-10-24|100');
    expect(db.state('weekly_revenue')?.lastSignature).toBe('2026-10-23|90');
    expect(db.state('weekly_revenue')?.lastStatus).toBe('failed');

    scores.mockClear();
    weekly.mockClear();
    weekly.mockResolvedValueOnce({ success: true, count: 20, message: '周流水补偿成功' });
    db.queueStateReads();
    await service.probeWarehouseAndSync();

    expect(scores).not.toHaveBeenCalled();
    expect(weekly).toHaveBeenCalledTimes(1);
    expect(db.state('weekly_revenue')?.lastSignature).toBe('2026-10-24|100');
  });

  it('评分抛异常不阻断周流水，下轮只补偿评分', async () => {
    const { service, db, external, scores, weekly } = makeService([
      { id: 'scores', lastSignature: '2026-10-23|90' },
      { id: 'weekly_revenue', lastSignature: '2026-10-23|90' },
    ]);
    external.getWarehouseFreshness.mockResolvedValue(freshness('2026-10-24|100'));
    scores.mockRejectedValueOnce(new Error('评分源异常'));

    const result = await service.syncAllFromWarehouse();

    expect(result.success).toBe(false);
    expect(weekly).toHaveBeenCalledTimes(1);
    expect(db.state('scores')?.lastSignature).toBe('2026-10-23|90');
    expect(db.state('weekly_revenue')?.lastSignature).toBe('2026-10-24|100');

    scores.mockClear();
    weekly.mockClear();
    scores.mockResolvedValueOnce({ success: true, updatedCount: 10, message: '评分补偿成功' });
    db.queueStateReads();
    await service.probeWarehouseAndSync();

    expect(scores).toHaveBeenCalledTimes(1);
    expect(weekly).not.toHaveBeenCalled();
    expect(db.state('scores')?.lastSignature).toBe('2026-10-24|100');
  });

  it('同步期间数仓签名变化时仍保存开始时的签名，下轮继续同步', async () => {
    const { service, db, external, scores, weekly } = makeService();
    external.getWarehouseFreshness.mockResolvedValue(freshness('2026-10-24|100'));

    await service.syncAllFromWarehouse();

    expect(external.getWarehouseFreshness).toHaveBeenCalledTimes(1);
    expect(db.state('scores')?.lastSignature).toBe('2026-10-24|100');
    expect(db.state('weekly_revenue')?.lastSignature).toBe('2026-10-24|100');

    external.getWarehouseFreshness.mockResolvedValue(freshness('2026-10-24|101'));
    scores.mockClear();
    weekly.mockClear();
    db.queueStateReads();
    await service.probeWarehouseAndSync();

    expect(scores).toHaveBeenCalledTimes(1);
    expect(weekly).toHaveBeenCalledTimes(1);
    expect(db.state('scores')?.lastSignature).toBe('2026-10-24|101');
    expect(db.state('weekly_revenue')?.lastSignature).toBe('2026-10-24|101');
  });

  it('两侧签名均已最新时不执行数据同步', async () => {
    const { service, db, external, scores, weekly } = makeService([
      { id: 'scores', lastSignature: '2026-10-24|100' },
      { id: 'weekly_revenue', lastSignature: '2026-10-24|100' },
    ]);
    external.getWarehouseFreshness.mockResolvedValue(freshness('2026-10-24|100'));
    db.queueStateReads();

    await service.probeWarehouseAndSync();

    expect(scores).not.toHaveBeenCalled();
    expect(weekly).not.toHaveBeenCalled();
  });

  it('无法捕获签名时不推进游标，即使数据同步本身成功', async () => {
    const { service, db, external } = makeService([
      { id: 'scores', lastSignature: '2026-10-23|90' },
      { id: 'weekly_revenue', lastSignature: '2026-10-23|90' },
    ]);
    external.getWarehouseFreshness.mockResolvedValue(null);

    const result = await service.syncAllFromWarehouse();

    expect(result.success).toBe(false);
    expect(result.message).toContain('未捕获数仓签名');
    expect(db.state('scores')?.lastSignature).toBe('2026-10-23|90');
    expect(db.state('weekly_revenue')?.lastSignature).toBe('2026-10-23|90');
    expect(db.state('scores')?.lastStatus).toBe('success');
    expect(db.state('weekly_revenue')?.lastStatus).toBe('success');
  });
});

describe('管理端数仓同步状态', () => {
  function makeAdminService(rows: StateRow[]): AdminScheduleService {
    const db = {
      select: jest.fn().mockReturnThis(),
      from: jest.fn().mockResolvedValue(rows),
    };
    return new AdminScheduleService(
      db as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );
  }

  it('分别返回评分与周流水状态，整体时间只取数据集最近时间', async () => {
    const service = makeAdminService([
      {
        id: 'scores',
        lastSyncAt: new Date('2026-10-24T08:00:00.000Z'),
        lastStatus: 'success',
        lastMessage: '评分成功',
      },
      {
        id: 'weekly_revenue',
        lastSyncAt: new Date('2026-10-24T09:00:00.000Z'),
        lastStatus: 'failed',
        lastMessage: '周流水源失败',
      },
      {
        id: 'default',
        lastSyncAt: new Date('2026-10-24T10:00:00.000Z'),
        lastSignature: 'legacy-shared-signature',
      },
    ]);

    const info = await service.getSyncInfo();

    expect(info.lastSyncTime).toBe('2026-10-24T09:00:00.000Z');
    expect(info.datasets).toEqual([
      {
        dataset: 'scores',
        lastSyncTime: '2026-10-24T08:00:00.000Z',
        status: 'success',
        message: '评分成功',
      },
      {
        dataset: 'weekly_revenue',
        lastSyncTime: '2026-10-24T09:00:00.000Z',
        status: 'failed',
        message: '周流水源失败',
      },
    ]);
  });

  it('无同步记录时仍返回两个明确的未同步数据集', async () => {
    const info = await makeAdminService([]).getSyncInfo();

    expect(info.lastSyncTime).toBeNull();
    expect(info.datasets).toHaveLength(2);
    expect(info.datasets.every((item) => item.status === null)).toBe(true);
    expect(info.datasets.every((item) => item.lastSyncTime === null)).toBe(true);
  });
});
