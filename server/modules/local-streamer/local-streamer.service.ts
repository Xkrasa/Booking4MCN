import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { and, asc, eq, ilike, inArray, or } from 'drizzle-orm';
import {
  DRIZZLE_DATABASE,
  type PostgresJsDatabase,
} from '@server/platform';
import { localStreamer } from '@server/database/schema';
import {
  parseLocalStreamerCsv,
  type CsvImportResult,
  type LocalStreamerItem,
  type UpsertLocalStreamerPayload,
} from '@shared/local-streamer';
import type { ExternalStreamerItem } from '@server/modules/external-streamer/external-streamer-directory';
import type { LiveScoreItem } from '@server/modules/external-streamer/external-streamer-metrics';
import { normalizeSphId } from '@server/modules/external-streamer/external-streamer-shared';

function toItem(row: typeof localStreamer.$inferSelect): LocalStreamerItem {
  return {
    id: row.id,
    sphId: row.sphId,
    nickname: row.nickname,
    operatorName: row.operatorName,
    groupName: row.groupName,
    compositeScore: Number(row.compositeScore ?? 60),
    grade: row.grade,
    monthlyRevenue: Number(row.monthlyRevenue ?? 0),
    active: row.active,
    updatedAt: row.updatedAt ? row.updatedAt.toISOString() : undefined,
  };
}

@Injectable()
export class LocalStreamerService {
  constructor(
    @Inject(DRIZZLE_DATABASE) private readonly db: PostgresJsDatabase,
  ) {}

  async list(keyword?: string): Promise<LocalStreamerItem[]> {
    const kw = (keyword ?? '').trim();
    const rows = kw
      ? await this.db
          .select()
          .from(localStreamer)
          .where(
            or(
              ilike(localStreamer.nickname, `%${kw}%`),
              ilike(localStreamer.sphId, `%${kw}%`),
              ilike(localStreamer.operatorName, `%${kw}%`),
              ilike(localStreamer.groupName, `%${kw}%`),
            ),
          )
          .orderBy(asc(localStreamer.nickname))
          .limit(500)
      : await this.db
          .select()
          .from(localStreamer)
          .orderBy(asc(localStreamer.nickname))
          .limit(500);

    return rows.map(toItem);
  }

  async upsert(
    payload: UpsertLocalStreamerPayload,
  ): Promise<{ item: LocalStreamerItem; created: boolean }> {
    const sphId = payload.sphId.trim();
    const nickname = payload.nickname.trim();
    const operatorName = (payload.operatorName ?? '').trim();
    const groupName = (payload.groupName ?? '').trim();
    const compositeScore = String(
      Number.isFinite(payload.compositeScore) ? payload.compositeScore : 60,
    );
    const grade = (payload.grade ?? 'B').trim().toUpperCase().slice(0, 8) || 'B';
    const monthlyRevenue = String(
      Number.isFinite(payload.monthlyRevenue) ? payload.monthlyRevenue : 0,
    );
    const active = payload.active ?? true;
    const now = new Date();

    const existing = await this.db
      .select({ id: localStreamer.id })
      .from(localStreamer)
      .where(eq(localStreamer.sphId, sphId))
      .limit(1);

    const [saved] = await this.db
      .insert(localStreamer)
      .values({
        sphId,
        nickname,
        operatorName,
        groupName,
        compositeScore,
        grade,
        monthlyRevenue,
        active,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: localStreamer.sphId,
        set: {
          nickname,
          operatorName,
          groupName,
          compositeScore,
          grade,
          monthlyRevenue,
          active,
          updatedAt: now,
        },
      })
      .returning();

    return { item: toItem(saved), created: existing.length === 0 };
  }

  async remove(id: string): Promise<{ deleted: true }> {
    const deleted = await this.db
      .delete(localStreamer)
      .where(eq(localStreamer.id, id))
      .returning({ id: localStreamer.id });
    if (deleted.length === 0) {
      throw new NotFoundException('主播档案不存在');
    }
    return { deleted: true };
  }

