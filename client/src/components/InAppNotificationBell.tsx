import { useState, type FC } from 'react';
import { useNavigate } from 'react-router-dom';
import dayjs from 'dayjs';
import { Bell, CheckCheck } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import { cn } from '@/lib/utils';
import {
  useInAppNotifications,
  useMarkAllInAppNotificationsRead,
  useMarkInAppNotificationRead,
} from '@/api/in-app-notification';
import type { InAppNotificationItem } from '@shared/in-app-notification';

function formatNotificationTime(iso: string): string {
  const parsed = dayjs(iso);
  if (!parsed.isValid()) return '';
  return parsed.format('MM-DD HH:mm');
}

export const InAppNotificationBell: FC<{ enabled?: boolean }> = ({
  enabled = true,
}) => {
  const [open, setOpen] = useState(false);
  const navigate = useNavigate();
  const query = useInAppNotifications(enabled);
  const markRead = useMarkInAppNotificationRead();
  const markAllRead = useMarkAllInAppNotificationsRead();

  const items = query.data?.items ?? [];
  const unreadCount = query.data?.unreadCount ?? 0;

  const handleItemClick = async (item: InAppNotificationItem) => {
    if (!item.readAt && !markRead.isPending) {
      try {
        await markRead.mutateAsync(item.id);
      } catch {
        // 标记已读失败不阻塞跳转
      }
    }
    if (item.link) {
      setOpen(false);
      navigate(item.link);
    }
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={
            unreadCount > 0 ? `站内通知（${unreadCount} 条未读）` : '站内通知'
          }
          className="relative flex size-8 items-center justify-center rounded-md border border-border bg-card text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
        >
          <Bell className="size-4" />
          {unreadCount > 0 && (
            <span
              data-testid="notification-unread-badge"
              className="absolute -top-1 -right-1 inline-flex min-w-4 h-4 items-center justify-center rounded border border-tone-attention-200 bg-tone-attention-100 px-1 text-xs font-bold leading-none text-tone-attention-800 tabular-nums"
            >
              {unreadCount > 99 ? '99+' : unreadCount}
            </span>
          )}
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-80 p-0 rounded-lg">
        <div className="flex items-center justify-between border-b border-border px-3 py-2.5">
          <div className="flex items-center gap-2">
            <span className="text-xs font-semibold text-foreground">站内通知</span>
            {unreadCount > 0 && (
              <span className="rounded border border-tone-attention-200 bg-tone-attention-100 px-1.5 py-0.5 text-xs font-semibold text-tone-attention-800 tabular-nums">
                {unreadCount} 未读
              </span>
            )}
          </div>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-7 px-2 text-xs text-muted-foreground"
            disabled={unreadCount === 0 || markAllRead.isPending}
            onClick={() => void markAllRead.mutateAsync()}
          >
            <CheckCheck className="size-3.5 mr-1" />
            全部已读
          </Button>
        </div>

        <div className="max-h-80 overflow-y-auto divide-y divide-border/70">
          {items.length === 0 ? (
            <div className="px-3 py-6 text-center text-xs text-muted-foreground">
              暂无站内通知
            </div>
          ) : (
            items.map((item) => {
              const unread = item.readAt === null;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => void handleItemClick(item)}
                  className={cn(
                    'w-full px-3 py-2.5 text-left transition-colors hover:bg-muted/40 focus-visible:outline-none focus-visible:bg-muted/50',
                    unread ? 'bg-tone-confirmed-50/40' : 'bg-card',
                  )}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-1.5 min-w-0">
                      {unread && (
                        <span
                          aria-label="未读"
                          className="size-2 shrink-0 rounded-full bg-tone-confirmed-600"
                        />
                      )}
                      <span
                        className={cn(
                          'truncate text-xs text-foreground',
                          unread ? 'font-semibold' : 'font-medium',
                        )}
                      >
                        {item.title}
                      </span>
                    </div>
                    <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                      {formatNotificationTime(item.createdAt)}
                    </span>
                  </div>
                  {item.body && (
                    <p className="mt-1 text-xs leading-relaxed text-muted-foreground line-clamp-2">
                      {item.body}
                    </p>
                  )}
                </button>
              );
            })
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
};
