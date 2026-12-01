import { useState, type FormEvent } from 'react';
import { useMutation } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { toast } from 'sonner';
import { useAuthActions } from '@/hooks/use-auth-session';
import { apiClient } from '@/lib/api-client';
import { extractApiErrorMessage } from '@/lib/api-error';
import { logger } from '@/lib/logger';
import { Button } from '@/components/ui/button';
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

interface ChangePasswordDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function ChangePasswordDialog({ open, onOpenChange }: ChangePasswordDialogProps) {
  const navigate = useNavigate();
  const { logout } = useAuthActions();
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [newPasswordConfirmation, setNewPasswordConfirmation] = useState('');
  const [reloginPending, setReloginPending] = useState(false);

  const mutation = useMutation({
    mutationFn: async () => {
      const res = await apiClient.post('/api/auth/change-password', {
        currentPassword,
        newPassword,
      });
      return res.data;
    },
    onSuccess: async () => {
      setReloginPending(true);
      toast.success('密码修改成功，请使用新密码重新登录');
      try {
        await logout();
        navigate('/login', { replace: true });
      } catch (err) {
        logger.error('修改密码后退出登录异常:', err instanceof Error ? err.message : String(err));
        navigate('/login', { replace: true });
      }
    },
    onError: (err) => toast.error(extractApiErrorMessage(err, '修改密码失败')),
  });

  const handleOpenChange = (nextOpen: boolean) => {
    if (reloginPending) return;
    onOpenChange(nextOpen);
    if (!nextOpen) {
      setCurrentPassword('');
      setNewPassword('');
      setNewPasswordConfirmation('');
    }
  };

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (!currentPassword) {
      toast.error('请输入当前密码');
      return;
    }
    if (newPassword.length < 12 || newPassword.length > 128) {
      toast.error('新密码长度须为 12 到 128 个字符');
      return;
    }
    if (currentPassword === newPassword) {
      toast.error('新密码不能与当前密码相同');
      return;
    }
    if (newPassword !== newPasswordConfirmation) {
      toast.error('两次输入的新密码不一致');
      return;
    }
    mutation.mutate();
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="rounded-lg max-w-md" showCloseButton={!reloginPending}>
        <DialogHeader>
          <DialogTitle>修改密码</DialogTitle>
          <DialogDescription>修改成功后需要退出当前会话并使用新密码重新登录</DialogDescription>
        </DialogHeader>
        <form onSubmit={handleSubmit} className="space-y-3">
          <div className="space-y-1.5">
            <Label htmlFor="current-password" className="text-xs">当前密码 *</Label>
            <Input
              id="current-password"
              type="password"
              value={currentPassword}
              onChange={(event) => setCurrentPassword(event.target.value)}
              autoComplete="current-password"
              disabled={reloginPending}
              required
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="new-password" className="text-xs">新密码 *</Label>
            <Input
              id="new-password"
              type="password"
              value={newPassword}
              onChange={(event) => setNewPassword(event.target.value)}
              autoComplete="new-password"
              minLength={12}
              maxLength={128}
              disabled={reloginPending}
              required
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="new-password-confirmation" className="text-xs">确认新密码 *</Label>
            <Input
              id="new-password-confirmation"
              type="password"
              value={newPasswordConfirmation}
              onChange={(event) => setNewPasswordConfirmation(event.target.value)}
              autoComplete="new-password"
              minLength={12}
              maxLength={128}
              disabled={reloginPending}
              required
            />
          </div>
          <p className="text-xs text-muted-foreground">新密码长度须为 12 到 128 个字符，且不能与当前密码相同</p>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => handleOpenChange(false)}
              disabled={reloginPending}
            >
              取消
            </Button>
            <Button type="submit" disabled={mutation.isPending || reloginPending}>
              {reloginPending ? '正在返回登录页...' : mutation.isPending ? '修改中...' : '确认修改'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
