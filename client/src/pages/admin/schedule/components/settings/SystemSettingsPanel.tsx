import { useEffect, useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { fetchAdminSettings, updateAdminSettings } from '@/api/system-settings';
import { systemSettingsKeys } from '@/hooks/use-system-settings';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { extractApiErrorMessage } from '@/lib/api-error';
import {
  DEFAULT_SYSTEM_SETTINGS,
  type BookingWindowMode,
  type SystemSettings,
} from '@shared/system-settings';

export default function SystemSettingsPanel() {
  const queryClient = useQueryClient();
  const { data, isLoading, error, refetch } = useQuery({
    queryKey: systemSettingsKeys.admin(),
    queryFn: fetchAdminSettings,
  });

  const [form, setForm] = useState<SystemSettings>(DEFAULT_SYSTEM_SETTINGS);

  useEffect(() => {
    if (data) {
      setForm(data);
    }
  }, [data]);

  const mutation = useMutation({
    mutationFn: updateAdminSettings,
    onSuccess: async (saved) => {
      setForm(saved);
      queryClient.setQueryData(systemSettingsKeys.admin(), saved);
      const { enableScoreReplacement: _privateSwitch, replacementMaxDurationHours: _privateLimit, ...publicSettings } = saved;
      queryClient.setQueryData(systemSettingsKeys.public(), publicSettings);
      await queryClient.invalidateQueries({ queryKey: systemSettingsKeys.all });
      toast.success('系统设置已保存');
    },
    onError: (err) => {
      toast.error(extractApiErrorMessage(err, '保存系统设置失败'));
    },
  });

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    mutation.mutate(form);
  };

  if (isLoading) {
    return (
      <div className="rounded-lg border border-border bg-card p-6 space-y-4">
        <div className="h-5 w-40 rounded bg-muted animate-pulse" />
        <div className="h-32 w-full rounded-md bg-muted animate-pulse" />
      </div>
    );
  }

  if (error) {
    return (
      <div className="rounded-lg border border-tone-danger-200 bg-tone-danger-50 p-4 flex items-center justify-between gap-3">
        <span className="text-sm text-tone-danger-800">
          {extractApiErrorMessage(error, '加载系统设置失败')}
        </span>
        <Button variant="outline" size="sm" onClick={() => void refetch()}>
          重试
        </Button>
      </div>
    );
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-6">
      <div className="rounded-lg border border-border bg-card p-5 space-y-5">
        <div className="space-y-1">
          <h2 className="text-sm font-bold text-foreground">机构与品牌信息</h2>
          <p className="text-xs text-muted-foreground">
            展示在顶部导航栏与登录页面，用于区分不同 MCN 机构实例
          </p>
        </div>

        <div className="max-w-md space-y-1.5">
          <Label htmlFor="org-name" className="text-xs font-medium">
            机构 / 工作台名称
          </Label>
          <Input
            id="org-name"
            value={form.organizationName}
            onChange={(e) =>
              setForm((prev) => ({ ...prev, organizationName: e.target.value }))
            }
            placeholder="例如：星辰传媒预约工作台"
            maxLength={60}
            className="rounded-md"
          />
        </div>
      </div>

      <div className="rounded-lg border border-border bg-card p-5 space-y-4">
        <div className="space-y-1">
          <h2 className="text-sm font-bold text-foreground">功能模块开关</h2>
          <p className="text-xs text-muted-foreground">
            按机构实际业务流程按需开启或隐藏子模块（立即作用于导航菜单）
          </p>
        </div>

        <div className="divide-y divide-border/70">
          <div className="py-3 flex items-center justify-between gap-4">
            <div>
              <div className="text-sm font-medium text-foreground">妆造师预约模块</div>
              <div className="text-xs text-muted-foreground">
                关闭后导航隐藏「妆造师预约」入口
              </div>
            </div>
            <Switch
              checked={form.enableMakeupBooking}
              onCheckedChange={(checked) =>
                setForm((prev) => ({ ...prev, enableMakeupBooking: checked }))
              }
              aria-label="启用妆造师预约模块"
            />
          </div>

          <div className="py-3 flex items-center justify-between gap-4">
            <div>
              <div className="text-sm font-medium text-foreground">设备调试预约模块</div>
              <div className="text-xs text-muted-foreground">
                关闭后导航隐藏「调试预约」入口
              </div>
            </div>
            <Switch
              checked={form.enableDebugBooking}
              onCheckedChange={(checked) =>
                setForm((prev) => ({ ...prev, enableDebugBooking: checked }))
              }
              aria-label="启用设备调试预约模块"
            />
          </div>

          <div className="py-3 flex items-center justify-between gap-4">
            <div>
              <div className="text-sm font-medium text-foreground">直播间大屏（直播墙）</div>
              <div className="text-xs text-muted-foreground">
                关闭后导航隐藏「直播间大屏」入口
              </div>
            </div>
            <Switch
              checked={form.enableLiveWall}
              onCheckedChange={(checked) =>
                setForm((prev) => ({ ...prev, enableLiveWall: checked }))
              }
              aria-label="启用直播间大屏"
            />
          </div>

          <div className="py-3 flex items-center justify-between gap-4">
            <div>
              <div className="text-sm font-medium text-foreground">高分让步置换机制</div>
              <div className="text-xs text-muted-foreground">
                允许在让步窗口内按主播综合评分置换已占用时段；关闭则严格先到先得
              </div>
            </div>
            <Switch
              checked={form.enableScoreReplacement}
              onCheckedChange={(checked) =>
                setForm((prev) => ({ ...prev, enableScoreReplacement: checked }))
              }
              aria-label="启用高分让步置换机制"
            />
          </div>
        </div>
      </div>

      <div className="rounded-lg border border-border bg-card p-5 space-y-5">
        <div className="space-y-1">
          <h2 className="text-sm font-bold text-foreground">排班窗口与置换参数</h2>
          <p className="text-xs text-muted-foreground">
            控制运营可提前预约的日期跨度与单次高分置换的时长上限
          </p>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <div className="space-y-1.5">
            <Label className="text-xs font-medium">预约开放窗口模式</Label>
            <Select
              value={form.bookingWindowMode}
              onValueChange={(val) =>
                setForm((prev) => ({
                  ...prev,
                  bookingWindowMode: val as BookingWindowMode,
                }))
              }
            >
              <SelectTrigger className="rounded-md">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="weekly_friday_16">
                  周滚动（每周五 16:00 放开下周）
                </SelectItem>
                <SelectItem value="rolling_days">
                  固定未来 N 天滚动开放
                </SelectItem>
              </SelectContent>
            </Select>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="rolling-days" className="text-xs font-medium">
              滚动开放天数（1–90 天）
            </Label>
            <Input
              id="rolling-days"
              type="number"
              min={1}
              max={90}
              disabled={form.bookingWindowMode !== 'rolling_days'}
              value={form.rollingWindowDays}
              onChange={(e) =>
                setForm((prev) => ({
                  ...prev,
                  rollingWindowDays: Number(e.target.value) || 14,
                }))
              }
              className="rounded-md tabular-nums"
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="max-replace-hours" className="text-xs font-medium">
              置换单场最大时长（小时，1–24）
            </Label>
            <Input
              id="max-replace-hours"
              type="number"
              min={1}
              max={24}
              value={form.replacementMaxDurationHours}
              onChange={(e) =>
                setForm((prev) => ({
                  ...prev,
                  replacementMaxDurationHours: Number(e.target.value) || 6,
                }))
              }
              className="rounded-md tabular-nums"
            />
          </div>
        </div>
      </div>

      <div className="flex justify-end">
        <Button
          type="submit"
          disabled={mutation.isPending}
          className="rounded-md"
        >
          {mutation.isPending ? '保存中...' : '保存系统设置'}
        </Button>
      </div>
    </form>
  );
}
