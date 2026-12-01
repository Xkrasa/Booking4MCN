import { parseLocalStreamerCsv } from '@shared/local-streamer';
import { ExternalStreamerService } from '@server/modules/external-streamer/external-streamer.service';
import type { LocalStreamerService } from '@server/modules/local-streamer/local-streamer.service';
import { fake } from '../helpers/test-doubles';

describe('local-streamer CSV 解析与无外部数仓回退', () => {
  const prevEnv = { ...process.env };

  beforeEach(() => {
    delete process.env.EXTERNAL_MYSQL_HOST;
    delete process.env.EXTERNAL_MYSQL_USER;
    delete process.env.EXTERNAL_MYSQL_DATABASE;
  });

  afterAll(() => {
    process.env = prevEnv;
  });

  it('parseLocalStreamerCsv 支持 UTF-8 BOM、中文表头并过滤非法行', () => {
    const csv =
      '\uFEFF视频号ID,主播昵称,责任运营,运营组,综合评分,等级,月流水\r\n' +
      'sph_demo_001,示例主播A,运营甲,华东组,88.5,s,120000\r\n' +
      'sph_demo_002,,运营甲,华东组,70,A,50000\r\n' +
      'sph_demo_003,示例主播C,运营乙,华南组,bad_score,B,1000\r\n' +
      'sph_demo_004,示例主播D,运营乙,华南组,,a,';

    const { rows, errors } = parseLocalStreamerCsv(csv);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toEqual({
      sphId: 'sph_demo_001',
      nickname: '示例主播A',
      operatorName: '运营甲',
      groupName: '华东组',
      compositeScore: 88.5,
      grade: 'S',
      monthlyRevenue: 120000,
      active: true,
    });
    expect(rows[1]).toEqual({
      sphId: 'sph_demo_004',
      nickname: '示例主播D',
      operatorName: '运营乙',
      groupName: '华南组',
      compositeScore: 60,
      grade: 'A',
      monthlyRevenue: 0,
      active: true,
    });
    expect(errors).toHaveLength(2);
  });

  it('parseLocalStreamerCsv 缺少必填列时返回错误提示', () => {
    const { rows, errors } = parseLocalStreamerCsv('operatorName,groupName\n运营甲,一组');
    expect(rows).toEqual([]);
    expect(errors[0]).toContain('缺少必填列');
  });

  it('ExternalStreamerService 在未配置外部数仓时回退 LocalStreamerService', async () => {
    const localMock: Partial<LocalStreamerService> = {
      findByOperator: jest.fn().mockResolvedValue({
        items: [{ sphId: 'sph_demo_001', nickname: '示例主播A' }],
        hasAllAccess: false,
      }),
      getOperatorGroupMembers: jest.fn().mockResolvedValue({
        map: new Map([['运营甲', '默认运营组']]),
        available: true,
      }),
      getScoreMap: jest.fn().mockResolvedValue(
        new Map([
          [
            'sph_demo_001',
            {
              score: 88,
              grade: 'S',
              level: '',
              signStatus: '',
              liveDays: 0,
              lateCount: 0,
              nickname: '示例主播A',
            },
          ],
        ]),
      ),
      search: jest.fn().mockResolvedValue([
        { sphId: 'sph_demo_001', nickname: '示例主播A' },
      ]),
    };

    const svc = new ExternalStreamerService(fake<LocalStreamerService>(localMock));

    const byOp = await svc.getStreamersByOperator('运营甲');
    expect(byOp.items).toEqual([{ sphId: 'sph_demo_001', nickname: '示例主播A' }]);

    const groups = await svc.getOperatorGroupMembersCached();
    expect(groups.available).toBe(true);
    expect(groups.map.get('运营甲')).toBe('默认运营组');

    const scores = await svc.getLiveScoreMap(['sph_demo_001']);
    expect(scores.get('sph_demo_001')?.score).toBe(88);

    const searched = await svc.searchStreamers('示例');
    expect(searched).toHaveLength(1);
  });
});
