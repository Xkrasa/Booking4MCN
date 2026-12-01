import { useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { apiClient } from '@/lib/api-client';
import { authSessionKeys } from '@/hooks/use-auth-session';
import { useSystemSettings } from '@/hooks/use-system-settings';
import { userProfileKeys } from '@/hooks/user-profile-core';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

export default function LoginPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { settings } = useSystemSettings();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState('');

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!username.trim() || !password) {
      setErrorMessage('请输入账号和密码');
      return;
    }
    setSubmitting(true);
    setErrorMessage('');
    try {
      const res = await apiClient.post('/api/auth/login', {
        username: username.trim(),
        password,
      });
      queryClient.setQueryData(authSessionKeys.me, {
        authenticated: true,
        user: res.data?.user ?? null,
      });
      await queryClient.invalidateQueries({ queryKey: userProfileKeys.all });
      navigate('/', { replace: true });
    } catch (err: unknown) {
      const msg =
        (err as { response?: { data?: { message?: string } }; message?: string })
          ?.response?.data?.message ||
        (err as Error)?.message ||
        '登录失败，请检查账号或密码';
      setErrorMessage(msg);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen min-h-dvh bg-background flex items-center justify-center p-4">
      <div className="w-full max-w-sm rounded-lg border border-border bg-card p-6 space-y-6">
        <div className="space-y-1.5">
          <div className="flex items-center gap-2">
            <span
              aria-hidden="true"
              className="flex size-6 items-center justify-center rounded-md bg-primary text-primary-foreground text-xs font-bold"
            >
              M
            </span>
            <span className="text-xs font-medium text-muted-foreground">
              {settings.organizationName}
            </span>
          </div>
          <h1 className="text-lg sm:text-xl font-bold tracking-tight text-foreground">
            登录预约工作台
          </h1>
          <p className="text-xs text-muted-foreground">
            使用团队分配的本地账号或邮箱登录系统
          </p>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          {errorMessage && (
            <div
              role="alert"
              className="rounded-md border border-tone-danger-200 bg-tone-danger-50 px-3 py-2 text-xs text-tone-danger-800"
            >
              {errorMessage}
            </div>
          )}

          <div className="space-y-1.5">
            <Label htmlFor="login-username" className="text-xs font-medium">
              账号 / 邮箱
            </Label>
            <Input
              id="login-username"
              type="text"
              autoComplete="username"
              placeholder="例如 admin"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              className="rounded-md"
              disabled={submitting}
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="login-password" className="text-xs font-medium">
              密码
            </Label>
            <Input
              id="login-password"
              type="password"
              autoComplete="current-password"
              placeholder="请输入密码"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="rounded-md"
              disabled={submitting}
            />
          </div>

          <Button
            type="submit"
            className="w-full rounded-md"
            disabled={submitting}
          >
            {submitting ? '登录中...' : '登录'}
          </Button>
        </form>
      </div>
    </div>
  );
}
