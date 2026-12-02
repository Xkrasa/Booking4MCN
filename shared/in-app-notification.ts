export type InAppNotificationKind =
  | 'booking_approved'
  | 'booking_rejected'
  | 'booking_replaced'
  | 'booking_cancelled';

export interface InAppNotificationItem {
  id: string;
  userId: string;
  kind: InAppNotificationKind | string;
  title: string;
  body: string;
  link: string | null;
  relatedBookingId: string | null;
  readAt: string | null;
  createdAt: string;
}

export interface InAppNotificationListResponse {
  items: InAppNotificationItem[];
  unreadCount: number;
}

/**
 * 归一化站内通知响应（兼容静态/测试兜底 `{ items: [] }`）：
 * 缺失 `unreadCount` 时按列表未读条数推导，确保前端任何场景都不抛异常。
 */
export function normalizeInAppNotificationResponse(
  raw: unknown,
): InAppNotificationListResponse {
  if (!raw || typeof raw !== 'object') {
    return { items: [], unreadCount: 0 };
  }
  const obj = raw as Record<string, unknown>;
  const rawItems = Array.isArray(obj.items) ? obj.items : [];
  const items: InAppNotificationItem[] = [];
  for (const entry of rawItems) {
    if (!entry || typeof entry !== 'object') continue;
    const row = entry as Record<string, unknown>;
    if (typeof row.id !== 'string' || typeof row.title !== 'string') continue;
    items.push({
      id: row.id,
      userId: typeof row.userId === 'string' ? row.userId : '',
      kind: typeof row.kind === 'string' ? row.kind : 'booking_approved',
      title: row.title,
      body: typeof row.body === 'string' ? row.body : '',
      link: typeof row.link === 'string' ? row.link : null,
      relatedBookingId:
        typeof row.relatedBookingId === 'string' ? row.relatedBookingId : null,
      readAt: typeof row.readAt === 'string' ? row.readAt : null,
      createdAt:
        typeof row.createdAt === 'string' ? row.createdAt : new Date(0).toISOString(),
    });
  }

  const unreadCount =
    typeof obj.unreadCount === 'number' && Number.isFinite(obj.unreadCount)
      ? Math.max(0, Math.trunc(obj.unreadCount))
      : items.filter((item) => item.readAt === null).length;

  return { items, unreadCount };
}
