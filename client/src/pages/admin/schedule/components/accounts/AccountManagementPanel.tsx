import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { KeyRound, Plus } from 'lucide-react';
import { toast } from 'sonner';
import { apiClient } from '@/lib/api-client';
import { extractApiErrorMessage } from '@/lib/api-error';
import { staffKeys } from '@/api/admin-panel-queries';
import { DataTable, type DataTableColumn } from '@/components/business-ui/data-table';
import { FieldChip } from '@/components/business-ui/field-chip';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  ASSIGNABLE_ROLES,
  ROLES_REQUIRING_DOMAIN_CODE,
  USER_ROLE_LABELS,
  type AssignableRoleEnum,
} from '@shared/staff';
import type {
  AccountListItem,
  AccountStatus,
  CreateAccountBody,
  UpdateAccountStatusBody,
  UpdateAccountStatusResult,
} from '@shared/account';
import type { UserRole } from '@shared/user-profile';

const ACCOUNT_QUERY_KEY = ['auth-accounts'];

function formatDate(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '—' : date.toLocaleString('zh-CN', { hour12: false });
}

export default function AccountManagementPanel() {
  const queryClient = useQueryClient();
  const [createOpen, setCreateOpen] = useState(false);
  const [resetTarget, setResetTarget] = useState<AccountListItem | null>(null);
  const [disableTarget, setDisableTarget] = useState<AccountListItem | null>(null);
  const [disableStaffChecked, setDisableStaffChecked] = useState(true);
  const [username, setUsername] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [passwordConfirmation, setPasswordConfirmation] = useState('');
  const [selectedRoles, setSelectedRoles] = useState<Set<UserRole>>(new Set());
  const [domainCodes, setDomainCodes] = useState<Partial<Record<UserRole, string>>>({});
  const [newPassword, setNewPassword] = useState('');
  const [newPasswordConfirmation, setNewPasswordConfirmation] = useState('');

  const { data = [], isLoading, error, refetch } = useQuery({
    queryKey: ACCOUNT_QUERY_KEY,
    queryFn: async () => {
      const res = await apiClient.get('/api/auth/accounts');
      return res.data as AccountListItem[];
    },
  });

  const invalidateAccountsAndStaff = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ACCOUNT_QUERY_KEY }),
      queryClient.invalidateQueries({ queryKey: staffKeys.all }),
    ]);
  };

  const createMutation = useMutation({
    mutationFn: async (input: CreateAccountBody) => {
      const res = await apiClient.post('/api/auth/accounts', input);
      return res.data;
    },
    onSuccess: async () => {
      await invalidateAccountsAndStaff();
      setCreateOpen(false);
      toast.success('账号已创建');
    },
    onError: (err) => toast.error(extractApiErrorMessage(err, '创建账号失败')),
  });

  const statusMutation = useMutation({
    mutationFn: async ({
      userId,
      status,
      disableStaff,
    }: { userId: string } & UpdateAccountStatusBody) => {
      const body: UpdateAccountStatusBody =
        disableStaff !== undefined ? { status, disableStaff } : { status };
      const res = await apiClient.patch(
        `/api/auth/accounts/${encodeURIComponent(userId)}/status`,
        body,
      );
      return res.data as UpdateAccountStatusResult;
    },
    onSuccess: async (result, variables) => {
      await invalidateAccountsAndStaff();
      setDisableTarget(null);
      if (variables.status === 'active') {
        toast.success('账号已启用');
        return;
      }
      if (result?.staffDisabled) {
        const released = result.releasedBookingCount ?? 0;
        toast.success(
          released > 0
            ? `账号与人员名册已停用（已释放未来调试预约 ${released} 条）`
            : '账号与人员名册已停用',
        );
        return;
      }
      toast.success('账号已停用');
    },
    onError: (err) => toast.error(extractApiErrorMessage(err, '更新账号状态失败')),
  });

  const resetMutation = useMutation({
    mutationFn: async ({ userId, password: nextPassword }: { userId: string; password: string }) => {
      const res = await apiClient.post(
        `/api/auth/accounts/${encodeURIComponent(userId)}/reset-password`,
        { password: nextPassword },
      );
      return res.data;
    },
    onSuccess: async () => {
      setResetTarget(null);
      setNewPassword('');
      setNewPasswordConfirmation('');
      toast.success('密码已重置，该账号需要重新登录');
    },
    onError: (err) => toast.error(extractApiErrorMessage(err, '重置密码失败')),
  });

  const openCreateDialog = () => {
    setUsername('');
    setDisplayName('');
    setEmail('');
    setPassword('');
    setPasswordConfirmation('');
    setSelectedRoles(new Set());
    setDomainCodes({});
    setCreateOpen(true);
  };

  const openResetDialog = (account: AccountListItem) => {
    setNewPassword('');
    setNewPasswordConfirmation('');
    setResetTarget(account);
  };

  const toggleRole = (role: UserRole, checked: boolean) => {
    setSelectedRoles((prev) => {
      const next = new Set(prev);
      if (checked) next.add(role);
      else next.delete(role);
      return next;
    });
  };

  const handleToggleAccountStatus = (row: AccountListItem) => {
    const nextStatus: AccountStatus = row.status === 'active' ? 'disabled' : 'active';
    if (nextStatus === 'disabled' && row.staffStatus === 'active') {
      setDisableStaffChecked(true);
      setDisableTarget(row);
      return;
    }
    statusMutation.mutate({ userId: row.userId, status: nextStatus });
  };

  const handleCreateSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (!/^[A-Za-z0-9_.-]{3,64}$/.test(username.trim())) {
      toast.error('账号须为 3-64 位字母、数字、点、下划线或连字符');
      return;
    }
    if (!displayName.trim()) {
      toast.error('姓名不能为空');
      return;
    }
    if (password.length < 12 || password.length > 128) {
      toast.error('密码长度须为 12 到 128 个字符');
      return;
    }
    if (password !== passwordConfirmation) {
      toast.error('两次输入的密码不一致');
      return;
    }

    const initialRoles = ASSIGNABLE_ROLES.filter((role) => selectedRoles.has(role)).map((role) => {
      const trimmedCode = (domainCodes[role] ?? '').trim();
      return trimmedCode
        ? { role: role as AssignableRoleEnum, domainCode: trimmedCode }
        : { role: role as AssignableRoleEnum };
    });

    const payload: CreateAccountBody = {
      username: username.trim(),
      displayName: displayName.trim(),
      email: email.trim() || undefined,
      password,
      ...(initialRoles.length > 0 ? { initialRoles } : {}),
    };
    createMutation.mutate(payload);
  };

  const handleResetSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (!resetTarget) return;
    if (newPassword.length < 12 || newPassword.length > 128) {
      toast.error('密码长度须为 12 到 128 个字符');
      return;
    }
    if (newPassword !== newPasswordConfirmation) {
      toast.error('两次输入的新密码不一致');
      return;
    }
    resetMutation.mutate({ userId: resetTarget.userId, password: newPassword });
  };

  const columns: DataTableColumn<AccountListItem>[] = [
    {
      key: 'displayName',
      header: '姓名',
      cell: (row) => <span className="font-semibold text-foreground">{row.displayName}</span>,
    },
    {
      key: 'username',
      header: '登录账号',
      cell: (row) => <code className="font-mono text-xs text-muted-foreground">{row.username}</code>,
    },
    {
      key: 'email',
      header: '邮箱',
      cell: (row) => row.email || <span className="text-muted-foreground">—</span>,
    },
    {
      key: 'roles',
      header: '业务角色',
      cell: (row) => {
        const activeRoles = (row.roles ?? []).filter((r) => r.active);
        if (activeRoles.length === 0 && row.staffStatus !== 'disabled') {
          return <span className="text-muted-foreground">—</span>;
        }
        return (
          <div className="flex flex-wrap items-center gap-1">
            {activeRoles.map((r) => (
              <FieldChip key={r.role} family="confirmed">
                {USER_ROLE_LABELS[r.role] ?? r.role}
              </FieldChip>
            ))}
            {row.staffStatus === 'disabled' && (
              <FieldChip family="neutral">名册已停用</FieldChip>
            )}
          </div>
        );
      },
    },
    {
      key: 'status',
      header: '状态',
      cell: (row) => (
        <FieldChip family={row.status === 'active' ? 'ok' : 'neutral'}>
          {row.status === 'active' ? '已启用' : '已停用'}
        </FieldChip>
      ),
    },
    {
      key: 'createdAt',
      header: '创建时间',
      cell: (row) => <span className="tabular-nums text-muted-foreground">{formatDate(row.createdAt)}</span>,
    },
    {
      key: 'actions',
      header: '操作',
      align: 'right',
      cell: (row) => (
        <div className="inline-flex flex-wrap items-center justify-end gap-1">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => openResetDialog(row)}
            aria-label={`重置 ${row.displayName} 的密码`}
          >
            <KeyRound className="size-3.5" />
            重置密码
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={statusMutation.isPending}
            onClick={() => handleToggleAccountStatus(row)}
          >
            {row.status === 'active' ? '停用' : '启用'}
          </Button>
        </div>
      ),
    },
  ];

  return (
    <div className="space-y-4">
      <div className="rounded-lg border border-border bg-card p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div className="space-y-0.5">
            <h2 className="text-sm font-bold text-foreground">账号管理</h2>
            <p className="text-xs text-muted-foreground">
              创建本地登录账号、同步名册初始角色或启停访问权限
            </p>
          </div>
          <Button type="button" size="sm" onClick={openCreateDialog} className="rounded-md">
            <Plus className="size-3.5" />
            新增账号
          </Button>
        </div>

        <DataTable
          columns={columns}
          data={data}
          rowKey={(row) => row.userId}
          isLoading={isLoading}
          error={error}
          onRetry={() => void refetch()}
          emptyTitle="暂无账号"
          emptyDescription="点击「新增账号」创建本地登录账号"
          emptyCompact
        />
      </div>

      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogContent className="rounded-lg">
          <DialogHeader>
            <DialogTitle>新增账号</DialogTitle>
            <DialogDescription>创建后同步进入人员名册，请将初始密码安全告知使用人</DialogDescription>
          </DialogHeader>
          <form onSubmit={handleCreateSubmit} className="space-y-3">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="account-username" className="text-xs">登录账号 *</Label>
                <Input
                  id="account-username"
                  value={username}
                  onChange={(event) => setUsername(event.target.value)}
                  placeholder="3-64 位字母、数字或 _ . -"
                  autoComplete="off"
                  minLength={3}
                  maxLength={64}
                  required
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="account-display-name" className="text-xs">姓名 *</Label>
                <Input
                  id="account-display-name"
                  value={displayName}
                  onChange={(event) => setDisplayName(event.target.value)}
                  maxLength={100}
                  required
                />
              </div>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="account-email" className="text-xs">邮箱（选填）</Label>
              <Input
                id="account-email"
                type="email"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                autoComplete="off"
              />
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="account-password" className="text-xs">初始密码 *</Label>
                <Input
                  id="account-password"
                  type="password"
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  autoComplete="new-password"
                  minLength={12}
                  maxLength={128}
                  required
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="account-password-confirmation" className="text-xs">确认初始密码 *</Label>
                <Input
                  id="account-password-confirmation"
                  type="password"
                  value={passwordConfirmation}
                  onChange={(event) => setPasswordConfirmation(event.target.value)}
                  autoComplete="new-password"
                  minLength={12}
                  maxLength={128}
                  required
                />
              </div>
            </div>
            <p className="text-xs text-muted-foreground">密码长度须为 12 到 128 个字符</p>

            <div className="space-y-2 rounded-md border border-border p-3">
              <div className="space-y-0.5">
                <Label className="text-xs">初始业务角色（选填）</Label>
                <p className="text-xs text-muted-foreground">
                  未勾选时将按默认「运营」建档并记为待确认；管理员权限仅通过部署配置 ADMIN_USER_IDS 授予
                </p>
              </div>
              <div className="grid grid-cols-2 gap-2">
                {ASSIGNABLE_ROLES.map((role) => {
                  const checked = selectedRoles.has(role);
                  const needsDomain = ROLES_REQUIRING_DOMAIN_CODE.includes(role);
                  return (
                    <div key={role} className="space-y-1.5">
                      <label className="flex items-center gap-2 text-xs text-foreground cursor-pointer">
                        <Checkbox
                          id={`account-role-${role}`}
                          checked={checked}
                          onCheckedChange={(val) => toggleRole(role, val === true)}
                        />
                        <span>{USER_ROLE_LABELS[role]}</span>
                      </label>
                      {checked && needsDomain && (
                        <Input
                          value={domainCodes[role] ?? ''}
                          onChange={(event) =>
                            setDomainCodes((prev) => ({ ...prev, [role]: event.target.value }))
                          }
                          placeholder="域内标识（留空自动生成）"
                          maxLength={64}
                          className="h-7 text-xs"
                        />
                      )}
                    </div>
                  );
                })}
              </div>
            </div>

            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setCreateOpen(false)}>
                取消
              </Button>
              <Button type="submit" disabled={createMutation.isPending}>
                {createMutation.isPending ? '创建中...' : '创建账号'}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={Boolean(resetTarget)} onOpenChange={(open) => !open && setResetTarget(null)}>
        <DialogContent className="rounded-lg max-w-md">
          <DialogHeader>
            <DialogTitle>重置密码</DialogTitle>
            <DialogDescription>
              为「{resetTarget?.displayName}」设置新密码，重置后该账号需要重新登录
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleResetSubmit} className="space-y-3">
            <div className="space-y-1.5">
              <Label htmlFor="reset-password" className="text-xs">新密码 *</Label>
              <Input
                id="reset-password"
                type="password"
                value={newPassword}
                onChange={(event) => setNewPassword(event.target.value)}
                autoComplete="new-password"
                minLength={12}
                maxLength={128}
                required
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="reset-password-confirmation" className="text-xs">确认新密码 *</Label>
              <Input
                id="reset-password-confirmation"
                type="password"
                value={newPasswordConfirmation}
                onChange={(event) => setNewPasswordConfirmation(event.target.value)}
                autoComplete="new-password"
                minLength={12}
                maxLength={128}
                required
              />
            </div>
            <p className="text-xs text-muted-foreground">密码长度须为 12 到 128 个字符</p>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setResetTarget(null)}>
                取消
              </Button>
              <Button type="submit" disabled={resetMutation.isPending}>
                {resetMutation.isPending ? '重置中...' : '确认重置'}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <AlertDialog open={Boolean(disableTarget)} onOpenChange={(open) => !open && setDisableTarget(null)}>
        <AlertDialogContent className="rounded-lg">
          <AlertDialogHeader>
            <AlertDialogTitle>确认停用账号「{disableTarget?.displayName}」？</AlertDialogTitle>
            <AlertDialogDescription>
              停用后将立即撤销该账号的所有活跃会话并禁止登录。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <label className="flex items-start gap-2 rounded-md border border-border p-3 text-xs text-foreground cursor-pointer">
            <Checkbox
              id="disable-staff-checkbox"
              checked={disableStaffChecked}
              onCheckedChange={(val) => setDisableStaffChecked(val === true)}
              className="mt-0.5"
            />
            <span>同时停用人员名册（如为调试师将释放其未来调试预约）</span>
          </label>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction
              disabled={statusMutation.isPending}
              onClick={() => {
                if (!disableTarget) return;
                statusMutation.mutate({
                  userId: disableTarget.userId,
                  status: 'disabled',
                  disableStaff: disableStaffChecked,
                });
              }}
            >
              确认停用
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
