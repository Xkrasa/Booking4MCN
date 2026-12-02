const FORMULA_PREFIX_RE = /^[\s\u00A0]*[=+\-@\t\r]/;

/**
 * 单个 CSV 单元格转义：
 * 1. 对去除前导空白后以 `= + - @ \t \r` 开头的值前置单引号，防止 Excel 公式注入（CSV Injection）；
 * 2. 若包含逗号、双引号或换行，使用 RFC 4180 双引号包裹并双写内部双引号。
 */
export function escapeCsvCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  let text = String(value);
  if (FORMULA_PREFIX_RE.test(text)) {
    text = `'${text}`;
  }
  if (/[",\r\n]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

/**
 * 序列化带 UTF-8 BOM 的 CSV 字符串，避免 Windows Excel 直接打开中文乱码。
 */
export function serializeCsv(
  headers: readonly string[],
  rows: readonly (readonly unknown[])[],
): string {
  const lines = [
    headers.map(escapeCsvCell).join(','),
    ...rows.map((row) => row.map(escapeCsvCell).join(',')),
  ];
  return `\uFEFF${lines.join('\r\n')}\r\n`;
}

export interface BookingIcsInput {
  uid: string;
  title: string;
  /** YYYY-MM-DD */
  date: string;
  /** 0-23 */
  startHour: number;
  /** 1-24；<= startHour 时视为次日结束 */
  endHour: number;
  location?: string;
  description?: string;
  /** 可选时间戳（用于测试稳定断言），默认当前 UTC 时间 */
  now?: Date;
}

function addDaysToYmd(ymd: string, deltaDays: number): string {
  const parts = ymd.split('-').map(Number);
  if (parts.length !== 3 || parts.some(Number.isNaN)) {
    return ymd;
  }
  const [y, m, d] = parts;
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  const yy = dt.getUTCFullYear();
  const mm = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(dt.getUTCDate()).padStart(2, '0');
  return `${yy}-${mm}-${dd}`;
}

function formatIcsLocalDateTime(ymd: string, hour: number): string {
  const compactDate = ymd.replace(/-/g, '');
  const hh = String(Math.max(0, Math.min(23, hour))).padStart(2, '0');
  return `${compactDate}T${hh}0000`;
}

function formatIcsUtcStamp(date: Date): string {
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, '0');
  const d = String(date.getUTCDate()).padStart(2, '0');
  const hh = String(date.getUTCHours()).padStart(2, '0');
  const mm = String(date.getUTCMinutes()).padStart(2, '0');
  const ss = String(date.getUTCSeconds()).padStart(2, '0');
  return `${y}${m}${d}T${hh}${mm}${ss}Z`;
}

function escapeIcsText(text: string): string {
  return text
    .replace(/\\/g, '\\\\')
    .replace(/\r\n|\r|\n/g, '\\n')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,');
}

/**
 * 生成符合 RFC 5545 的标准单场预约 `.ics` 日历文本（Asia/Shanghai）。
 */
export function buildBookingIcs(input: BookingIcsInput): string {
  const isCrossDay = input.endHour === 24 || input.endHour <= input.startHour;
  const endDate = isCrossDay ? addDaysToYmd(input.date, 1) : input.date;
  const normalizedEndHour = input.endHour === 24 ? 0 : input.endHour;

  const dtStart = formatIcsLocalDateTime(input.date, input.startHour);
  const dtEnd = formatIcsLocalDateTime(endDate, normalizedEndHour);
  const dtStamp = formatIcsUtcStamp(input.now ?? new Date());

  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Booking4MCN//Schedule Export//CN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    'BEGIN:VTIMEZONE',
    'TZID:Asia/Shanghai',
    'BEGIN:STANDARD',
    'DTSTART:19700101T000000',
    'TZOFFSETFROM:+0800',
    'TZOFFSETTO:+0800',
    'TZNAME:CST',
    'END:STANDARD',
    'END:VTIMEZONE',
    'BEGIN:VEVENT',
    `UID:${escapeIcsText(input.uid)}`,
    `DTSTAMP:${dtStamp}`,
    `DTSTART;TZID=Asia/Shanghai:${dtStart}`,
    `DTEND;TZID=Asia/Shanghai:${dtEnd}`,
    `SUMMARY:${escapeIcsText(input.title)}`,
  ];

  if (input.location?.trim()) {
    lines.push(`LOCATION:${escapeIcsText(input.location.trim())}`);
  }
  if (input.description?.trim()) {
    lines.push(`DESCRIPTION:${escapeIcsText(input.description.trim())}`);
  }

  lines.push('END:VEVENT', 'END:VCALENDAR');
  return `${lines.join('\r\n')}\r\n`;
}
