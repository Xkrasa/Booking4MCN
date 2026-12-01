import { normalizeRoomName } from '@shared/room-name';

describe('normalizeRoomName — 直播间名称规范化', () => {
  it('将「B13楼（B1)」全半角括号混用规范为 B13-B1', () => {
    expect(normalizeRoomName('B13楼（B1)')).toBe('B13-B1');
    expect(normalizeRoomName('B13楼（B1）')).toBe('B13-B1');
  });

  it('将「B13楼-B2」规范为 B13-B2', () => {
    expect(normalizeRoomName('B13楼-B2')).toBe('B13-B2');
  });

  it('保持标准格式不变', () => {
    expect(normalizeRoomName('B13-B3')).toBe('B13-B3');
    expect(normalizeRoomName('B12-A1')).toBe('B12-A1');
    expect(normalizeRoomName('B12-A5')).toBe('B12-A5');
  });

  it('容忍首尾空格', () => {
    expect(normalizeRoomName('  B13楼（B1)  ')).toBe('B13-B1');
  });

  it('无法解析时原样返回', () => {
    expect(normalizeRoomName('随便一个名字')).toBe('随便一个名字');
    expect(normalizeRoomName('')).toBe('');
  });
});