  async importCsv(csvText: string): Promise<CsvImportResult> {
    const { rows, errors } = parseLocalStreamerCsv(csvText);
    let imported = 0;
    let updated = 0;
    let skipped = errors.length;

    for (const row of rows) {
      try {
        const res = await this.upsert(row);
        if (res.created) imported += 1;
        else updated += 1;
      } catch (err) {
        skipped += 1;
        errors.push(
          `主播 ${row.nickname} (${row.sphId}) 写入失败: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    return { imported, updated, skipped, errors };
  }

  /** 供 ExternalStreamerService 在无外部数仓时回退查询 */
  async findByOperator(
    operatorName: string,
    keyword?: string,
  ): Promise<{ items: ExternalStreamerItem[]; hasAllAccess: boolean }> {
    const name = (operatorName ?? '').trim();
    if (!name) return { items: [], hasAllAccess: false };
    const kw = (keyword ?? '').trim();

    const allAccessNames = (process.env.ALL_ACCESS_STREAMER_NAMES ?? '')
      .split(',')
      .map((n) => n.trim())
      .filter(Boolean);
    const hasAllAccess = allAccessNames.includes(name);

    if (hasAllAccess) {
      if (!kw) return { items: [], hasAllAccess: true };
      const rows = await this.db
        .select({
          nickname: localStreamer.nickname,
          sphId: localStreamer.sphId,
        })
        .from(localStreamer)
        .where(
          and(
            eq(localStreamer.active, true),
            ilike(localStreamer.nickname, `%${kw}%`),
          ),
        )
        .limit(50);
      return { items: rows, hasAllAccess: true };
    }

    const conditions = [
      eq(localStreamer.active, true),
      eq(localStreamer.operatorName, name),
    ];
    if (kw) {
      conditions.push(ilike(localStreamer.nickname, `%${kw}%`));
    }
    const rows = await this.db
      .select({
        nickname: localStreamer.nickname,
        sphId: localStreamer.sphId,
      })
      .from(localStreamer)
      .where(and(...conditions))
      .orderBy(asc(localStreamer.nickname));

    return { items: rows, hasAllAccess: false };
  }

  async search(keyword: string, limit = 50): Promise<ExternalStreamerItem[]> {
    const kw = (keyword ?? '').trim();
    const rows = kw
      ? await this.db
          .select({
            nickname: localStreamer.nickname,
            sphId: localStreamer.sphId,
          })
          .from(localStreamer)
          .where(
            and(
              eq(localStreamer.active, true),
              or(
                ilike(localStreamer.nickname, `%${kw}%`),
                ilike(localStreamer.sphId, `%${kw}%`),
              ),
            ),
          )
          .orderBy(asc(localStreamer.nickname))
          .limit(limit)
      : await this.db
          .select({
            nickname: localStreamer.nickname,
            sphId: localStreamer.sphId,
          })
          .from(localStreamer)
          .where(eq(localStreamer.active, true))
          .orderBy(asc(localStreamer.nickname))
          .limit(limit);

    return rows;
  }

  async findByGroup(
    groupLeaderName: string,
    keyword?: string,
  ): Promise<{ items: ExternalStreamerItem[]; available: boolean }> {
    const name = (groupLeaderName ?? '').trim();
    if (!name) return { items: [], available: true };
    const kw = (keyword ?? '').trim();
    const conditions = [
      eq(localStreamer.active, true),
      ilike(localStreamer.groupName, `%${name}%`),
    ];
    if (kw) {
      conditions.push(ilike(localStreamer.nickname, `%${kw}%`));
    }
    const rows = await this.db
      .select({
        nickname: localStreamer.nickname,
        sphId: localStreamer.sphId,
      })
      .from(localStreamer)
      .where(and(...conditions))
      .orderBy(asc(localStreamer.nickname));

    return { items: rows, available: true };
  }

  async getOperatorGroupMembers(): Promise<{
    map: Map<string, string>;
    available: boolean;
  }> {
    const rows = await this.db
      .select({
        operatorName: localStreamer.operatorName,
        groupName: localStreamer.groupName,
      })
      .from(localStreamer)
      .where(eq(localStreamer.active, true));

    const map = new Map<string, string>();
    for (const r of rows) {
      const op = r.operatorName.trim();
      const grp = r.groupName.trim();
      if (op && grp && !map.has(op)) {
        map.set(op, grp);
      }
    }
    return { map, available: true };
  }

  async getScoreMap(
    sphIds: string[],
    lateCountMap?: Map<string, number>,
  ): Promise<Map<string, LiveScoreItem>> {
    const result = new Map<string, LiveScoreItem>();
    const cleanIds = [...new Set(sphIds.map((id) => normalizeSphId(id)).filter(Boolean))];
    if (cleanIds.length === 0) return result;

    const rows = await this.db
      .select()
      .from(localStreamer)
      .where(
        and(eq(localStreamer.active, true), inArray(localStreamer.sphId, cleanIds)),
      );

    for (const row of rows) {
      const key = normalizeSphId(row.sphId);
      result.set(key, {
        score: Number(row.compositeScore ?? 60),
        grade: row.grade || 'B',
        level: '',
        signStatus: '',
        liveDays: 0,
        lateCount: lateCountMap?.get(key) ?? 0,
        nickname: row.nickname,
      });
    }
    return result;
  }
}
