import {
  evaluateIntegrationGate,
  extractDatabaseName,
} from '../integration/support/guard';

/**
 * 集成用例闸门（票 13）。
 *
 * 这不是"测试的测试"：闸门一旦判错，真实数据会被清空。所以四条边界都必须钉住：
 * 缺 URL 跳过、缺显式许可跳过、命中共享库拒绝、库名解析不出来拒绝。
 */
describe('evaluateIntegrationGate — 集成用例安全闸门', () => {
  it('没有 TEST_DATABASE_URL → 跳过', () => {
    const gate = evaluateIntegrationGate({});
    expect(gate.enabled).toBe(false);
    expect(gate.enabled === false && gate.reason).toContain('TEST_DATABASE_URL');
  });

  it('有 URL 但没有 TEST_DB_ALLOW=true → 跳过（显式许可）', () => {
    const gate = evaluateIntegrationGate({
      TEST_DATABASE_URL: 'postgres://u:p@host:5432/booking_test',
      TEST_DB_ALLOW: '1',
    });
    expect(gate.enabled).toBe(false);
    expect(gate.enabled === false && gate.reason).toContain('TEST_DB_ALLOW');
  });

  it('库名是共享/生产库 → 拒绝执行（不是跳过）', () => {
    for (const dbName of ['dev', 'online', 'prod', 'production', 'ONLINE']) {
      const gate = evaluateIntegrationGate({
        TEST_DATABASE_URL: `postgres://u:p@host:5432/${dbName}`,
        TEST_DB_ALLOW: 'true',
      });
      expect(gate.enabled).toBe(false);
      expect(gate.enabled === false && gate.refused).toBe(true);
    }
  });

  it('可用的测试库 → 放行', () => {
    const url = 'postgres://u:p@host:5432/booking_test';
    const gate = evaluateIntegrationGate({
      TEST_DATABASE_URL: url,
      TEST_DB_ALLOW: 'true',
    });
    expect(gate).toEqual({ enabled: true, url });
  });

  it('URL 解析不出库名 → 拒绝（未知库不冒险）', () => {
    const gate = evaluateIntegrationGate({
      TEST_DATABASE_URL: 'postgres://u:p@host:5432',
      TEST_DB_ALLOW: 'true',
    });
    expect(gate.enabled).toBe(false);
    expect(gate.enabled === false && gate.refused).toBe(true);
  });
});

describe('extractDatabaseName', () => {
  it('去掉查询参数并取最后一段', () => {
    expect(
      extractDatabaseName('postgres://u:p@h:5432/booking_test?sslmode=require'),
    ).toBe('booking_test');
  });

  it('没有路径段时返回空串', () => {
    expect(extractDatabaseName('postgres://u:p@h:5432')).toBe('');
  });
});
