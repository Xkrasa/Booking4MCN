import { useState, type FC } from 'react';
import { Badge } from '@client/src/components/ui/badge';
import { Button } from '@client/src/components/ui/button';
import { FieldChip } from '@/components/business-ui/field-chip';
import { HintTooltip } from '@/components/hint-tooltip';
import { Image } from '@client/src/components/ui/image';
import { useMyDebugBookings } from '@/api/booking-queries';
import {
  LoadingState,
  EmptyState,
  ErrorState,
} from '@/components/states';
import {
  DEBUG_ATTRIBUTION_LABELS,
  DEBUG_VERDICT_LABELS,
  isDebugSlotStarted,
  isDebugged,
  type DebugConfirmationResponse,
  type MyDebugBookingItem,
} from '@shared/debug-booking';
import DebugConfirmDialog from './DebugConfirmDialog';

/**
 * 我的调试任务（调试师确认台）。
 *
 * 取数走 `/mine`——服务端会按角色把归属口径切成「分派给本人的任务」。
 * **档期开始即可确认**（不必等结束），与服务端的时机守卫一致——
 * 未开始的档期按钮不可用，并给出「档期尚未开始」的说明。
 * 调试师在这里**不做**取消／变更：需要变更由运营取消后重新预约。
 */
const MyDebugTasksTab: FC = () => {
  const tasks = useMyDebugBookings('all');
  const [target, setTarget] = useState<MyDebugBookingItem | null>(null);
  const [lastResult, setLastResult] = useState<{
    label: string;
    message: string;
    counted: boolean;
  } | null>(null);

  const handleConfirmed = (
    res: DebugConfirmationResponse,
    item: MyDebugBookingItem,
  ) => {
    const noShow = res.attribution === 'streamer_absent';
    setLastResult({
      label: `${item.bookingDate} ${item.slotName} · ${item.streamerNickname}`,
      message: res.message,
      counted: noShow,
    });
  };

  return (
    <div className="space-y-4">
      {/* 确认后立即展示这一场的结果归属（计爽约 / 不计责转待补约） */}
      {lastResult && (
        <div
          className={
            lastResult.counted
              ? 'rounded-lg border border-tone-attention-200/80 bg-tone-attention-50/85 px-4 py-3 text-[13px] text-tone-attention-900'
              : 'rounded-lg border border-border bg-card px-4 py-3 text-[13px]'
          }
        >
          <p className="font-bold">{lastResult.label}</p>
          <p className="mt-0.5">{lastResult.message}</p>
          <button
            type="button"
            className="mt-1 text-xs text-muted-foreground underline"
            onClick={() => setLastResult(null)}
          >
            知道了
          </button>
        </div>
      )}

      {tasks.isLoading && <LoadingState variant="list" rows={3} />}
      {tasks.isError && (
        <ErrorState
          onRetry={() => {
            void tasks.refetch();
          }}
        />
      )}
      {!tasks.isLoading &&
        !tasks.isError &&
        (tasks.data?.length ?? 0) === 0 && (
          <EmptyState title="暂无调试任务" />
        )}

      <div className="space-y-2">
        {(tasks.data ?? []).map((item) => {
          const cancelled = item.status !== 'confirmed';
          const started = isDebugSlotStarted(item.bookingDate, item.slotIndex);
          const confirmed = Boolean(item.verdict);
          // 徽标只读时机（已确认的档期不再需要催办）
          const phaseLabel = cancelled
            ? '已取消'
            : confirmed
              ? '已结束'
              : started
                ? '待确认'
                : '未开始';
          return (
            <div
              key={item.id}
              className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-card px-4 py-3"
            >
              <div className="min-w-0 space-y-1">
                <div className="flex items-center gap-2">
                  <span className="font-sans text-xs font-bold tabular-nums">
                    {item.bookingDate} {item.slotName}
                  </span>
                  <Badge variant={cancelled ? 'outline' : 'secondary'} className="rounded">
                    {phaseLabel}
                  </Badge>
                </div>
                <p className="text-[13px] font-bold leading-tight">
                  {item.streamerNickname}
                  <span className="ml-2 font-normal text-muted-foreground">
                    运营 {item.operatorName}
                  </span>
                </p>
                {/* 线上主播：调试师据此知道这场不用去直播间（ADR-0022） */}
                {item.isOnlineStreamer === true && (
                  <FieldChip family="type-online">线上主播</FieldChip>
                )}
                {/* 调试师到场前就要知道去哪个房间；房间失效或没有直播时明确说清楚，
                    不用「什么都没有」让人猜（ADR-0022 决策 5） */}
                {item.liveRoomName ? (
                  <p className="text-xs text-muted-foreground">
                    直播间：{item.liveRoomName}
                  </p>
                ) : (
                  <p className="text-xs text-muted-foreground">
                    {item.isOnlineStreamer === true ? '线上调试' : '房间待定'}
                  </p>
                )}
                {/* 调试前照片：唯一能在档期开始**之前**被调试师看到的落点
                    （「确认结果」按钮要等档期开始才可用），对照价值就在这里 */}
                {item.beforeImage && (
                  <Image
                    src={item.beforeImage}
                    alt="调试前照片"
                    className="mt-1 max-h-24 rounded-md border border-border object-contain"
                  />
                )}
              </div>

              <div className="flex shrink-0 items-center gap-2">
                {confirmed ? (
                  <>
                    <Badge
                      variant={isDebugged(item.verdict) ? 'secondary' : 'destructive'}
                      className="rounded"
                    >
                      {DEBUG_VERDICT_LABELS[item.verdict ?? 'undebugged']}
                      {item.attribution
                        ? `·${DEBUG_ATTRIBUTION_LABELS[item.attribution]}`
                        : ''}
                      {item.verdict === 'late' && item.lateMinutes !== null
                        ? ` ${item.lateMinutes} 分钟`
                        : ''}
                    </Badge>
                    <span className="text-xs text-muted-foreground">已确认</span>
                  </>
                ) : (
                  <HintTooltip
                    content={!started ? '档期尚未开始，暂不能确认' : undefined}
                    wrapDisabled={cancelled || !started}
                  >
                    <Button
                      type="button"
                      size="sm"
                      disabled={cancelled || !started}
                      onClick={() => setTarget(item)}
                    >
                      确认结果
                    </Button>
                  </HintTooltip>
                )}
              </div>
            </div>
          );
        })}
      </div>

      <DebugConfirmDialog
        target={target}
        onClose={() => setTarget(null)}
        onConfirmed={handleConfirmed}
      />
    </div>
  );
};

export default MyDebugTasksTab;
