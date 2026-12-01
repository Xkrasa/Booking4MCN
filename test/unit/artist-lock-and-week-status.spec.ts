import { MAKEUP_ARTIST_SLOT_TARGETS } from '@shared/room-maintenance';
import { minutesOverlap } from '@shared/time-interval';
import { MAKEUP_SLOT_MINUTES } from '@shared/makeup-booking';
import { getCurrentWeekMonday } from '@shared/booking-window';

describe('化妆师独立锁定与周跨度管控专项测试', () => {
  describe('MAKEUP_ARTIST_SLOT_TARGETS 常量配置', () => {
    it('包含化妆台 A (妆造师A) 与 化妆台 B (妆造师B)', () => {
      expect(MAKEUP_ARTIST_SLOT_TARGETS).toHaveLength(2);
      expect(MAKEUP_ARTIST_SLOT_TARGETS[0]).toEqual({
        id: 'artist_a',
        name: '化妆台 A (妆造师A)',
        artistName: '妆造师A',
      });
      expect(MAKEUP_ARTIST_SLOT_TARGETS[1]).toEqual({
        id: 'artist_b',
        name: '化妆台 B (妆造师B)',
        artistName: '妆造师B',
      });
    });
  });

  describe('化妆师锁定与档位重叠匹配逻辑', () => {
    // 模拟维保/锁定块
    const blocks = [
      {
        roomType: 'artist',
        roomId: 'artist_a',
        startMinute: 880, // 第2档 14:40-16:10
        endMinute: 970,
      },
    ];

    function checkArtistLocked(artist: string, slotIndex: number): boolean {
      const range = MAKEUP_SLOT_MINUTES[slotIndex];
      if (!range) return false;
      const targetId = artist.includes('A') ? 'artist_a' : artist.includes('B') ? 'artist_b' : artist;
      return blocks.some(
        (b) =>
          b.roomType === 'artist' &&
          b.roomId === targetId &&
          minutesOverlap(range.start, range.end, b.startMinute, b.endMinute),
      );
    }

    it('妆造师A 在第2档被锁定时，检查应返回 true（已锁定）', () => {
      expect(checkArtistLocked('妆造师A', 2)).toBe(true);
    });

    it('妆造师A 在第1档未被锁定，检查应返回 false（正常开放）', () => {
      expect(checkArtistLocked('妆造师A', 1)).toBe(false);
    });

    it('妆造师B 在第2档未被锁定，检查应返回 false（正常开放，不受妆造师A影响）', () => {
      expect(checkArtistLocked('妆造师B', 2)).toBe(false);
    });
  });

  describe('周范围与日期段计算逻辑', () => {
    function getWeekSpan(dateStr: string): { start: string; end: string } {
      const start = getCurrentWeekMonday(new Date(`${dateStr}T12:00:00+08:00`));
      const d = new Date(start + 'T00:00:00Z');
      d.setUTCDate(d.getUTCDate() + 6);
      const end = d.toISOString().slice(0, 10);
      return { start, end };
    }

    it('2026-08-30 (周日) 计算得到的周区间应为 2026-08-24 (周一) 至 2026-08-30 (周日)', () => {
      const span = getWeekSpan('2026-08-30');
      expect(span.start).toBe('2026-08-24');
      expect(span.end).toBe('2026-08-30');
    });

    it('2026-08-24 (周一) 计算得到的周区间应相同', () => {
      const span = getWeekSpan('2026-08-24');
      expect(span.start).toBe('2026-08-24');
      expect(span.end).toBe('2026-08-30');
    });
  });
});
