import dayjs from 'dayjs';
import { ChevronLeft, Eye, Loader2, Send } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { HintTooltip } from '@/components/hint-tooltip';
import { getMakeupSlotName } from '@shared/makeup-booking';
import type { BookingType } from '@shared/api.interface';

const BOOKING_TYPE_LABELS: Record<BookingType, string> = {
  streamer: '主播直播',
  trial: '新人试播',
  debug: '灯光调试彩排',
};

interface BookingCardProps {
  roomName: string;
  dates: Date[];
  intervals: { startHour: number; endHour: number }[];
  bookingType: BookingType;
  nickname: string;
  operator: string;
  currentUserName: string;
  useCombinedSubmit: boolean;
  makeupRoomName: string;
  pairDate: string;
  makeupSlotIndex: number;
  artistName: string;
  canPairMakeup: boolean;
  pairEligibility: { ok: boolean; reason?: string };
  submitting: boolean;
  /** 「以运营身份预演」进行中（管理员专用，不落库） */
  previewing: boolean;
  /** 预演入口是否可见：仅真实管理员、且未处于角色模拟态 */
  canPreview: boolean;
  canSubmit: boolean;
  totalSelectedHours: number;
  onBack: () => void;
  onSubmit: () => void;
  onPreview: () => void;
}

/** Step 3 核对提交：直播预约卡 + 妆造联动卡 + 提交按钮 */
export function BookingCard({
  roomName,
  dates,
  intervals,
  bookingType,
  nickname,
  operator,
  currentUserName,
  useCombinedSubmit,
  makeupRoomName,
  pairDate,
  makeupSlotIndex,
  artistName,
  canPairMakeup,
  pairEligibility,
  submitting,
  previewing,
  canPreview,
  canSubmit,
  totalSelectedHours,
  onBack,
  onSubmit,
  onPreview,
}: BookingCardProps) {
  const liveCard = (
    <div className="rounded-lg border border-border bg-card p-4 space-y-3">
      <p className="text-sm font-semibold text-foreground">
        直播间预约
      </p>
      <div className="space-y-1.5 text-sm">
        <div className="flex justify-between gap-4">
          <span className="text-muted-foreground">直播间</span>
          <span className="font-bold">{roomName || '未选择'}</span>
        </div>
        <div className="flex justify-between gap-4">
          <span className="text-muted-foreground">日期</span>
          <span className="tabular-nums">
            {dates.length === 1
              ? dayjs(dates[0]).format('YYYY-MM-DD')
              : `${dates.length} 天（批量）`}
          </span>
        </div>
        <div className="flex justify-between gap-4">
          <span className="text-muted-foreground">时段</span>
          <span className="tabular-nums">
            {intervals
              .map(
                (iv) =>
                  `${String(iv.startHour).padStart(2, '0')}:00-${String(iv.endHour).padStart(2, '0')}:00`,
              )
              .join('、')}
          </span>
        </div>
        <div className="flex justify-between gap-4">
          <span className="text-muted-foreground">类型</span>
          <span>{BOOKING_TYPE_LABELS[bookingType]}</span>
        </div>
        <div className="flex justify-between gap-4">
          <span className="text-muted-foreground">主播</span>
          <span className="font-bold truncate max-w-[200px]">{nickname.trim()}</span>
        </div>
        <div className="flex justify-between gap-4">
          <span className="text-muted-foreground">运营</span>
          <span>{operator || currentUserName}</span>
        </div>
      </div>
    </div>
  );

  return (
    <div className="space-y-6">
      {useCombinedSubmit ? (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {liveCard}
          {/* 妆造联动核对卡 */}
          <div className="rounded-lg border border-border bg-card p-4 space-y-3">
            <p className="text-sm font-semibold text-foreground">
              妆造联动
            </p>
            <div className="space-y-1.5 text-sm">
              <div className="flex justify-between gap-4">
                <span className="text-muted-foreground">化妆间</span>
                <span className="font-bold">{makeupRoomName || '未选择'}</span>
              </div>
              <div className="flex justify-between gap-4">
                <span className="text-muted-foreground">日期</span>
                <span className="tabular-nums">{pairDate}</span>
              </div>
              <div className="flex justify-between gap-4">
                <span className="text-muted-foreground">档位</span>
                <span className="tabular-nums">{getMakeupSlotName(makeupSlotIndex)}</span>
              </div>
              <div className="flex justify-between gap-4">
                <span className="text-muted-foreground">妆造师</span>
                <span>{artistName}</span>
              </div>
              <p className="text-xs text-muted-foreground pt-1.5 border-t border-border">
                直播与妆造将一起提交，任一失败自动取消。
              </p>
            </div>
          </div>
        </div>
      ) : (
        <div className="max-w-2xl space-y-3">
          {liveCard}
          <div className="rounded-md border border-border/70 bg-muted/20 px-3.5 py-2.5 text-xs text-muted-foreground">
            妆造联动：
            {canPairMakeup
              ? '本次不联动妆造，提交后可到「妆造师预约」页单独预约。'
              : (pairEligibility.reason ?? '本次预约不适用妆造联动。')}
          </div>
        </div>
      )}

      <div className="flex items-center justify-between pt-2 border-t border-border">
        <Button variant="outline" onClick={onBack}>
          <ChevronLeft className="size-4" /> 上一步
        </Button>
        <div className="flex items-center gap-2">
          {canPreview && (
            <HintTooltip
              content="按首个日期与时段，以普通运营身份模拟校验（不会真的创建预约）"
              wrapDisabled={!canSubmit || previewing || submitting}
            >
              <Button
                variant="outline"
                onClick={onPreview}
                disabled={!canSubmit || previewing || submitting}
              >
                <Eye className="size-4" />
                {previewing ? '预演中…' : '以运营身份预演'}
              </Button>
            </HintTooltip>
          )}
          <Button onClick={onSubmit} disabled={!canSubmit || submitting}>
            {submitting ? <Loader2 className="size-4 animate-spin" /> : <Send className="size-4" />}
            {useCombinedSubmit
              ? '提交直播与妆造预约'
              : `提交预约（${dates.length} 天 × ${totalSelectedHours} 小时）`}
          </Button>
        </div>
      </div>
    </div>
  );
}
