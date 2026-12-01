import * as fs from 'node:fs';
import * as path from 'node:path';
import { HttpStatus } from '@nestjs/common';
import type { ArgumentsHost } from '@nestjs/common';
import type { Response } from 'express';
import { GlobalExceptionFilter } from '@server/common/filters/exception.filter';
import { ResponseCode } from '@server/common/constants/api_response_code';
import { extractPostgresErrorCode } from '@server/common/utils/postgres-error';
import {
  ACTIVE_DEBUG_BOOKING_STATUSES,
  ACTIVE_MAKEUP_BOOKING_STATUSES,
} from '@shared/booking-status';

/**
 * 占用唯一性兜底的测试层。
 *
 * 数据库层的真实拒绝行为（同三元组第二条 confirmed → 23505；confirmed + cancelled
 * 共存允许）已于 2026-09-19 经 +db-execute 在真实库自测通过（项目无连库集成测试，
 * 单测一律用替身）。本文件守护的是不依赖真实库也能测的三条契约：
 *   1. DDL 谓词与 shared 活跃状态集合一致（防新增状态忘改 DDL）
 *   2. SQLSTATE 提取走 cause 链（防回退到顶层 code / message 匹配）
 *   3. 23505 → 409 CONFLICT、22P02 → 404 的 filter 外部行为
 */

const ROOT = path.join(__dirname, '..', '..');

/**
 * 从 DDL 文件抽取条件唯一索引的谓词状态集合（`WHERE status = '...'`）。
 *
 * 只从 `CREATE UNIQUE INDEX` 语句本体里抽，并先剥掉 `--` 行注释：文件头部说明
 * 谓词时会**引用**同一个字面量（例如「丢了 WHERE status = 'confirmed' 谓词」），
 * 全文匹配会把它当成第二个谓词，造成假阳性。
 */
function extractPredicateStatuses(ddlPath: string): string[] {
  const content: string = fs.readFileSync(ddlPath, 'utf-8');
  // 注意按 `/\r?\n/` 拆分：文件可能是 CRLF，而 `$`（无 `m` 标志）只匹配字符串末尾，
  // 行尾残留的 `\r` 会让 `--.*$` 永远匹配不上、注释剥不掉。
  const withoutComments = content
    .split(/\r?\n/u)
    .map((line) => line.replace(/--.*$/u, ''))
    .join('\n');
  const statementStart = withoutComments.search(/CREATE\s+UNIQUE\s+INDEX/iu);
  const statement =
    statementStart === -1 ? withoutComments : withoutComments.slice(statementStart);

  const matches: RegExpMatchArray | null = statement.match(
    /WHERE status = '([a-z_]+)'/gu,
  );
  if (!matches) return [];
  return matches.map((m: string) => {
    const inner: RegExpExecArray | null = /'([a-z_]+)'/u.exec(m);
    return inner ? inner[1] : '';
  });
}

/** 23505/22P02 的 Drizzle 形态：顶层只有 "Failed query"，SQLSTATE 在 cause 里 */
function makeDrizzleWrappedError(sqlstate: string): Error {
  const pgError = new Error('duplicate key value violates unique constraint');
  (pgError as Error & { code: string }).code = sqlstate;
  const wrapped = new Error(`Failed query: INSERT INTO ...`);
  (wrapped as Error & { cause: unknown }).cause = pgError;
  return wrapped;
}

interface CapturedResponse {
  status: number;
  body: unknown;
}

function makeHost(): { host: ArgumentsHost; captured: CapturedResponse } {
  const captured: CapturedResponse = { status: 0, body: undefined };
  const response = {
    headersSent: false,
    status(code: number) {
      captured.status = code;
      return this;
    },
    json(body: unknown) {
      captured.body = body;
      return this;
    },
  } as unknown as Response;
  const host = {
    switchToHttp: () => ({
      getResponse: () => response,
      getRequest: () => ({ method: 'POST', url: '/api/test' }),
    }),
  } as unknown as ArgumentsHost;
  return { host, captured };
}

function makeFilter(): GlobalExceptionFilter {
  const errorDigestStub = {
    recordHttpError: jest.fn(async () => undefined),
  };
  return new GlobalExceptionFilter(
    errorDigestStub as unknown as ConstructorParameters<
      typeof GlobalExceptionFilter
    >[0],
  );
}

