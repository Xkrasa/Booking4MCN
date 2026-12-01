const mockToastSuccess = jest.fn();

jest.mock('sonner', () => ({
  toast: {
    success: (...args: unknown[]) => mockToastSuccess(...args),
  },
}));

import { notifyActionSuccess } from '@/lib/toast-feedback';

describe('notifyActionSuccess', () => {
  beforeEach(() => {
    mockToastSuccess.mockClear();
  });

  it('保留服务端带业务明细的文案并去掉末尾感叹号/句号', () => {
    notifyActionSuccess('已停用，释放未来预约 2 条！', '已停用', {
      id: 'staff-status-1',
    });

    expect(mockToastSuccess).toHaveBeenCalledWith('已停用，释放未来预约 2 条', {
      id: 'staff-status-1',
    });
  });

  it('服务端返回空值或泛化词时回落到明确的动宾短句', () => {
    notifyActionSuccess('操作成功！', '审批已通过', { id: 'approval-1' });
    notifyActionSuccess(undefined, '规则已保存');

    expect(mockToastSuccess).toHaveBeenNthCalledWith(1, '审批已通过', {
      id: 'approval-1',
    });
    expect(mockToastSuccess).toHaveBeenNthCalledWith(2, '规则已保存', {});
  });
});
