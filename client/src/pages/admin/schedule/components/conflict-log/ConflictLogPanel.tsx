import React, { useState } from 'react';
import dayjs from 'dayjs';
import { Trophy, ChevronLeft, ChevronRight, ChevronDown, ChevronUp, ShieldAlert } from 'lucide-react';
import { Card, CardHeader, CardTitle, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { AsyncPanelShell } from '@/components/states';
import type { ConflictLog } from '@shared/api.interface';
import { useConflictLogs } from '@/api/admin-panel-queries';

const PAGE_SIZE = 10;

/**
 * 冲突置换日志（只读，分页）。
 *
 * 页码是 queryKey 的一部分，所以「快速翻页时只保留最新页码的响应」由 react-query
 * 自行保证——迁移前这里为此手写了一个 `fetchIdRef` 竞态守卫，现已删除。
 */
const ConflictLogPanel: React.FC = () => {
  const [page, setPage] = useState(1);
  // 折叠收纳状态（默认收起或由用户按需展开）
  const [isExpanded, setIsExpanded] = useState(false);

  const { data, isLoading, isError, refetch } = useConflictLogs(page, PAGE_SIZE);

  const totalPages = data?.total ? Math.max(1, Math.ceil(data.total / PAGE_SIZE)) : 1;

  const scoreDiff = (a: number | null, b: number | null): number | null => {
    if (a === null || b === null) return null;
    return Math.round(Math.abs(a - b) * 10) / 10;
  };

  return (
    <Card className="rounded-lg">
      <CardHeader
        className="px-4 py-3 flex flex-row items-center justify-between cursor-pointer select-none hover:bg-muted/20 transition-colors"
        onClick={() => setIsExpanded((prev) => !prev)}
      >
        <div className="flex items-center gap-2">
          <ShieldAlert className="size-4 text-muted-foreground" />
          <CardTitle className="text-sm font-bold">冲突置换日志</CardTitle>
          {typeof data?.total === 'number' && (
            <Badge variant="secondary" className="text-xs font-sans tabular-nums px-2 py-0.5">
              共 {data.total} 条记录
            </Badge>
          )}
        </div>
        <Button
          variant="ghost"
          size="sm"
          className="h-7 px-2 text-xs text-muted-foreground hover:text-foreground"
          onClick={(e) => {
            e.stopPropagation();
            setIsExpanded((prev) => !prev);
          }}
        >
          {isExpanded ? (
            <span className="flex items-center gap-1">
              收起日志
              <ChevronUp className="size-3.5" />
            </span>
          ) : (
            <span className="flex items-center gap-1">
              展开查看
              <ChevronDown className="size-3.5" />
            </span>
          )}
        </Button>
      </CardHeader>

      <div
        className={`grid transition-[grid-template-rows,opacity] duration-150 ease-out ${
          isExpanded ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0'
        }`}
        aria-hidden={!isExpanded}
      >
        <div className="overflow-hidden">
          {isExpanded && (
            <CardContent className="p-4 pt-3 border-t border-border/40">
              <AsyncPanelShell
                isLoading={isLoading}
                isError={isError}
                onRetry={() => refetch()}
                isEmpty={!data || !Array.isArray(data.items) || data.items.length === 0}
                loadingVariant="list"
                loadingRows={4}
                emptyTitle="暂无冲突日志"
                emptyDescription="系统排班运行平稳"
              >
                <div className="space-y-2.5 max-h-[480px] overflow-y-auto">
                  {data?.items.map((item: ConflictLog) => {
                    const diff = scoreDiff(item.partyAScore, item.partyBScore);
                    return (
                      <div
                        key={item.id}
                        className="p-3 rounded-md bg-muted/30 border border-border/60 hover:bg-muted/50 transition-colors"
                      >
                        {/* 头部信息 */}
                        <div className="flex items-center gap-2 mb-2 flex-wrap">
                          <Badge
                            variant="outline"
                            className="rounded-md text-xs font-semibold px-2 py-0.5 border-border bg-muted/60 text-foreground"
                          >
                            {item.conflictType === 'streamer' ? '直播' : '化妆'}
                          </Badge>
                          <span className="text-sm font-semibold text-foreground">
                            {item.roomName}
                          </span>
                          <span className="text-xs tabular-nums text-muted-foreground">
                            {item.bookingDate}
                          </span>
                          <span className="text-xs tabular-nums font-medium text-muted-foreground">
                            {item.timeSlot}
                          </span>
                        </div>

                        {/* 冲突双方 */}
                        <div className="flex items-center gap-3 flex-wrap mb-2">
                          <div className="flex items-center gap-1.5">
                            <span className="text-sm font-semibold text-foreground">
                              {item.partyAName}
                            </span>
                            {item.partyAScore !== null && (
                              <span className="text-xs font-semibold tabular-nums text-foreground bg-muted/80 px-1.5 py-0.5 rounded">
                                {item.partyAScore}<span className="font-normal text-muted-foreground ml-0.5">分</span>
                              </span>
                            )}
                    </div>
                    <span className="text-muted-foreground text-xs font-medium">vs</span>
                    <div className="flex items-center gap-1.5">
                      <span className="text-sm font-semibold text-foreground">
                        {item.partyBName}
                      </span>
                      {item.partyBScore !== null && (
                        <span className="text-xs font-semibold tabular-nums text-foreground bg-muted/80 px-1.5 py-0.5 rounded">
                          {item.partyBScore}<span className="font-normal text-muted-foreground ml-0.5">分</span>
                        </span>
                      )}
                    </div>
                    {diff !== null && (
                      <span className="font-semibold text-xs text-tone-attention-800 bg-tone-attention-100/90 border border-tone-attention-200/80 px-2 py-0.5 rounded tabular-nums">
                        差值 {diff}
                      </span>
                    )}
                  </div>

                  {/* 保留/替换 */}
                  <div className="flex items-center gap-4 text-xs mt-1">
                    <span className="flex items-center gap-1">
                      <Trophy className="w-3.5 h-3.5 text-foreground" />
                      <span className="text-muted-foreground">保留:</span>
                      <span className="font-bold text-foreground">{item.winnerName}</span>
                    </span>
                    <span className="flex items-center gap-1">
                      <span className="text-muted-foreground">替换:</span>
                      <span className="font-medium text-muted-foreground line-through">{item.loserName}</span>
                    </span>
                  </div>

                  {/* 妆造师关联主播 */}
                  {item.conflictType === 'makeup' &&
                    (item.relatedStreamerA || item.relatedStreamerB) && (
                      <div className="mt-1 text-xs text-muted-foreground">
                        关联主播: {item.relatedStreamerA ?? '-'} / {item.relatedStreamerB ?? '-'}
                      </div>
                    )}

                  {/* 处理时间 */}
                  <p className="text-xs text-muted-foreground mt-2">
                    {dayjs(item.createdAt).format('YYYY-MM-DD HH:mm')}
                  </p>
                </div>
              );
            })}

            {/* 分页 */}
            <div className="flex items-center justify-center gap-2 pt-2">
              <Button
                variant="outline"
                size="sm"
                disabled={isLoading || page <= 1}
                onClick={() => setPage(page - 1)}
              >
                <ChevronLeft className="w-4 h-4" />
                上一页
              </Button>
              <span className="text-sm text-muted-foreground">
                第 {page}/{totalPages} 页
              </span>
              <Button
                variant="outline"
                size="sm"
                disabled={isLoading || page >= totalPages}
                onClick={() => setPage(page + 1)}
              >
                下一页
                <ChevronRight className="w-4 h-4" />
              </Button>
            </div>
          </div>
        </AsyncPanelShell>
            </CardContent>
          )}
        </div>
      </div>
    </Card>
  );
};

export default ConflictLogPanel;