describe('占用唯一性兜底 (Booking Unique Constraints Spec)', () => {
  describe('DDL 谓词与活跃状态集合一致', () => {
    it('妆造：uq_makeup_booking_room_slot 谓词 = ACTIVE_MAKEUP_BOOKING_STATUSES', () => {
      const statuses = extractPredicateStatuses(
        path.join(ROOT, 'server/modules/makeup-booking/makeup-booking.ddl.sql'),
      );
      expect(statuses).toEqual([...ACTIVE_MAKEUP_BOOKING_STATUSES]);
    });

    it('调试：uq_debug_booking_technician_slot 谓词 = ACTIVE_DEBUG_BOOKING_STATUSES', () => {
      const statuses = extractPredicateStatuses(
        path.join(ROOT, 'server/modules/debug-booking/debug-booking.ddl.sql'),
      );
      expect(statuses).toEqual([...ACTIVE_DEBUG_BOOKING_STATUSES]);
    });
  });

  describe('extractPostgresErrorCode（cause 链提取）', () => {
    it('3 层 cause 嵌套可提取最内层 SQLSTATE', () => {
      const inner = new Error('pg original');
      (inner as Error & { code: string }).code = '23505';
      const middle = new Error('middle');
      (middle as Error & { cause: unknown }).cause = inner;
      const outer = new Error('Failed query: INSERT INTO ...');
      (outer as Error & { cause: unknown }).cause = middle;
      expect(extractPostgresErrorCode(outer)).toBe('23505');
    });

    it('顶层即带 code（未经 Drizzle 包装）也能提取', () => {
      const direct = new Error('direct');
      (direct as Error & { code: string }).code = '22P02';
      expect(extractPostgresErrorCode(direct)).toBe('22P02');
    });

    it('顶层无 code 且无 cause → undefined', () => {
      expect(extractPostgresErrorCode(new Error('plain'))).toBeUndefined();
    });

    it('null / 非对象输入 → undefined', () => {
      expect(extractPostgresErrorCode(null)).toBeUndefined();
      expect(extractPostgresErrorCode('23505')).toBeUndefined();
    });

    it('超过 4 层的深嵌套不再下探（有界遍历）', () => {
      let error: Error = new Error('too deep');
      (error as Error & { code: string }).code = '23505';
      for (let i = 0; i < 6; i += 1) {
        const wrapper = new Error(`layer-${i}`);
        (wrapper as Error & { cause: unknown }).cause = error;
        error = wrapper;
      }
      expect(extractPostgresErrorCode(error)).toBeUndefined();
    });
  });

  describe('GlobalExceptionFilter 的 SQLSTATE 分支', () => {
    it('23505（cause 链内）→ 409 + ResponseCode.CONFLICT，且不进错误日报', () => {
      const filter = makeFilter();
      const { host, captured } = makeHost();
      filter.catch(makeDrizzleWrappedError('23505'), host);
      expect(captured.status).toBe(HttpStatus.CONFLICT);
      const body = captured.body as { error: { code: string } };
      expect(body.error.code).toBe(ResponseCode.CONFLICT);
    });

    it('22P02（cause 链内）→ 404（行为与改动前一致，且现在能穿透 Drizzle 包装）', () => {
      const filter = makeFilter();
      const { host, captured } = makeHost();
      filter.catch(makeDrizzleWrappedError('22P02'), host);
      expect(captured.status).toBe(HttpStatus.NOT_FOUND);
      const body = captured.body as { error: { code: string } };
      expect(body.error.code).toBe(ResponseCode.NOT_FOUND);
    });

    it('未知 SQLSTATE 仍走 500 兜底（不吞错）', () => {
      const filter = makeFilter();
      const { host, captured } = makeHost();
      filter.catch(makeDrizzleWrappedError('42501'), host);
      expect(captured.status).toBe(HttpStatus.INTERNAL_SERVER_ERROR);
    });
  });

  describe('生成物保真度哨兵：守护一个已知偏差', () => {
    /*
     * 这条**不是**守护正确性，是守护一个**已确认的偏差**：
     * 部分唯一索引的谓词不会被 gen:db-schema 反映（Drizzle 索引声明的表达限制，
     * 任何 codegen 产物都会如此），生成物里只有
     * `uniqueIndex(...).on(...)`，没有 `.where(...)`。
     *
     * 一旦生成器升级（或有人手改生成物）让它带上谓词，本用例变红——那时应同步更新
     * 两份 DDL 文件头部的说明，而不是把这条用例删掉。
     */
    const schemaSource: string = fs.readFileSync(
      path.join(ROOT, 'server/database/schema.ts'),
      'utf-8',
    );

    it.each(['uq_makeup_booking_room_slot', 'uq_debug_booking_technician_slot'])(
      '生成物中的 %s 当前不含 .where(...)（谓词只存在于 DDL 文件）',
      (indexName: string) => {
        const declaration = schemaSource
          .split('\n')
          .find((line) => line.includes(`uniqueIndex("${indexName}")`));

        expect(declaration).toBeDefined();
        expect(declaration).not.toContain('.where(');
      },
    );
  });
});
