import {
  invalidArtistSlots,
  normalizeArtistSlots,
  parseArtistSlots,
} from '@shared/artist-slot';
import { isOwnArtistSlot } from '@server/common/artist-slot';

/**
 * 妆造工位归属判定（`staff.artist_slots`）的行为测试。
 *
 * 覆盖与证伪点：
 *  - 档位名（`妆造师A`）与人名（`妆造负责人`）分离：只认人名时，负责该工位的妆造师永远录不了考勤；
 *  - 换人只改登记：工位改登记给别人后，前一人立即失去归属（不依赖历史数据迁移）；
 *  - 脏值不入判定：不在 `MAKEUP_ARTIST_OPTIONS` 里的名字既不匹配，也能被保存校验拦下。
 */
describe('artist-slot', () => {
  describe('parseArtistSlots', () => {
    it('空值返回空数组', () => {
      expect(parseArtistSlots(null)).toEqual([]);
      expect(parseArtistSlots('')).toEqual([]);
      expect(parseArtistSlots('  ')).toEqual([]);
    });

    it('支持英文逗号、中文逗号与顿号，并忽略首尾分隔符', () => {
      expect(parseArtistSlots('妆造师A,妆造师B')).toEqual([
        '妆造师A',
        '妆造师B',
      ]);
      expect(parseArtistSlots('妆造师A，妆造师B、')).toEqual([
        '妆造师A',
        '妆造师B',
      ]);
    });

    it('去重并去掉单项前后空格', () => {
      expect(parseArtistSlots(' 妆造师A , 妆造师A ,妆造师B')).toEqual([
        '妆造师A',
        '妆造师B',
      ]);
    });
  });

  describe('normalizeArtistSlots', () => {
    it('按选项顺序归一，并剔除非法工位名', () => {
      expect(normalizeArtistSlots('妆造师B,妆造师A,化妆师a')).toBe(
        '妆造师A,妆造师B',
      );
    });

    it('没有合法值时返回空串', () => {
      expect(normalizeArtistSlots('化妆师a')).toBe('');
      expect(normalizeArtistSlots(null)).toBe('');
    });
  });

  describe('invalidArtistSlots', () => {
    it('只返回不在选项里的名字', () => {
      expect(invalidArtistSlots('妆造师A,化妆师a')).toEqual(['化妆师a']);
      expect(invalidArtistSlots('妆造师A,妆造师B')).toEqual([]);
    });
  });

  describe('isOwnArtistSlot', () => {
    const wangyuan = {
      name: '妆造负责人',
      artistSlots: '妆造师A,妆造师B',
    };

    it('名册记录缺失时一律不归属', () => {
      expect(isOwnArtistSlot(null, '妆造师A')).toBe(false);
      expect(isOwnArtistSlot(undefined, '妆造师A')).toBe(false);
    });

    it('档位名与负责工位一致时归属', () => {
      expect(isOwnArtistSlot(wangyuan, '妆造师A')).toBe(true);
      expect(isOwnArtistSlot(wangyuan, '妆造师B')).toBe(true);
    });

    it('档位名与其人名一致时归属（历史按人名落库的档位）', () => {
      expect(isOwnArtistSlot(wangyuan, '妆造负责人')).toBe(true);
    });

    it('工位已改登记给别人时，前一人不再归属', () => {
      const yuJie = { name: '调试师乙', artistSlots: '妆造师B' };
      expect(isOwnArtistSlot(yuJie, '妆造师B')).toBe(true);
      expect(isOwnArtistSlot(yuJie, '妆造师A')).toBe(false);
      expect(isOwnArtistSlot(wangyuan, '妆造师C')).toBe(false);
    });

    it('空档位名或空记录名不会误判为归属', () => {
      expect(isOwnArtistSlot(wangyuan, '')).toBe(false);
      expect(isOwnArtistSlot(wangyuan, '  ')).toBe(false);
      expect(isOwnArtistSlot({ name: '', artistSlots: '' }, '')).toBe(false);
    });
  });
});
