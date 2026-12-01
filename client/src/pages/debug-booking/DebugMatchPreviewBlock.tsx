import type { FC } from 'react';
import type { UseQueryResult } from '@tanstack/react-query';
import type { DebugMatchPreviewResponse } from '@shared/debug-booking';
import { FieldChip } from '@client/src/components/business-ui/field-chip';
import { cn } from '@client/src/lib/utils';
import { extractApiErrorMessage } from '@/lib/api-error';

interface DebugMatchPreviewBlockProps {
  preview: UseQueryResult<DebugMatchPreviewResponse>;
  /** 输入仍在防抖等待中，避免显示上一昵称的陈旧预览 */
  pending?: boolean;
}

export const DebugMatchPreviewBlock: FC<DebugMatchPreviewBlockProps> = ({
  preview,
  pending = false,
}) => {
  const data = preview.data;
  const onlineStreamer = data?.onlineStreamer ?? true;
  const candidateCount = data?.candidates?.length ?? 0;
  const distanceMinutes = data?.distanceMinutes ?? null;
  const occupancy = data?.occupancy ?? null;

  return (
    <div className="space-y-2 border-t border-border pt-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs font-bold text-foreground">档期匹配预览</p>
        <div className="flex flex-wrap items-center gap-1.5">
          <FieldChip
            family={onlineStreamer ? 'type-online' : 'neutral'}
            className="text-xs"
          >
            {onlineStreamer ? '线上主播' : '线下主播'}
          </FieldChip>
          <FieldChip
            family={candidateCount > 0 ? 'confirmed' : 'neutral'}
            className="text-xs"
          >
            {candidateCount > 0 ? '已匹配直播间' : '无直播间'}
          </FieldChip>
        </div>
      </div>

      {preview.isError ? (
        <p className="text-xs text-tone-breach-700">
          预览加载失败：
          {extractApiErrorMessage(preview.error, '请稍后重试')}（不影响提交）
        </p>
      ) : pending || !data ? (
        <p className="text-xs text-muted-foreground">匹配预览加载中…</p>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-6 text-xs">
            <div className="flex items-baseline gap-1.5">
              <span className="text-muted-foreground">同时段直播间</span>
              <span className="font-semibold tabular-nums text-foreground">
                {candidateCount > 0 ? `${candidateCount} 条` : '无'}
              </span>
            </div>
            <div className="flex items-baseline gap-1.5">
              <span className="text-muted-foreground">距最近直播</span>
              <span className="font-semibold tabular-nums text-foreground">
                {distanceMinutes === null ? '当天无' : `${distanceMinutes} 分钟`}
              </span>
            </div>
          </div>

          {occupancy ? (
            <div className="space-y-1 rounded-md border border-border bg-muted/20 px-2.5 py-2">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-xs font-medium text-muted-foreground">
                  撞档裁决
                </span>
                <FieldChip
                  family={occupancy.decision === 'bump' ? 'ok' : 'attention'}
                  className="text-xs"
                >
                  {occupancy.decision === 'bump' ? '可挤占' : '不可挤占'}
                </FieldChip>
                <span className="text-xs text-foreground">
                  {occupancy.streamerNickname} · 运营 {occupancy.operatorName}
                </span>
              </div>
              <p
                className={cn(
                  'text-xs',
                  occupancy.decision === 'bump'
                    ? 'text-tone-ok-700'
                    : 'text-tone-attention-800',
                )}
              >
                {occupancy.message}
              </p>
            </div>
          ) : (
            <p className="text-xs text-muted-foreground">
              档期空闲，提交后即占用
            </p>
          )}
        </>
      )}
    </div>
  );
};
