import * as fs from 'node:fs';
import * as path from 'node:path';

/**
 * 妆造系统自动封禁的唯一性兜底（条件唯一索引 + ON CONFLICT DO NOTHING）：
 *
 * 兜底机制分两半，缺一半就退化为「索引圈不住它该圈的行为」或「并发双插直接 500」：
 * 1. DDL 侧：uq_makeup_streamer_ban_system_streamer 只约束 banned_by='系统自动' 的行；
 * 2. 服务侧：evaluateMakeupBan 的 INSERT 带 ON CONFLICT DO NOTHING——「已封禁则跳过」
 *    是 check-then-insert，并发双插靠数据库层吸收，抛错会把整场考勤录入一起打断。
 *
 * 本文件守护三条不依赖真实库也能测的契约：
 *   1. DDL 谓词字面量 === 服务端 INSERT 的 banned_by 字面量（防「改了服务端忘了改 DDL」）
 *   2. INSERT 语句带 ON CONFLICT DO NOTHING
 *   3. DDL 先清重后建索引（重复行会让 CREATE UNIQUE INDEX 直接失败，顺序不能倒）
 */

const ROOT = path.join(__dirname, '..', '..');
const DDL_PATH = path.join(
  ROOT,
  'server',
  'modules',
  'makeup-attendance',
  'makeup-streamer-ban.ddl.sql',
);
const SERVICE_PATH = path.join(
  ROOT,
  'server',
  'modules',
  'makeup-attendance',
  'makeup-attendance.service.ts',
);

/** 剥掉 -- 行注释（CRLF 兼容，见 booking-unique-constraints.spec.ts 的同类教训） */
function stripComments(content: string): string {
  return content
    .split(/\r?\n/u)
    .map((line) => line.replace(/--.*$/u, ''))
    .join('\n');
}

describe('妆造封禁唯一性兜底（DDL × 服务端契约）', () => {
  const ddl = stripComments(fs.readFileSync(DDL_PATH, 'utf-8'));
  const service = fs.readFileSync(SERVICE_PATH, 'utf-8');

  it('DDL 谓词字面量与服务端 INSERT 的 banned_by 字面量一致（均为「系统自动」）', () => {
    const ddlPredicate = ddl.match(
      /CREATE\s+UNIQUE\s+INDEX[^;]*?WHERE\s+banned_by\s*=\s*'([^']+)'/us,
    )?.[1];
    const serviceLiteral = service.match(
      /INSERT INTO makeup_streamer_ban[\s\S]*?'([^']+)'\s*\)/us,
    )?.[1];

    expect(ddlPredicate).toBe('系统自动');
    expect(serviceLiteral).toBe('系统自动');
  });

  it('evaluateMakeupBan 的 INSERT 带 ON CONFLICT DO NOTHING（并发双插不抛错）', () => {
    const insertBlock =
      service.match(/INSERT INTO makeup_streamer_ban[\s\S]*?;/us)?.[0] ?? '';
    expect(insertBlock).not.toBe('');
    expect(insertBlock).toContain('ON CONFLICT DO NOTHING');
  });

  it('DDL 先清重后建索引（重复行会让 CREATE UNIQUE INDEX 失败，顺序不能倒）', () => {
    const deleteAt = ddl.search(/DELETE\s+FROM\s+makeup_streamer_ban/ui);
    const createAt = ddl.search(/CREATE\s+UNIQUE\s+INDEX/ui);
    expect(deleteAt).toBeGreaterThanOrEqual(0);
    expect(createAt).toBeGreaterThan(deleteAt);
  });
});
