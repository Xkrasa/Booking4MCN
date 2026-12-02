import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import dayjs from 'dayjs';
import { toast } from 'sonner';
import { CalendarPlus, Loader2, X } from 'lucide-react';
import { buildBookingIcs } from '@shared/export-utils';
import { downloadIcs } from '@/lib/export-download';
import { Textarea } from '@/components/ui/textarea';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { StatusDot } from '@/components/status-dot';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { BookingFilterBar, type BookingFilterOption } from '@/components/booking-filter-bar';
import { extractApiErrorMessage } from '@/lib/api-error';
import { notifyActionSuccess } from '@/lib/toast-feedback';
import { LoadingState, EmptyState, ErrorState } from '@/components/states';
import {
  useCancelLiveBooking,
  useMyLiveBookings,
} from '@/api/booking-queries';
import { isLiveBookingEnded, type MyLiveBookingItem } from '@shared/live-booking';
import { normalizeCancelReason } from '@shared/cancel-reason-labels';
import type { BookingType } from '@shared/api.interface';

type FilterKey = 'all' | 'confirmed' | 'cancelled' | 'replaced' | 'pending_approval';

const FILTERS: readonly BookingFilterOption<FilterKey>[] = [
  { value: 'all', label: '全部' },
  { value: 'confirmed', label: '已确认' },
  { value: 'cancelled', label: '已取消' },
  { value: 'replaced', label: '被替换' },
  { value: 'pending_approval', label: '待审批' },
];

const BOOKING_TYPE_LABELS: Record<BookingType, string> = {
  streamer: '主播直播',
  trial: '新人试播',
  debug: '灯光调试彩排',
};

