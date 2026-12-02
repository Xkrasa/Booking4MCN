import { getAvatarInitial, resolveAvatarDisplay } from '@shared/avatar-display';

describe('头像兜底解析（OPT-01）', () => {
  it('空字符串或空白头像降级为姓名首字，不走图片渲染', () => {
    expect(resolveAvatarDisplay('', '系统管理员')).toEqual({
      kind: 'initial',
      initial: '系',
    });
    expect(resolveAvatarDisplay('   ', 'alice')).toEqual({
      kind: 'initial',
      initial: 'A',
    });
    expect(resolveAvatarDisplay(null, '')).toEqual({
      kind: 'initial',
      initial: '?',
    });
  });

  it('有效头像保留去空白后的 URL', () => {
    expect(resolveAvatarDisplay(' https://example.com/a.png ', '张三')).toEqual({
      kind: 'image',
      src: 'https://example.com/a.png',
      initial: '张',
    });
  });

  it('getAvatarInitial 正确提取首字', () => {
    expect(getAvatarInitial('  bob ')).toBe('B');
    expect(getAvatarInitial(undefined)).toBe('?');
  });
});
