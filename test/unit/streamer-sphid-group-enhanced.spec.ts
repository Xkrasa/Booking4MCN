import { calcBanScore } from '@shared/makeup-booking';
import { formatCleanOperatorGroup as formatCleanGroup } from '@shared/schedule-board';

describe('三大核心能力升级单元测试 (SphID加固 + 考勤建档 + 运营组清洗)', () => {
  describe('需求3：改名场景下基于 SphID 与历史昵称的双向违约继承', () => {
    it('违约次数计算应正确折算封禁判定（违约2次即封禁）', () => {
      expect(calcBanScore(2, 0)).toBe(2);
      expect(calcBanScore(1, 2)).toBe(2);
      expect(calcBanScore(1, 1)).toBe(1);
    });
  });

  describe('需求2：运营组短名称提取与脏数据清洗逻辑', () => {

    it('标准短组名应直接保留', () => {
      expect(formatCleanGroup('二组')).toBe('二组');
      expect(formatCleanGroup('电商1组')).toBe('电商1组');
    });

    it('长层级部门名应智能提取最后一截短组名', () => {
      expect(formatCleanGroup('直播电商运营一部-杭州服饰二组')).toBe('杭州服饰二组');
      expect(formatCleanGroup('业务部_华东区_女装3组')).toBe('女装3组');
    });

    it('脏数据应自动过滤为空字符串（不展示脏尾缀）', () => {
      expect(formatCleanGroup('-')).toBe('');
      expect(formatCleanGroup('null')).toBe('');
      expect(formatCleanGroup('暂无')).toBe('');
      expect(formatCleanGroup('未分组')).toBe('');
      expect(formatCleanGroup('  ')).toBe('');
      expect(formatCleanGroup(null)).toBe('');
      expect(formatCleanGroup(undefined)).toBe('');
    });
  });
});