const MyBookingsTab = () => {
  const navigate = useNavigate();
  const [filter, setFilter] = useState<FilterKey>('all');
  const [cancelTarget, setCancelTarget] = useState<MyLiveBookingItem | null>(null);
  const [cancelReason, setCancelReason] = useState('');
  const {
    data: bookings = [],
    isLoading: loading,
    isError,
    refetch,
  } = useMyLiveBookings(filter);
  const cancelMutation = useCancelLiveBooking();
  const cancelling = cancelMutation.isPending;

  const handleCancel = async () => {
    if (!cancelTarget) return;
    if (!cancelReason.trim()) {
      toast.error('请填写取消原因');
      return;
    }
    cancelMutation.mutate(
      { id: cancelTarget.id, reason: cancelReason.trim() },
      {
        onSuccess: (res) => {
          notifyActionSuccess(res.message, '预约已取消', {
            id: `live-cancel-${cancelTarget.id}`,
          });
          setCancelTarget(null);
          setCancelReason('');
        },
        onError: (err: unknown) => {
          toast.error(extractApiErrorMessage(err, '取消失败'));
        },
      },
    );
  };

  return (
    <div className="space-y-4">
      <BookingFilterBar<FilterKey> options={FILTERS} value={filter} onChange={setFilter} />

      {loading ? (
        <LoadingState variant="list" rows={4} />
      ) : isError ? (
        <ErrorState
          onRetry={() => {
            void refetch();
          }}
        />
      ) : bookings.length === 0 ? (
        <EmptyState title="暂无预约记录" />
      ) : (
        <div className="divide-y divide-border">
          {bookings.map((b) => (
              <div key={b.id} className="py-3.5">
                <div className="flex items-start justify-between gap-4">
                    <div className="space-y-1 min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="font-semibold text-sm text-foreground truncate">
                          {b.roomName}
                        </span>
                        {b.bookingType === 'debug' && (
                          <Badge variant="outline" className="rounded px-1.5 py-0.5 text-xs font-semibold">
                            {BOOKING_TYPE_LABELS[b.bookingType]}
                          </Badge>
                        )}
                        <StatusDot status={b.status} />
                      </div>
                      <div className="text-xs tabular-nums text-muted-foreground">
                        {dayjs(b.bookingDate).format('YYYY-MM-DD')} ·{' '}
                        {String(b.startHour).padStart(2, '0')}:00–
                        {String(b.endHour).padStart(2, '0')}:00{b.endHour <= b.startHour ? ' 次日' : ''}
                      </div>
                      <div className="text-xs text-muted-foreground">
                        主播：{b.streamerNickname}
                        {b.operatorName ? ` · 运营：${b.operatorName}` : ''}
                      </div>
                      {b.status === 'cancelled' && b.cancelReason && (
                        <div className="text-xs text-muted-foreground">
                          取消原因：{normalizeCancelReason(b.cancelReason)}
                        </div>
                      )}
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      {b.status === 'confirmed' && (
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          className="rounded-md h-8 text-xs font-medium"
                          onClick={() => {
                            const dateStr = dayjs(b.bookingDate).format('YYYY-MM-DD');
                            const ics = buildBookingIcs({
                              uid: `${b.id}@booking4mcn`,
                              title: `${b.roomName} · ${b.streamerNickname}`,
                              date: dateStr,
                              startHour: b.startHour,
                              endHour: b.endHour,
                              location: b.roomName,
                              description: b.operatorName
                                ? `主播：${b.streamerNickname}\n运营：${b.operatorName}`
                                : `主播：${b.streamerNickname}`,
                            });
                            downloadIcs(`booking-${dateStr}-${b.roomName}.ics`, ics);
                          }}
                        >
                          <CalendarPlus className="size-3.5 mr-1" />
                          导出日历
                        </Button>
                      )}
                      {b.status === 'confirmed' && !isLiveBookingEnded(b.bookingDate, b.startHour, b.endHour) && (
                        <Button
                          variant="outline"
                          size="sm"
                          className="rounded-md h-8 text-xs font-medium"
                          onClick={() => setCancelTarget(b)}
                        >
                          <X className="size-3.5 mr-1" />
                          取消
                        </Button>
                      )}
                    </div>
                  </div>
                  {b.status === 'replaced' && (
                    <div className="mt-3 space-y-2 bg-tone-attention-50/60 p-3 rounded-md border border-tone-attention-200/70">
                      {b.winnerNickname ? (
                        <>
                          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                            <div>
                              <span className="text-muted-foreground">保留方主播：</span>
                              <span className="font-bold text-foreground">
                                {b.winnerNickname}
                              </span>
                              {b.winnerScore !== undefined && (
                                <span className="ml-2 font-sans tabular-nums font-bold text-xs text-foreground bg-muted/80 px-1.5 py-0.5 rounded">
                                  评分 {b.winnerScore}
                                </span>
                              )}
                            </div>
                            <Button
                              size="sm"
                              variant="outline"
                              className="h-7 text-xs font-semibold rounded-md border-tone-attention-300 bg-card hover:bg-tone-attention-100/60 text-tone-attention-950"
                              onClick={() => {
                                // 切换回主播预约 Tab 并传参
                                navigate('/streamer-booking', {
                                  state: {
                                    presetDate: b.bookingDate,
                                    presetNickname: b.streamerNickname,
                                  },
                                });
                              }}
                            >
                              寻找该日期其他空闲房间
                            </Button>
                          </div>
                          <div className="text-xs text-muted-foreground">
                            该预约（{b.streamerNickname}）已在周五让步窗口内被更高评分主播替换。
                          </div>
                        </>
                      ) : (
                        <div className="text-xs text-muted-foreground">
                          替换详情暂不可用
                        </div>
                      )}
                    </div>
                  )}
              </div>
          ))}
        </div>
      )}

      <Dialog
        open={!!cancelTarget}
        onOpenChange={(open: boolean) => {
          if (!open) {
            setCancelTarget(null);
            setCancelReason('');
          }
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>确认取消该预约？</DialogTitle>
            <DialogDescription>
              取消后该时段将释放，其他主播可重新预约。此操作不可撤销。
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            <label className="text-xs font-medium text-muted-foreground">
              取消原因 <span className="text-destructive">*</span>
            </label>
            <Textarea
              value={cancelReason}
              onChange={(e) => setCancelReason(e.target.value)}
              placeholder="请填写取消原因（必填）"
              rows={3}
            />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setCancelTarget(null)}>
              再想想
            </Button>
            <Button
              variant="destructive"
              onClick={handleCancel}
              disabled={cancelling || !cancelReason.trim()}
            >
              {cancelling ? <Loader2 className="size-4 animate-spin" /> : null}
              确认取消
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
};

export default MyBookingsTab;
