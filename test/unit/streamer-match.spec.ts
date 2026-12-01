import { PgDialect } from 'drizzle-orm/pg-core';
import { streamerMatchCondition } from '@server/common/streamer-match';

const dialect = new PgDialect();

function render(
  sphId: string,
  nickname: string,
  sphColumn = 'streamer_sph_id',
  nicknameColumn = 'streamer_nickname',
): { sql: string; params: unknown[] } {
  const condition = streamerMatchCondition(sphColumn, nicknameColumn, sphId, nickname);
  const query = dialect.sqlToQuery(condition);
  return { sql: query.sql, params: query.params as unknown[] };
}

describe('主播匹配条件 helper (streamerMatchCondition)', () => {
  it('sphId+nickname：OR 复合条件，两个值均走参数绑定', () => {
    const { sql, params } = render('sph_demo_002', '林渔渔');
    expect(sql).toBe(
      "(streamer_sph_id = $1 OR ((streamer_sph_id IS NULL OR streamer_sph_id = '') AND streamer_nickname = $2))",
    );
    expect(params).toEqual(['sph_demo_002', '林渔渔']);
  });

  it('仅 sphId：退化为精确匹配，不含 nickname 条件', () => {
    const { sql, params } = render('sph_demo_002', '');
    expect(sql).toBe('streamer_sph_id = $1');
    expect(params).toEqual(['sph_demo_002']);
  });

  it('均无 sphId：纯 nickname 匹配（历史存量 sph_id 为 NULL 的兜底形态）', () => {
    const { sql, params } = render('', '主播乙');
    expect(sql).toBe('streamer_nickname = $1');
    expect(params).toEqual(['主播乙']);
  });

  it('空字符串 sphId 视为缺失，等价于纯 nickname 匹配', () => {
    const withEmpty = render('', '主播乙');
    const withoutSph = streamerMatchCondition(
      'streamer_sph_id',
      'streamer_nickname',
      '',
      '主播乙',
    );
    expect(dialect.sqlToQuery(withoutSph).sql).toBe(withEmpty.sql);
  });

  it('列名含表别名前缀时原样进 SQL 文本，不进参数绑定', () => {
    const { sql, params } = render(
      'sph_demo_002',
      '林渔渔',
      'mb.associated_sph_id',
      'mb.associated_nickname',
    );
    expect(sql).toBe(
      "(mb.associated_sph_id = $1 OR ((mb.associated_sph_id IS NULL OR mb.associated_sph_id = '') AND mb.associated_nickname = $2))",
    );
    expect(params).toEqual(['sph_demo_002', '林渔渔']);
  });
});
