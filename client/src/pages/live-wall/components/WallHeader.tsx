import { Link } from 'react-router-dom';
import {
  ArrowLeft,
  Grid2x2,
  LayoutGrid,
  Lock,
  Maximize2,
  Minimize2,
  MoreHorizontal,
  QrCode,
  RefreshCw,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';
import { SegmentedControl } from '@/components/segmented-control';
import type { RelayHealth, RelayProbeFailure } from '@shared/live-wall-relay';
import { RelayStatusPopover } from './RelayStatusPopover';

export type WallViewMode = 'wall' | 'rank';
export type WallStatusFilter = 'all' | 'live' | 'idle';
export type WallDensity = 'fit' | 'comfort';

interface WallHeaderProps {
  view: WallViewMode;
  onViewChange: (view: WallViewMode) => void;
  today?: string;
  currentHour?: number;
  generatedAt?: string;
  liveCount: number;
  pendingCount: number;
  totalCount: number;
  occupiedRevenue: number | null;
  floors: string[];
  floorFilter: string;
  onFloorFilterChange: (floor: string) => void;
  statusFilter: WallStatusFilter;
  onStatusFilterChange: (filter: WallStatusFilter) => void;
  density: WallDensity;
  onToggleDensity: () => void;
  isFetching: boolean;
  isFullscreen: boolean;
  locked: boolean;
  relayHealth: RelayHealth;
  relayFailures: number;
  relayFailure: RelayProbeFailure | null;
  relayNeedsLogin: boolean;
  onRefresh: () => void;
  onToggleFullscreen: () => void;
  onOpenQr: () => void;
  onOpenLock: () => void;
}

const STATUS_OPTIONS: Array<{ value: WallStatusFilter; label: string }> = [
  { value: 'all', label: '全部' },
  { value: 'live', label: '在播' },
  { value: 'idle', label: '空闲' },
];

const SegmentedPills = SegmentedControl;

export function WallHeader({
  view,
  onViewChange,
  today,
  currentHour,
  generatedAt,
  liveCount,
  pendingCount,
  totalCount,
  occupiedRevenue,
  floors,
  floorFilter,
  onFloorFilterChange,
  statusFilter,
  onStatusFilterChange,
  density,
  onToggleDensity,
  isFetching,
  isFullscreen,
  locked,
  relayHealth,
  relayFailures,
  relayFailure,
  relayNeedsLogin,
  onRefresh,
  onToggleFullscreen,
  onOpenQr,
  onOpenLock,
}: WallHeaderProps) {
  const updatedText = generatedAt
    ? new Date(generatedAt).toLocaleTimeString('zh-CN', { hour12: false })
    : '—';

  return (
    <header className="sticky top-0 z-20 border-b border-border bg-card">
      <div className="flex min-h-[54px] flex-wrap items-center gap-x-3 gap-y-2 px-4 py-2 sm:px-5">
        {/* 左侧：品牌标识 + 档期时间戳 + 全局态势 */}
        <div className="flex min-w-0 items-center gap-3">
          <div className="flex items-center gap-2">
            <span
              aria-hidden="true"
              className={cn(
                'size-2 shrink-0 rounded-full',
                liveCount > 0 ? 'bg-tone-ok-500' : 'bg-tone-neutral-400',
              )}
            />
            <h1 className="text-base font-semibold text-foreground">
              直播间大屏
            </h1>
          </div>

          <div className="flex items-center gap-0.5 rounded-md border border-border bg-muted/60 p-0.5" role="tablist" aria-label="大屏视图">
            {(
              [
                ['wall', '房间墙'],
                ['rank', '本周榜单'],
              ] as Array<[WallViewMode, string]>
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={view === key}
                onClick={() => onViewChange(key)}
                className={cn(
                  'rounded px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap',
                  view === key
                    ? 'bg-card font-semibold text-foreground shadow-2xs'
                    : 'text-muted-foreground hover:text-foreground',
                )}
              >
                {label}
              </button>
            ))}
          </div>

          <span className="hidden h-4 w-px bg-border sm:inline-block" aria-hidden="true" />

          <div className="flex flex-wrap items-center gap-2.5 text-xs">
            <span className="rounded border border-border bg-background px-2 py-0.5 text-xs font-medium tabular-nums text-foreground">
              {today !== undefined && currentHour !== undefined
                ? `${today} · ${String(currentHour).padStart(2, '0')}:00 档`
                : '加载中'}
            </span>

            <span className="inline-flex items-center gap-1.5 text-xs font-semibold tabular-nums text-foreground">
              在播 {liveCount} 间 / 共 {totalCount} 间
            </span>

            {pendingCount > 0 && (
              <span className="inline-flex items-center gap-1 rounded border border-tone-attention-200 bg-tone-attention-50 px-2 py-0.5 text-xs font-semibold tabular-nums text-tone-attention-800">
                <span className="size-1.5 rounded-full bg-tone-attention-600" aria-hidden="true" />
                待审批 {pendingCount} 间
              </span>
            )}

            {occupiedRevenue !== null && (
              <span className="hidden items-center gap-1 text-xs font-semibold tabular-nums text-tone-metric-revenue md:inline-flex">
                <span className="font-normal text-muted-foreground">在播流水</span>
                ¥{occupiedRevenue.toLocaleString()}
              </span>
            )}
          </div>
        </div>

        {/* 右侧：筛选分段器 + 画面源状态 + 主操作 + 收拢低频工具 */}
        <div className="ml-auto flex flex-wrap items-center gap-2">
          {view === 'wall' && totalCount > 0 && (
            <SegmentedPills
              ariaLabel="按状态筛选直播间"
              options={STATUS_OPTIONS}
              value={statusFilter}
              onChange={onStatusFilterChange}
            />
          )}

          {view === 'wall' && floors.length > 1 && (
            <SegmentedPills
              ariaLabel="按楼层筛选直播间"
              options={[
                { value: 'all', label: '全部楼层' },
                ...floors.map((floor) => ({ value: floor, label: floor })),
              ]}
              value={floorFilter}
              onChange={onFloorFilterChange}
              className="hidden xl:inline-flex"
            />
          )}

          {view === 'wall' && (
            <>
              <span className="hidden h-4 w-px bg-border sm:inline-block" aria-hidden="true" />

              <RelayStatusPopover
                relayHealth={relayHealth}
                relayFailures={relayFailures}
                relayFailure={relayFailure}
                relayNeedsLogin={relayNeedsLogin}
                isFetching={isFetching}
                onRefresh={onRefresh}
                onOpenQr={onOpenQr}
              />
            </>
          )}

          <div className="flex items-center gap-1">
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-8 gap-1.5 rounded-md px-2 text-xs text-muted-foreground hover:text-foreground"
                  onClick={onRefresh}
                  disabled={isFetching}
                  aria-label="刷新大屏"
                >
                  <RefreshCw className={cn('size-3.5', isFetching && 'animate-spin')} />
                  <span className="hidden text-xs tabular-nums lg:inline">
                    {updatedText}
                  </span>
                </Button>
              </TooltipTrigger>
              <TooltipContent>更新于 {updatedText}，点击立即刷新</TooltipContent>
            </Tooltip>

            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-8 rounded-md px-2 text-xs text-muted-foreground hover:text-foreground"
                  onClick={onToggleFullscreen}
                  aria-label={isFullscreen ? '退出全屏' : '全屏'}
                >
                  {isFullscreen ? (
                    <Minimize2 className="size-3.5" />
                  ) : (
                    <Maximize2 className="size-3.5" />
                  )}
                </Button>
              </TooltipTrigger>
              <TooltipContent>{isFullscreen ? '退出全屏' : '全屏投屏'}</TooltipContent>
            </Tooltip>

            {locked && (
              <Button
                type="button"
                variant="default"
                size="sm"
                className="h-8 gap-1 rounded-md px-2.5 text-xs"
                onClick={onOpenLock}
              >
                <Lock className="size-3.5" />
                <span>已锁定</span>
              </Button>
            )}

            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-8 rounded-md px-2 text-xs"
                  aria-label="更多大屏设置"
                >
                  <MoreHorizontal className="size-4" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-44">
                {view === 'wall' && (
                  <DropdownMenuItem onClick={onToggleDensity} className="text-xs">
                    {density === 'fit' ? (
                      <>
                        <Grid2x2 className="mr-2 size-3.5" />
                        切换大卡巡检视图
                      </>
                    ) : (
                      <>
                        <LayoutGrid className="mr-2 size-3.5" />
                        切换一屏全景视图
                      </>
                    )}
                  </DropdownMenuItem>
                )}
                <DropdownMenuItem onClick={onOpenQr} className="text-xs">
                  <QrCode className="mr-2 size-3.5" />
                  微信扫码续期
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem onClick={onOpenLock} className="text-xs">
                  <Lock className="mr-2 size-3.5" />
                  {locked ? '解除展示锁定' : '锁定展示模式'}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>

            {!locked && (
              <>
                <span
                  className="mx-0.5 hidden h-4 w-px bg-border sm:inline-block"
                  aria-hidden="true"
                />
                <Button
                  asChild
                  variant="ghost"
                  size="sm"
                  className="h-8 gap-1 rounded-md px-2.5 text-xs text-muted-foreground hover:text-foreground"
                >
                  <Link to="/admin/schedule">
                    <ArrowLeft className="size-3.5" />
                    <span className="hidden sm:inline">返回排班总览</span>
                  </Link>
                </Button>
              </>
            )}
          </div>
        </div>
      </div>
    </header>
  );
}
