import { useCallback, useEffect, useMemo, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { ShieldAlert, WifiOff } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { EmptyState, ErrorState, LoadingState } from '@/components/states';
import { cn } from '@/lib/utils';
import { hasPermission, useMyRoles } from '@/hooks/use-user-profile';
import { useSystemSettings } from '@/hooks/use-system-settings';
import { useLiveWall, liveWallKeys } from '@/api/live-wall';
import {
  relayCoverBucket,
  relayCoverUrl,
  resolveRelayHealth,
  resolveRelayStream,
} from '@shared/live-wall-relay';
import { RELAY_BASE } from '@/lib/live-wall-relay';
import { useLiveWallRelay } from '@/hooks/use-live-wall-relay';
import { getCurrentWeekMonday } from '@shared/booking-window';
import type { LiveWallRoom } from '@shared/live-wall';
import { sumOccupiedRevenue } from './format';
import { RoomTile } from './components/RoomTile';
import { WeeklyRankBoard } from './components/WeeklyRankBoard';
import { DetailDrawer } from './components/DetailDrawer';
import { RelayQrDialog } from './components/RelayLoginBanner';
import { WallLockDialog } from './components/WallLockControls';
import { WallHeader, type WallDensity, type WallStatusFilter, type WallViewMode } from './components/WallHeader';
import { WallStatusBars } from './components/WallStatusBars';
import { useWallLock } from './hooks/use-wall-lock';

const DENSITY_STORAGE_KEY = 'live-wall:density';

function readInitialDensity(): WallDensity {
  try {
    return window.localStorage.getItem(DENSITY_STORAGE_KEY) === 'comfort' ? 'comfort' : 'fit';
  } catch {
    return 'fit';
  }
}

/**
 * 网格列数策略：
 * - 「一屏全景 (`fit`)」：按房间数量智能选列（≤4 间 4 列、5–10 间 5 列、>10 间 2xl 6 列），
 *   配合 4:5 比例让常见 10 间房在 1080p 电视与 1440×900 桌面上真正一屏铺满、无需滚屏；
 * - 「大卡巡检 (`comfort`)」：3–4 列大画幅 3:4 海报，适合近距离画面细节审看。
 */
function resolveGridColsClass(density: WallDensity, count: number): string {
  if (density === 'comfort' || count <= 4) {
    return 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4';
  }
  if (count <= 10) {
    return 'grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5';
  }
  return 'grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 2xl:grid-cols-6';
}

/**
 * 直播间大屏（全屏页，刻意挂在 `Layout` 之外——投屏时不把侧栏与用户菜单一起投出去）。
 *
 * 脱离 `Layout` 后自带三道守卫：
 * 1. 无 `live_wall.read` → 明确文案 + 去排班总览（不是白屏）；
 * 2. 登录失效 / 接口 401 → 可恢复入口（刷新页面重新登录）；
 * 3. 接口失败 / 断网 → 常驻错误区 + 手动重试，且保留上一份已渲染房间墙。
 *
 * 页内有两个视图：「房间墙」（格子）与「本周榜单」（子页）。视图切换是页内导航，
 * 锁定模式下依然可达——展示模式锁拦的是「离开大屏」，不是大屏内部的切换。
 */
const LiveWallPage = () => {
  const queryClient = useQueryClient();
  const { permissions, isAuthorizing } = useMyRoles();
  const {
    loadedSettings,
    isLoading: settingsLoading,
    isError: settingsError,
    refetch: refetchSettings,
  } = useSystemSettings();
  const canView = hasPermission(permissions, 'live_wall.read');
  const liveWallEnabled = loadedSettings?.enableLiveWall === true;
  const { data, isLoading, isError, isFetching, refetch } = useLiveWall(
    canView && liveWallEnabled,
  );

  const [selectedRoomId, setSelectedRoomId] = useState<string | null>(null);
  const [view, setView] = useState<WallViewMode>('wall');
  const [statusFilter, setStatusFilter] = useState<WallStatusFilter>('all');
  const [floorFilter, setFloorFilter] = useState<string>('all');
  const [density, setDensity] = useState<WallDensity>(readInitialDensity);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [qrOpen, setQrOpen] = useState(false);
  const [lockDialogMode, setLockDialogMode] = useState<'set' | 'unlock' | null>(null);
  const wallLock = useWallLock();
  const relay = useLiveWallRelay(canView && liveWallEnabled);
  const relayHealth = relay.status
    ? resolveRelayHealth(relay.status)
    : { state: 'starting' as const, message: '正在检查本机画面源' };
  const relayNeedsLogin =
    relay.failures === 0 &&
    Boolean(relay.status) &&
    (relay.status?.sessionState === 'missing' || relay.status?.sessionState === 'expired');

  useEffect(() => {
    if (liveWallEnabled) return;
    // enabled=false 只停止查询，不会清缓存；主动移除，避免停用时旧房间/榜单仍在查询缓存中残留。
    queryClient.removeQueries({ queryKey: liveWallKeys.all });
    setSelectedRoomId(null);
    setQrOpen(false);
    setLockDialogMode(null);
  }, [liveWallEnabled, queryClient]);

  const weekStart = useMemo(
    () =>
      getCurrentWeekMonday(
        data?.today ? new Date(`${data.today}T12:00:00+08:00`) : undefined,
      ),
    [data?.today],
  );

  useEffect(() => {
    const onChange = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onChange);
    return () => document.removeEventListener('fullscreenchange', onChange);
  }, []);

  const toggleFullscreen = useCallback(async () => {
    if (document.fullscreenElement) {
      await document.exitFullscreen();
    } else {
      await document.documentElement.requestFullscreen().catch(() => undefined);
    }
  }, []);

  const toggleDensity = useCallback(() => {
    setDensity((prev) => {
      const next: WallDensity = prev === 'fit' ? 'comfort' : 'fit';
      try {
        window.localStorage.setItem(DENSITY_STORAGE_KEY, next);
      } catch {
        // 隐私模式下忽略持久化失败
      }
      return next;
    });
  }, []);

  const handleRefresh = useCallback(() => {
    relay.refresh();
    void refetch();
  }, [relay, refetch]);

  const rooms = data?.rooms ?? [];

  const floors = useMemo(() => {
    const seen = new Set<string>();
    const list: string[] = [];
    for (const room of rooms) {
      if (room.floor && !seen.has(room.floor)) {
        seen.add(room.floor);
        list.push(room.floor);
      }
    }
    return list;
  }, [rooms]);

  const filteredRooms = useMemo(
    () =>
      rooms.filter((room) => {
        if (statusFilter === 'live' && room.bookingStatus === null) return false;
        if (statusFilter === 'idle' && room.bookingStatus !== null) return false;
        if (floorFilter !== 'all' && room.floor !== floorFilter) return false;
        return true;
      }),
    [rooms, statusFilter, floorFilter],
  );

  const selectedRoom: LiveWallRoom | null =
    rooms.find((room) => room.roomId === selectedRoomId) ?? null;

  // 抽屉内切间基于当前可见列表（若筛选把当前间排除，则回退全部房间）
  const navRooms = useMemo(() => {
    if (!selectedRoomId) return filteredRooms;
    return filteredRooms.some((r) => r.roomId === selectedRoomId) ? filteredRooms : rooms;
  }, [filteredRooms, rooms, selectedRoomId]);

  const selectedIndex = selectedRoomId
    ? navRooms.findIndex((r) => r.roomId === selectedRoomId)
    : -1;

  const handleStepRoom = useCallback(
    (delta: number) => {
      if (navRooms.length <= 1 || selectedIndex < 0) return;
      const nextIndex = (selectedIndex + delta + navRooms.length) % navRooms.length;
      setSelectedRoomId(navRooms[nextIndex].roomId);
    },
    [navRooms, selectedIndex],
  );

  if (isAuthorizing) {
    return (
      <div className="min-h-screen min-h-dvh bg-background p-6">
        <LoadingState variant="table" rows={5} />
      </div>
    );
  }

  if (!canView) {
    return (
      <div className="flex min-h-screen min-h-dvh flex-col items-center justify-center gap-4 bg-background p-8 text-center">
        <div className="flex size-12 items-center justify-center rounded-lg border border-border bg-card">
          <ShieldAlert className="size-6 text-muted-foreground" aria-hidden />
        </div>
        <div>
          <h1 className="text-lg font-bold tracking-tight text-foreground">
            没有直播间大屏的访问权限
          </h1>
          <p className="mt-1 text-xs text-muted-foreground">
            该页面只对管理员、运营、负责人与组长开放；如需查看排班，请回排班总览。
          </p>
        </div>
        <Button asChild variant="outline" size="sm" className="rounded-md">
          <Link to="/admin/schedule">去排班总览</Link>
        </Button>
      </div>
    );
  }

  if (settingsLoading) {
    return (
      <div className="min-h-screen min-h-dvh bg-background p-6">
        <LoadingState variant="table" rows={5} />
      </div>
    );
  }

  if (settingsError) {
    return (
      <div className="flex min-h-screen min-h-dvh flex-col items-center justify-center gap-4 bg-background p-8">
        <ErrorState
          title="系统设置加载失败"
          description="无法确认直播间大屏是否开放，请重试。"
          onRetry={() => void refetchSettings()}
        />
      </div>
    );
  }

  if (!liveWallEnabled) {
    return (
      <div className="flex min-h-screen min-h-dvh flex-col items-center justify-center gap-4 bg-background p-8 text-center">
        <EmptyState
          title="直播间大屏暂不可用"
          description="管理员已关闭直播间大屏。"
        />
        <Button asChild variant="outline" size="sm" className="rounded-md">
          <Link to="/admin/schedule">去排班总览</Link>
        </Button>
      </div>
    );
  }

  if (isError && !data) {
    return (
      <div className="flex min-h-screen min-h-dvh flex-col items-center justify-center gap-4 bg-background p-8">
        <div className="flex size-12 items-center justify-center rounded-lg border border-border bg-card">
          <WifiOff className="size-6 text-muted-foreground" aria-hidden />
        </div>
        <ErrorState
          title="大屏数据加载失败"
          description="可能是网络中断或登录已失效。若一直失败，刷新页面重新登录后再试。"
          onRetry={() => void refetch()}
        />
        <Button asChild variant="ghost" size="sm" className="rounded-md">
          <Link to="/admin/schedule">去排班总览</Link>
        </Button>
      </div>
    );
  }

  const liveCount = rooms.filter((room) => room.bookingStatus === 'confirmed').length;
  const pendingCount = rooms.filter((room) => room.bookingStatus === 'pending_approval').length;
  const occupiedRevenue = sumOccupiedRevenue(rooms, Boolean(data?.degraded?.metrics));
  const hasActiveFilter = statusFilter !== 'all' || floorFilter !== 'all';

  return (
    <div className="flex min-h-screen min-h-dvh flex-col bg-background">
      <WallHeader
        view={view}
        onViewChange={(next) => {
          setView(next);
          if (next === 'rank') setSelectedRoomId(null);
        }}
        today={data?.today}
        currentHour={data?.currentHour}
        generatedAt={data?.generatedAt}
        liveCount={liveCount}
        pendingCount={pendingCount}
        totalCount={rooms.length}
        occupiedRevenue={occupiedRevenue}
        floors={floors}
        floorFilter={floorFilter}
        onFloorFilterChange={setFloorFilter}
        statusFilter={statusFilter}
        onStatusFilterChange={setStatusFilter}
        density={density}
        onToggleDensity={toggleDensity}
        isFetching={isFetching}
        isFullscreen={isFullscreen}
        locked={wallLock.locked}
        relayHealth={relayHealth}
        relayFailures={relay.failures}
        relayFailure={relay.failure}
        relayNeedsLogin={relayNeedsLogin}
        onRefresh={handleRefresh}
        onToggleFullscreen={() => void toggleFullscreen()}
        onOpenQr={() => setQrOpen(true)}
        onOpenLock={() => setLockDialogMode(wallLock.locked ? 'unlock' : 'set')}
      />

      <WallStatusBars
        showWallAlerts={view === 'wall'}
        locked={wallLock.locked}
        isErrorWithData={Boolean(isError && data)}
        generatedAt={data?.generatedAt}
        metricsDegraded={Boolean(data?.degraded?.metrics)}
        relayHealth={relayHealth}
        relayFailures={relay.failures}
        relayFailure={relay.failure}
        relayNeedsLogin={relayNeedsLogin}
        onRetry={handleRefresh}
        onOpenQr={() => setQrOpen(true)}
        onOpenUnlock={() => setLockDialogMode('unlock')}
      />

      <main className="flex-1 p-3.5 sm:p-4">
        {view === 'rank' ? (
          <WeeklyRankBoard enabled={liveWallEnabled} />
        ) : isLoading && !data ? (
          <LoadingState variant="card" rows={6} />
        ) : rooms.length === 0 ? (
          <EmptyState
            title="没有启用中的直播间"
            description="在排班总览的资源管理里启用房间后，这里才会出现格子。"
            className="min-h-[60vh]"
          />
        ) : filteredRooms.length === 0 && hasActiveFilter ? (
          <div className="flex min-h-[55vh] flex-col items-center justify-center gap-3 text-center">
            <p className="text-sm font-semibold text-foreground">当前筛选条件下没有匹配的直播间</p>
            <p className="text-xs text-muted-foreground">
              当前共 {rooms.length} 间直播间，其中在播 {liveCount} 间
              {pendingCount > 0 ? `、待审批 ${pendingCount} 间` : ''}。
            </p>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-8 rounded-md text-xs"
              onClick={() => {
                setStatusFilter('all');
                setFloorFilter('all');
              }}
            >
              查看全部房间
            </Button>
          </div>
        ) : (
          <div className={cn('grid gap-3', resolveGridColsClass(density, filteredRooms.length))}>
            {filteredRooms.map((room) => (
              <RoomTile
                key={room.roomId}
                room={room}
                today={data?.today ?? ''}
                density={density}
                coverSrc={
                  room.booking &&
                  !relay.error &&
                  relay.status &&
                  resolveRelayStream(relay.status, room.booking.streamerSphId)
                    ? relayCoverUrl(
                        RELAY_BASE,
                        room.booking.streamerSphId,
                        relayCoverBucket(relay.refreshedAt),
                      )
                    : null
                }
                selected={room.roomId === selectedRoomId}
                onSelect={(next) =>
                  setSelectedRoomId((current) => (current === next.roomId ? null : next.roomId))
                }
              />
            ))}
          </div>
        )}
      </main>

      {/* 抽屉只属于房间墙：格子选中态在切走榜单时已被清空 */}
      {view === 'wall' && (
        <DetailDrawer
          room={selectedRoom}
          today={data?.today ?? ''}
          weekStart={weekStart}
          relayStatus={relay.error ? null : relay.status}
          positionLabel={
            navRooms.length > 1 && selectedIndex >= 0
              ? `${selectedIndex + 1}/${navRooms.length}`
              : undefined
          }
          onPrev={navRooms.length > 1 ? () => handleStepRoom(-1) : undefined}
          onNext={navRooms.length > 1 ? () => handleStepRoom(1) : undefined}
          onClose={() => setSelectedRoomId(null)}
        />
      )}

      {qrOpen && <RelayQrDialog onClose={() => setQrOpen(false)} />}
      {lockDialogMode && (
        <WallLockDialog
          mode={lockDialogMode}
          lock={wallLock}
          onClose={() => setLockDialogMode(null)}
        />
      )}
    </div>
  );
};

export default LiveWallPage;
