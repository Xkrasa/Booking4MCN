import { buildBookingIcs, escapeCsvCell, serializeCsv } from '@shared/export-utils';

describe('安全导出工具（CSV / .ics / OPT-08）', () => {
  it('escapeCsvCell 拦截公式注入前导字符并正确处理引号与换行', () => {
    expect(escapeCsvCell(null)).toBe('');
    expect(escapeCsvCell(undefined)).toBe('');
    expect(escapeCsvCell('普通主播')).toBe('普通主播');
    expect(escapeCsvCell('=CMD|"/C calc"!A0')).toBe('"\'=CMD|""/C calc""!A0"');
    expect(escapeCsvCell('+SUM(A1:A2)')).toBe("'+SUM(A1:A2)");
    expect(escapeCsvCell('-1+1')).toBe("'-1+1");
    expect(escapeCsvCell('@HYPERLINK')).toBe("'@HYPERLINK");
    expect(escapeCsvCell('  =1+1')).toBe("'  =1+1");
    expect(escapeCsvCell('Room, A1\n第二行')).toBe('"Room, A1\n第二行"');
  });

  it('serializeCsv 输出带 UTF-8 BOM 与 CRLF 行尾', () => {
    const csv = serializeCsv(['日期', '主播'], [['2026-12-01', '=EVIL']]);
    expect(csv.startsWith('\uFEFF日期,主播\r\n')).toBe(true);
    expect(csv).toContain("2026-12-01,'=EVIL\r\n");
  });

  it('buildBookingIcs 正确处理常规时段、24点收播及跨午夜次日结束与转义', () => {
    const fixedNow = new Date('2026-12-01T08:00:00.000Z');

    const regular = buildBookingIcs({
      uid: 'bk-1@booking4mcn',
      title: '直播间A · 主播甲',
      date: '2026-12-01',
      startHour: 19,
      endHour: 22,
      location: '3F, 直播间A; 南区',
      description: '运营：张三\n类型：正式',
      now: fixedNow,
    });
    expect(regular).toContain('BEGIN:VCALENDAR\r\n');
    expect(regular).toContain('DTSTAMP:20261201T080000Z\r\n');
    expect(regular).toContain('DTSTART;TZID=Asia/Shanghai:20261201T190000\r\n');
    expect(regular).toContain('DTEND;TZID=Asia/Shanghai:20261201T220000\r\n');
    expect(regular).toContain('LOCATION:3F\\, 直播间A\\; 南区\r\n');
    expect(regular).toContain('DESCRIPTION:运营：张三\\n类型：正式\r\n');

    const untilMidnight = buildBookingIcs({
      uid: 'bk-2@booking4mcn',
      title: '晚班至24点',
      date: '2026-12-31',
      startHour: 20,
      endHour: 24,
      now: fixedNow,
    });
    expect(untilMidnight).toContain('DTSTART;TZID=Asia/Shanghai:20261231T200000\r\n');
    expect(untilMidnight).toContain('DTEND;TZID=Asia/Shanghai:20270101T000000\r\n');

    const crossMidnight = buildBookingIcs({
      uid: 'bk-3@booking4mcn',
      title: '跨午夜场次',
      date: '2026-12-01',
      startHour: 22,
      endHour: 2,
      now: fixedNow,
    });
    expect(crossMidnight).toContain('DTSTART;TZID=Asia/Shanghai:20261201T220000\r\n');
    expect(crossMidnight).toContain('DTEND;TZID=Asia/Shanghai:20261202T020000\r\n');
  });
});
