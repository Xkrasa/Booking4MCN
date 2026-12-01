export interface LocalStreamerItem {
  id: string;
  sphId: string;
  nickname: string;
  operatorName: string;
  groupName: string;
  compositeScore: number;
  grade: string;
  monthlyRevenue: number;
  active: boolean;
  updatedAt?: string;
}

export interface UpsertLocalStreamerPayload {
  sphId: string;
  nickname: string;
  operatorName?: string;
  groupName?: string;
  compositeScore?: number;
  grade?: string;
  monthlyRevenue?: number;
  active?: boolean;
}

export interface CsvImportResult {
  imported: number;
  updated: number;
  skipped: number;
  errors: string[];
}

const HEADER_ALIASES: Record<string, keyof UpsertLocalStreamerPayload> = {
  sphid: 'sphId',
  sph_id: 'sphId',
  视频号id: 'sphId',
  主播id: 'sphId',
  platform_code: 'sphId',
  nickname: 'nickname',
  nick_name: 'nickname',
  昵称: 'nickname',
  主播昵称: 'nickname',
  operatorname: 'operatorName',
  operator_name: 'operatorName',
  operator: 'operatorName',
  运营: 'operatorName',
  责任运营: 'operatorName',
  groupname: 'groupName',
  group_name: 'groupName',
  分组: 'groupName',
  运营组: 'groupName',
  compositescore: 'compositeScore',
  composite_score: 'compositeScore',
  score: 'compositeScore',
  评分: 'compositeScore',
  综合评分: 'compositeScore',
  grade: 'grade',
  等级: 'grade',
  monthlyrevenue: 'monthlyRevenue',
  monthly_revenue: 'monthlyRevenue',
  revenue: 'monthlyRevenue',
  月流水: 'monthlyRevenue',
};

function splitCsvLine(line: string): string[] {
  const cells: string[] = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
      continue;
    }
    if (ch === ',' && !inQuotes) {
      cells.push(current.trim());
      current = '';
      continue;
    }
    current += ch;
  }
  cells.push(current.trim());
  return cells;
}

function normalizeHeader(cell: string): string {
  return cell.trim().toLowerCase().replace(/[\s\-()（）]/g, '');
}

/** 解析本地主播 CSV 文本（兼容 UTF-8 BOM、CRLF/LF 与中英文表头） */
export function parseLocalStreamerCsv(csvText: string): {
  rows: UpsertLocalStreamerPayload[];
  errors: string[];
} {
  const clean = (csvText ?? '').replace(/^\uFEFF/, '');
  const lines = clean
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  if (lines.length === 0) {
    return { rows: [], errors: ['CSV 内容为空'] };
  }

  const headerCells = splitCsvLine(lines[0]);
  const colMapping = new Map<number, keyof UpsertLocalStreamerPayload>();

  headerCells.forEach((cell, idx) => {
    const mapped = HEADER_ALIASES[normalizeHeader(cell)];
    if (mapped) {
      colMapping.set(idx, mapped);
    }
  });

  const mappedFields = new Set(colMapping.values());
  if (!mappedFields.has('sphId') || !mappedFields.has('nickname')) {
    return {
      rows: [],
      errors: [
        '表头缺少必填列：需要包含 sphId（或 视频号ID/主播ID）与 nickname（或 昵称/主播昵称）',
      ],
    };
  }

  const rows: UpsertLocalStreamerPayload[] = [];
  const errors: string[] = [];

  for (let i = 1; i < lines.length; i += 1) {
    const cells = splitCsvLine(lines[i]);
    const record: Partial<Record<keyof UpsertLocalStreamerPayload, string>> = {};
    colMapping.forEach((field, colIdx) => {
      record[field] = (cells[colIdx] ?? '').trim();
    });

    const sphId = record.sphId ?? '';
    const nickname = record.nickname ?? '';
    if (!sphId || !nickname) {
      errors.push(`第 ${i + 1} 行缺少 sphId 或 nickname，已跳过`);
      continue;
    }

    const scoreRaw = record.compositeScore;
    let compositeScore = 60;
    if (scoreRaw !== undefined && scoreRaw !== '') {
      const parsed = Number(scoreRaw);
      if (!Number.isFinite(parsed) || parsed < 0 || parsed > 1000) {
        errors.push(`第 ${i + 1} 行评分「${scoreRaw}」无效，已跳过`);
        continue;
      }
      compositeScore = parsed;
    }

    const revRaw = record.monthlyRevenue;
    let monthlyRevenue = 0;
    if (revRaw !== undefined && revRaw !== '') {
      const parsed = Number(revRaw);
      if (!Number.isFinite(parsed) || parsed < 0) {
        errors.push(`第 ${i + 1} 行月流水「${revRaw}」无效，已跳过`);
        continue;
      }
      monthlyRevenue = parsed;
    }

    const grade = (record.grade ?? '').trim().toUpperCase() || 'B';

    rows.push({
      sphId,
      nickname,
      operatorName: record.operatorName ?? '',
      groupName: record.groupName ?? '',
      compositeScore,
      grade: grade.slice(0, 8),
      monthlyRevenue,
      active: true,
    });
  }

  return { rows, errors };
}
