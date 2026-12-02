import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { useLocation, useSearchParams } from 'react-router-dom';
import dayjs from 'dayjs';
import { toast } from 'sonner';
import {
  Loader2,
  Clock,
  ChevronLeft,
  ChevronRight,
  CheckCircle2,
  AlertTriangle,
  RefreshCw,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Checkbox } from '@/components/ui/checkbox';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { ErrorState } from '@/components/states';
import {
  MakeupSlotPickerGrid,
  type MakeupSlotItemState,
} from '@/components/schedule/MakeupSlotPickerGrid';

/** 数据加载降级横幅（可见 + 可重试）：warning 语义 = 功能降级但不阻塞主流程 */
function DegradedLoadBanner({
  title,
  description,
  onRetry,
}: {
  title: string;
  description: string;
  onRetry: () => void;
}) {
  return (
    <Alert variant="warning">
      <AlertTriangle />
      <AlertTitle>{title}</AlertTitle>
      <AlertDescription>
        <div className="flex flex-wrap items-center gap-2">
          <span>{description}</span>
          <Button size="sm" variant="outline" className="h-6 text-xs" onClick={onRetry}>
            <RefreshCw className="size-3 mr-1" /> 重试
          </Button>
        </div>
      </AlertDescription>
    </Alert>
  );
}
import { StreamerCombobox } from '@/components/streamer-combobox';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { cn } from '@/lib/utils';
import { DateRangePicker, getBookingWeekMondays } from './components/DateRangePicker';
import { RoomSlotGrid } from './components/RoomSlotGrid';
import { BookingCard } from './components/BookingCard';
import { useBookingSubmit } from './hooks/useBookingSubmit';
import { useBookingGrid } from './hooks/useBookingGrid';
import { useCanPreviewAsOperator } from '@/hooks/use-can-preview-as-operator';
import { useSystemSettings } from '@/hooks/use-system-settings';
import { logger } from '@/lib/logger';
import { useCurrentUserProfile } from '@/hooks/use-auth-session';
import { getMyExternalStreamers } from '@/api/live-booking';
import { getLiveBannedStreamers } from '@/api/live-attendance';
import { getMakeupBookings } from '@/api/makeup-booking';
import { useLiveRooms, useMakeupRooms } from '@/api/booking-queries';
import type { LiveBannedStreamerItem } from '@shared/live-attendance';
import type { MakeupBookingSlotItem } from '@shared/makeup-booking';
import {
  MAKEUP_SLOTS,
  MAKEUP_SLOT_MINUTES,
  MAKEUP_ARTIST_OPTIONS,
  recommendMakeupSlotByLiveStartHour,
  allowedMakeupSlotsForLiveStart,
  getMakeupSlotName,
} from '@shared/makeup-booking';
import { canPairMakeupWithLive } from '@shared/combined-booking';
import {
  MAINTENANCE_TYPE_LABELS,
  formatMaintenanceRange,
  type MaintenanceBlock,
} from '@shared/room-maintenance';
import type { BookingType } from '@shared/api.interface';
import {
  DEFAULT_SYSTEM_SETTINGS,
  isDateBookableBySettings,
} from '@shared/system-settings';
import { useMyRoles } from '@/hooks/use-user-profile';
import {
  findMakeupMaintenance,
  isArtistLockedByMaintenance,
} from '@shared/booking-grid';

const WIZARD_STEPS = ['直播排期', '妆造联动', '核对提交'];

/** 顶部步骤指示条（弱化黑底，仅高亮序号；已完成步骤支持一键回跳） */
const StepIndicator = ({
  current,
  onStepSelect,
}: {
  current: 1 | 2 | 3;
  onStepSelect: (step: 1 | 2 | 3) => void;
}) => (
  <div className="flex items-center gap-2 flex-wrap">
    {WIZARD_STEPS.map((label, i) => {
      const n = (i + 1) as 1 | 2 | 3;
      const active = n === current;
      const done = n < current;
      const content = (
        <>
          <span
            className={cn(
              'inline-flex size-5 items-center justify-center rounded text-xs font-semibold tabular-nums',
              active
                ? 'bg-primary text-primary-foreground'
                : done
                  ? 'bg-muted text-foreground'
                  : 'bg-muted/60 text-muted-foreground',
            )}
          >
            {n}
          </span>
          <span>{label}</span>
          {done && <CheckCircle2 className="size-3.5 text-muted-foreground" />}
        </>
      );
      return (
        <div key={label} className="flex items-center gap-2">
          {i > 0 && (
            <div
              className={cn(
                'h-px w-6 sm:w-10',
                done || active ? 'bg-foreground/40' : 'bg-border',
              )}
            />
          )}
          {done ? (
            <button
              type="button"
              onClick={() => onStepSelect(n)}
              className="flex items-center gap-1.5 rounded-md border border-border bg-card px-2 py-1 text-xs font-medium text-foreground transition-colors hover:bg-accent cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              title={`返回第 ${n} 步：${label}`}
            >
              {content}
            </button>
          ) : (
            <div
              aria-current={active ? 'step' : undefined}
              className={cn(
                'flex items-center gap-1.5 rounded-md border px-2 py-1 text-xs',
                active
                  ? 'border-border bg-card font-semibold text-foreground'
                  : 'border-border/70 text-muted-foreground',
              )}
            >
              {content}
            </div>
          )}
        </div>
      );
    })}
  </div>
);

const CreateBookingTab = () => {
  const [roomId, setRoomId] = useState<string>('');
  // 多选日期（由「选中的多个周 × 周几模板」生成 + 日历手动补充）
  const [dates, setDates] = useState<Date[]>([]);
  const [nickname, setNickname] = useState('');
  const [sphId, setSphId] = useState('');
  const [operator, setOperator] = useState('');
  const [bookingType, setBookingType] = useState<BookingType>('streamer');
  // 名下主播（来自外部数据源，供下拉选择）
  const [myStreamers, setMyStreamers] = useState<Array<{ nickname: string; sphId: string }>>([]);
  // 全量权限（管理员）：搜索模式，避免一次拉取 2 万+ 主播导致卡顿
  const [hasAllAccess, setHasAllAccess] = useState(false);
  const [streamerKeyword, setStreamerKeyword] = useState('');
  // 处于封禁/熔断状态的主播列表（用于提前预警拦截）
  const [bannedStreamers, setBannedStreamers] = useState<LiveBannedStreamerItem[]>([]);
  // 当前登录用户的飞书姓名（自动填入运营，不再手输）
  const userProfile = useCurrentUserProfile();
  const currentUserName = userProfile?.name ?? '';
  // 全量权限搜索竞态守卫：连续输入时仅保留最新关键字的结果
  const searchIdRef = useRef(0);
  const [streamerSearchError, setStreamerSearchError] = useState(false);

  const location = useLocation();
  const [searchParams, setSearchParams] = useSearchParams();
  const presetState = location.state as {
    presetDate?: string;
    presetNickname?: string;
  } | undefined;
  const pendingPrefillRef = useRef<{
    roomId: string;
    date: string;
    start: number;
    end: number;
    hours: number[];
  } | null>(null);

  // ===== 向导状态 =====
  const [step, setStep] = useState<1 | 2 | 3>(1);
  // ===== 妆造联动状态（Step 2） =====
  const [needMakeup, setNeedMakeup] = useState(true);
  const [makeupRoomId, setMakeupRoomId] = useState('');
  const [makeupSlotIndex, setMakeupSlotIndex] = useState(0);
  const [artistName, setArtistName] = useState(MAKEUP_ARTIST_OPTIONS[0] ?? '');
  const [makeupOccupancy, setMakeupOccupancy] = useState<MakeupBookingSlotItem[]>([]);
  const [makeupLoading, setMakeupLoading] = useState(false);
  const { data: rooms = [] } = useLiveRooms();
  const { data: makeupRooms = [] } = useMakeupRooms();
  const { settings, loadedSettings } = useSystemSettings();
  const bookingSettings = { ...DEFAULT_SYSTEM_SETTINGS, ...settings };
  const canPairMakeupBySettings = loadedSettings?.enableMakeupBooking === true;

  useEffect(() => {
    if (rooms.length > 0) setRoomId((prev) => prev || rooms[0].id);
  }, [rooms]);

  useEffect(() => {
    if (makeupRooms.length > 0) {
      setMakeupRoomId((prev) => prev || makeupRooms[0].id);
    }
  }, [makeupRooms]);

  // ===== 加载失败可见化（票 06）：三处静默 catch 改为降级横幅 + 重试 =====
  // 封禁风控名单：失败不阻塞主流程（原为静默 warn），但用户必须知道「受限预警暂时失效」。
  const [bannedError, setBannedError] = useState(false);
  const loadBannedStreamers = useCallback(() => {
    setBannedError(false);
    getLiveBannedStreamers()
      .then((res) => {
        setBannedStreamers(res.items ?? []);
      })
      .catch((err) => {
        logger.warn('加载封禁风控名单失败（不影响主流程）', err);
        setBannedError(true);
      });
  }, []);

  useEffect(() => {
    loadBannedStreamers();
  }, [loadBannedStreamers]);

  const bannedSphSet = useMemo(
    () => new Set(bannedStreamers.map((b) => b.sphId).filter(Boolean)),
    [bannedStreamers],
  );
  const bannedNameSet = useMemo(
    () => new Set(bannedStreamers.map((b) => b.nickname).filter(Boolean)),
    [bannedStreamers],
  );

  const pickedBan = useMemo(() => {
    if (!nickname && !sphId) return null;
    return bannedStreamers.find(
      (b) =>
        (sphId && b.sphId && b.sphId === sphId) ||
        (nickname && b.nickname && b.nickname === nickname),
    );
  }, [bannedStreamers, nickname, sphId]);

  // 响应一键重约传参
  useEffect(() => {
    if (presetState?.presetDate) {
      setDates([dayjs(presetState.presetDate).toDate()]);
    }
    if (presetState?.presetNickname) {
      setNickname(presetState.presetNickname);
      toast.info(`已定位到 ${presetState.presetDate}，预填主播 ${presetState.presetNickname}`, {
        id: 'booking-preset-banner',
      });
    }
  }, [presetState]);

  // 运营姓名：用当前登录用户的飞书姓名自动填充（不再手输）
  useEffect(() => {
    if (currentUserName) setOperator(currentUserName);
  }, [currentUserName]);

  // 名下主播列表：失败降级为手输（原为静默），横幅告知 + 可重试恢复下拉
  const [streamersError, setStreamersError] = useState(false);
  const loadMyStreamers = useCallback(() => {
    setStreamersError(false);
    getMyExternalStreamers()
      .then((res) => {
        setMyStreamers(res.items ?? []);
        setHasAllAccess(!!res.hasAllAccess);
      })
      .catch((err) => {
        logger.error('获取名下主播失败（已降级为手输）', err);
        setMyStreamers([]);
        setHasAllAccess(false);
        setStreamersError(true);
      });
  }, []);

  useEffect(() => {
    loadMyStreamers();
  }, [loadMyStreamers]);

  // 全量权限搜索：输入关键字后防抖查询（昵称模糊匹配，限 50 条）
  useEffect(() => {
    if (!hasAllAccess) return;
    if (!streamerKeyword.trim()) {
      // 递增请求编号，让任何在途旧响应失效（否则旧结果会在清空后回填）
      searchIdRef.current += 1;
      setMyStreamers([]);
      return;
    }
    const requestId = searchIdRef.current + 1;
    searchIdRef.current = requestId;
    const timer = setTimeout(() => {
      getMyExternalStreamers(streamerKeyword.trim())
        .then((res) => {
          if (searchIdRef.current !== requestId) return;
          setMyStreamers(res.items ?? []);
          setStreamerSearchError(false);
        })
        .catch(() => {
          if (searchIdRef.current !== requestId) return;
          setMyStreamers([]);
          // 静默清空会让用户把「搜索失败」误读成「没有这个主播」（评审修复）
          setStreamerSearchError(true);
        });
    }, 300);
    return () => clearTimeout(timer);
  }, [streamerKeyword, hasAllAccess]);

  // 查看时段状态：默认展示选中日期中第一个日期的时段
  const previewDate = dates.length > 0 ? dates[dates.length - 1] : null;

  // 管理员（#管理员权限）：预约窗口与「时段已过」豁免，用于补录历史场次
  const { roles } = useMyRoles();
  const isAdminUser = roles.includes('admin');
  // 管理员追加历史补录周；rolling 模式则把滚动覆盖到的未来周全部列出，管理员也不能漏掉跨周日期。
  const weekMondays = useMemo(
    () => getBookingWeekMondays(settings, isAdminUser),
    [isAdminUser, settings.bookingWindowMode, settings.rollingWindowDays],
  );

  const {
    gridLoading,
    gridStatus,
    retryGrid,
    selectedHours,
    maintenanceBlocks,
    intervals,
    totalSelectedHours,
    hasConflict,
    refreshGrid,
    bookingAt,
    maintenanceAt,
    handleCellClick,
    applyPresetHours,
    clearSelectedHours,
    replaceSelectedHours,
    cellState,
  } = useBookingGrid({ roomId, previewDate, allowPastHours: isAdminUser });

  // 承接全房日矩阵直约跳转参数（?roomId=&date=&start=&end=）
  useEffect(() => {
    const qRoomId = searchParams.get('roomId');
    const qDate = searchParams.get('date');
    const qStart = searchParams.get('start');
    const qEnd = searchParams.get('end');
    if (!qRoomId && !qDate && !qStart && !qEnd) return;
    if (rooms.length === 0) return;

    const clearPrefillParams = () => {
      setSearchParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          next.delete('roomId');
          next.delete('date');
          next.delete('start');
          next.delete('end');
          return next;
        },
        { replace: true },
      );
    };

    const startNum = Number(qStart);
    const endNum = Number(qEnd);
    const dateValid =
      Boolean(qDate) &&
      /^\d{4}-\d{2}-\d{2}$/.test(qDate!) &&
      dayjs(qDate!).isValid();
    const hoursValid =
      Number.isInteger(startNum) &&
      Number.isInteger(endNum) &&
      startNum >= 0 &&
      endNum <= 24 &&
      startNum < endNum;

    if (!qRoomId || !dateValid || !hoursValid || !rooms.some((r) => r.id === qRoomId)) {
      pendingPrefillRef.current = null;
      clearPrefillParams();
      toast.warning('直约链接参数无效或无该房间预约权限');
      return;
    }

    const hours = Array.from({ length: endNum - startNum }, (_, i) => startNum + i);
    pendingPrefillRef.current = {
      roomId: qRoomId,
      date: qDate!,
      start: startNum,
      end: endNum,
      hours,
    };
    setRoomId(qRoomId);
    setDates([dayjs(qDate!).toDate()]);
    setStep(1);
  }, [searchParams, rooms, setSearchParams]);

  useEffect(() => {
    const pending = pendingPrefillRef.current;
    if (!pending) return;
    if (gridStatus !== 'ready' || roomId !== pending.roomId || !previewDate) return;
    if (dayjs(previewDate).format('YYYY-MM-DD') !== pending.date) return;

    replaceSelectedHours(pending.hours);
    const roomName = rooms.find((r) => r.id === pending.roomId)?.name ?? '直播间';
    toast.info(
      `已预填 ${roomName} · ${pending.date} ${String(pending.start).padStart(2, '0')}:00–${String(pending.end).padStart(2, '0')}:00`,
      { id: 'matrix-prefill-banner' },
    );
    pendingPrefillRef.current = null;
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.delete('roomId');
        next.delete('date');
        next.delete('start');
        next.delete('end');
        return next;
      },
      { replace: true },
    );
  }, [gridStatus, roomId, previewDate, replaceSelectedHours, rooms, setSearchParams]);

  // ===== 妆造联动适用性（前后端同规则） =====
  const pairEligibility = useMemo(
    () =>
      canPairMakeupWithLive({
        bookingType,
        dateCount: dates.length,
        intervalCount: intervals.length,
        durationHours: intervals.length === 1 ? intervals[0].endHour - intervals[0].startHour : 0,
      }),
    [bookingType, dates.length, intervals],
  );
  const canPairMakeup = pairEligibility.ok && canPairMakeupBySettings;
  /** 单日期单时段时的预约日期（YYYY-MM-DD） */
  const pairDate = dates.length === 1 ? dayjs(dates[0]).format('YYYY-MM-DD') : '';
  /** 开播前 2 小时窗口内的合法档位（晚开播兜底最后一档；与后端同规则） */
  const allowedSlotIndexes = useMemo(
    () => (intervals.length === 1 ? allowedMakeupSlotsForLiveStart(intervals[0].startHour * 60) : []),
    [intervals],
  );
  /** 开播时间智能推荐档位（不在合法窗口内时回退到首个合法档位） */
  const recommendedSlot = useMemo(() => {
    if (intervals.length !== 1) return 0;
    const base = recommendMakeupSlotByLiveStartHour(intervals[0].startHour);
    return allowedSlotIndexes.includes(base) ? base : (allowedSlotIndexes[0] ?? 0);
  }, [intervals, allowedSlotIndexes]);

  // 进入 Step 2 时初始化档位推荐与妆造师默认值
  useEffect(() => {
    if (step === 2 && canPairMakeup) {
      setMakeupSlotIndex((prev) => (prev > 0 ? prev : recommendedSlot));
      if (!artistName) setArtistName(MAKEUP_ARTIST_OPTIONS[0] ?? '');
    }
  }, [step, canPairMakeup, recommendedSlot, artistName]);

  // Step 2：拉取所选化妆间当日的档位占用。
  // 失败时置 makeupSlotError：占用状态未知就不能把档位渲染成「空闲可选」
  // （否则用户会按假空闲提交、被后端 400 打回），改为错误横幅 + 重试。
  const [makeupSlotError, setMakeupSlotError] = useState(false);
  const reloadMakeupOccupancy = useCallback(() => {
    if (step !== 2 || !canPairMakeup || !needMakeup || !pairDate || !makeupRoomId) {
      setMakeupOccupancy([]);
      return;
    }
    let cancelled = false;
    setMakeupLoading(true);
    setMakeupSlotError(false);
    getMakeupBookings(pairDate, makeupRoomId)
      .then((res) => {
        if (!cancelled) setMakeupOccupancy(res.items);
      })
      .catch((err) => {
        logger.error('获取妆造档位状态失败', err);
        if (!cancelled) {
          setMakeupOccupancy([]);
          setMakeupSlotError(true);
        }
      })
      .finally(() => {
        if (!cancelled) setMakeupLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [step, canPairMakeup, needMakeup, pairDate, makeupRoomId]);

  useEffect(() => {
    return reloadMakeupOccupancy();
  }, [reloadMakeupOccupancy]);

  /** 妆造档位命中的维保块 */
  const slotMaintenance = useCallback(
    (slotIndex: number): MaintenanceBlock | undefined => {
      const range = MAKEUP_SLOT_MINUTES[slotIndex];
      if (!range) return undefined;
      return findMakeupMaintenance(maintenanceBlocks, makeupRoomId, range.start, range.end);
    },
    [maintenanceBlocks, makeupRoomId],
  );

  const isArtistLocked = (artist: string, slotIndex: number) => {
    const range = MAKEUP_SLOT_MINUTES[slotIndex];
    if (!range) return false;
    return isArtistLockedByMaintenance(maintenanceBlocks, artist, range.start, range.end);
  };

  const slotOccupant = (slotIndex: number) =>
    makeupOccupancy.find((o) => o.slotIndex === slotIndex);

  const canSubmit =
    selectedHours.size > 0 &&
    dates.length > 0 &&
    nickname.trim() !== '';

  // ===== 最终提交（Step 3）：联动走原子接口，其余走批量接口 =====
  const useCombinedSubmit = canPairMakeup && canPairMakeupBySettings && needMakeup;

  // 选择主播：自动带出昵称与 SphID
  const handlePickStreamer = (n: string, sid: string) => {
    setNickname(n);
    setSphId(sid);
  };

  const resetAfterSubmit = () => {
    clearSelectedHours();
    setNickname('');
    setSphId('');
    setOperator(currentUserName || '');
    setMakeupSlotIndex(0);
    setNeedMakeup(true);
    setStep(1);
    refreshGrid();
  };

  const canPreview = useCanPreviewAsOperator();

  const { submitting, previewing, handleSubmit, handlePreview, rulesDialog } = useBookingSubmit({
    roomId,
    dates,
    intervals,
    nickname,
    sphId,
    operator,
    currentUserName,
    bookingType,
    useCombinedSubmit,
    makeupRoomId,
    makeupSlotIndex,
    artistName,
    pairDate,
    slotMaintenance,
    canSubmitCombined: canPairMakeupBySettings,
    resetAfterSubmit,
  });

  const roomName = rooms.find((r) => r.id === roomId)?.name ?? '';
  const makeupRoomName = makeupRooms.find((r) => r.id === makeupRoomId)?.name ?? '';

  // ===== Step 2 校验：档位可用性判定（单点定义，避免选中态 / 逐档渲染 / 聚合各写一遍） =====
  // allowedSlotIndexes 为空集时表示「不限制」，故仅在非空时才判定越窗。
  const isSlotOutOfWindow = (index: number) =>
    allowedSlotIndexes.length > 0 && !allowedSlotIndexes.includes(index);
  // 档位不可选：被占用 / 维保中 / 在开播允许窗口外。
  const isMakeupSlotUnavailable = (index: number) =>
    !!slotOccupant(index) || !!slotMaintenance(index) || isSlotOutOfWindow(index);

  // ===== Step 2 校验：所选档位是否可提交 =====
  const selectedSlotOccupied = makeupSlotIndex > 0 && !!slotOccupant(makeupSlotIndex);
  const selectedSlotMaintenance = makeupSlotIndex > 0 ? slotMaintenance(makeupSlotIndex) : undefined;
  const selectedArtistLocked = makeupSlotIndex > 0 && !!artistName.trim() && isArtistLocked(artistName, makeupSlotIndex);
  const selectedSlotOutOfWindow =
    useCombinedSubmit && makeupSlotIndex > 0 && isSlotOutOfWindow(makeupSlotIndex);
  const step2MakeupReady =
    !useCombinedSubmit ||
    (!!makeupRoomId &&
      makeupSlotIndex > 0 &&
      !!artistName.trim() &&
      !selectedSlotOccupied &&
      !selectedSlotMaintenance &&
      !selectedArtistLocked &&
      !selectedSlotOutOfWindow);

  // ===== Step 2 · 全部档位不可用时的出口引导 =====
  // 凌晨开播时 1-4 档因在开播窗口外被禁用，唯一被兜底放行的第 5 档若被占用/维保，5 档会同时禁用。
  // 此处只做「告知 + 给出口」，不放宽 allowedSlotIndexes —— 后端 live-booking.service.ts 用同一
  // 规则函数强校验档位并在事务内把妆造 bookingDate 硬绑直播当日，前端放宽只会换来提交时 400。
  const allMakeupSlotsUnavailable =
    useCombinedSubmit && MAKEUP_SLOTS.every((slot) => isMakeupSlotUnavailable(slot.index));
  const alternativeMakeupRoom = makeupRooms.find((r) => r.id !== makeupRoomId);

  return (
    <div className="space-y-6">
      <StepIndicator current={step} onStepSelect={setStep} />

      {(streamersError || bannedError) && (
        <div className="space-y-2">
          {streamersError && (
            <DegradedLoadBanner
              title="名下主播列表加载失败"
              description="暂改为手动输入主播昵称；"
              onRetry={loadMyStreamers}
            />
          )}
          {bannedError && (
            <DegradedLoadBanner
              title="封禁风控名单加载失败"
              description="受限主播不会被自动标红预警，请自行留意；"
              onRetry={loadBannedStreamers}
            />
          )}
        </div>
      )}

      {step === 1 && (
        <>
          <div className="flex flex-col md:flex-row gap-4 md:items-end border-b border-border pb-4">
            <div className="flex-1 space-y-1.5">
              <Label>直播间</Label>
              <Select value={roomId} onValueChange={setRoomId}>
                <SelectTrigger className="w-full">
                  <SelectValue placeholder="选择直播间" />
                </SelectTrigger>
                <SelectContent>
                  {rooms.map((r) => (
                    <SelectItem key={r.id} value={r.id}>
                      {r.name}
                      {r.floor ? ` · ${r.floor}` : ''}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="flex-1 space-y-1.5">
              <Label>预约类型</Label>
              <Select value={bookingType} onValueChange={(v: string) => setBookingType(v as BookingType)}>
                <SelectTrigger className="w-full">
                  <SelectValue placeholder="选择预约类型" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="streamer">主播直播</SelectItem>
                  <SelectItem value="trial">新人试播</SelectItem>
                  <SelectItem value="debug">灯光调试彩排</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="flex-1 space-y-1.5">
              <Label>预约日期</Label>
              <DateRangePicker
                dates={dates}
                onDatesChange={setDates}
                isDateBookable={(d) =>
                  isAdminUser || isDateBookableBySettings(d, bookingSettings)
                }
                weekMondays={weekMondays}
                isRollingWindow={settings.bookingWindowMode === 'rolling_days'}
              />
            </div>
          </div>

          {gridStatus === 'unknown' && (
            <div className="flex items-start justify-between gap-3 rounded-md border border-tone-attention-200 bg-tone-attention-50/80 px-3 py-2 text-xs text-tone-attention-950">
              <div className="flex items-start gap-2">
                <AlertTriangle className="size-4 shrink-0 text-tone-attention-600" />
                <div>
                  <div className="font-semibold">当前时段占用状态未知</div>
                  <div className="mt-0.5">
                    没有取到占用/维保数据，为避免重复预约已暂停选择与提交；请重试加载。
                  </div>
                </div>
              </div>
              <Button type="button" size="sm" variant="outline" onClick={() => retryGrid()}>
                重试
              </Button>
            </div>
          )}

          <RoomSlotGrid
            gridLoading={gridLoading}
            previewDate={previewDate}
            totalSelectedHours={totalSelectedHours}
            intervalCount={intervals.length}
            hasConflict={hasConflict}
            cellState={cellState}
            bookingAt={bookingAt}
            maintenanceAt={maintenanceAt}
            onCellClick={handleCellClick}
            onApplyPreset={applyPresetHours}
            onClear={clearSelectedHours}
          />

          <div>
            <h3 className="text-sm font-semibold text-foreground mb-3">
              预约信息
            </h3>
            <div className="space-y-4">
              {bookingType === 'streamer' && (
                <>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4 max-w-3xl">
                    <div className="space-y-1.5">
                      <Label>主播昵称</Label>
                      <StreamerCombobox
                        value={nickname}
                        onNicknameChange={(v) => {
                          setNickname(v);
                          // 手动修改昵称后，若与选中主播不一致则清空 SphID（视为新主播）
                          const picked = myStreamers.find((s) => s.nickname === v);
                          if (!picked) setSphId('');
                        }}
                        onPick={handlePickStreamer}
                        myStreamers={myStreamers}
                        hasAllAccess={hasAllAccess}
                        onSearch={(kw) => setStreamerKeyword(kw)}
                        bannedSphSet={bannedSphSet}
                        bannedNameSet={bannedNameSet}
                        placeholder="输入主播昵称搜索或手输"
                      />
                      {streamerSearchError && hasAllAccess && (
                        <p className="text-xs text-destructive">
                          主播搜索失败，下拉结果不全；可直接手输或修改关键字重试
                        </p>
                      )}
                    </div>
                    <div className="space-y-1.5">
                      <Label>主播 SphID</Label>
                      <Input
                        value={sphId}
                        onChange={(e) => setSphId(e.target.value)}
                        placeholder="选择主播后自动填充"
                      />
                    </div>
                  </div>

                  {pickedBan && (
                    <div className="rounded-lg border border-destructive/40 bg-destructive/10 p-3.5 text-xs text-destructive flex items-start gap-2.5 max-w-3xl">
                      <AlertTriangle className="size-4 shrink-0 mt-0.5" />
                      <div>
                        <div className="font-semibold text-sm">
                          该主播当前预约受限（{pickedBan.banType === 'monthly_auto' ? '月阶梯封禁' : '全站封禁'}）
                        </div>
                        <div className="mt-1 text-xs leading-relaxed text-foreground/90">
                          原因：{pickedBan.banReason}；
                          {pickedBan.banType === 'monthly_auto'
                            ? `预计 ${pickedBan.autoUnbanDate} 自动恢复，提前解除请联系管理员。`
                            : '需联系管理员在后台解除限制。'}
                        </div>
                      </div>
                    </div>
                  )}

                  <p className="text-xs text-muted-foreground">
                    运营：{operator || '自动获取'}
                  </p>
                </>
              )}

              {bookingType === 'trial' && (
                <div className="space-y-1.5 max-w-sm">
                  <Label>主播昵称</Label>
                  <Input
                    value={nickname}
                    onChange={(e) => setNickname(e.target.value)}
                    placeholder="填写新人主播昵称"
                  />
                </div>
              )}

              {bookingType === 'debug' && (
                <div className="space-y-3">
                  <div className="space-y-1.5 max-w-2xl">
                    <Label>已存在主播</Label>
                    <StreamerCombobox
                      value={nickname}
                      onNicknameChange={(v) => {
                        setNickname(v);
                        const picked = myStreamers.find((s) => s.nickname === v);
                        if (!picked) setSphId('');
                      }}
                      onPick={handlePickStreamer}
                      myStreamers={myStreamers}
                      hasAllAccess={hasAllAccess}
                      onSearch={(kw) => setStreamerKeyword(kw)}
                      placeholder="输入昵称搜索选择，或手输"
                    />
                  </div>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4 max-w-2xl">
                    <div className="space-y-1.5">
                      <Label>主播昵称</Label>
                      <Input
                        value={nickname}
                        onChange={(e) => setNickname(e.target.value)}
                        placeholder="选择主播后自动填充"
                      />
                    </div>
                    <div className="space-y-1.5">
                      <Label>主播 SphID</Label>
                      <Input
                        value={sphId}
                        onChange={(e) => setSphId(e.target.value)}
                        placeholder="选择主播后自动填充"
                      />
                    </div>
                  </div>
                </div>
              )}

              <div className="flex items-center justify-end gap-3 pt-2 border-t border-border">
                {selectedHours.size === 0 && (
                  <span className="text-xs text-muted-foreground">请选择至少一个时段</span>
                )}
                {dates.length === 0 && (
                  <span className="text-xs text-muted-foreground">请至少选择一个日期</span>
                )}
                <Button
                  onClick={() => setStep(2)}
                  disabled={!canSubmit}
                >
                  下一步：妆造联动
                  <ChevronRight className="size-4" />
                </Button>
              </div>
            </div>
          </div>
        </>
      )}

      {step === 2 && (
        <div className="space-y-6">
          {!canPairMakeup ? (
            /* 不适用联动：说明原因，直接进入核对 */
            <div className="rounded-lg border border-border bg-muted/30 p-4 space-y-2">
              <p className="text-sm font-semibold text-foreground">本次预约不适用妆造联动</p>
              <p className="text-xs text-muted-foreground leading-relaxed">
                {!canPairMakeupBySettings
                  ? loadedSettings
                    ? '管理员已关闭妆造预约'
                    : '系统设置尚未成功加载'
                  : (pairEligibility.reason ?? '当前条件不支持联动妆造')}
                。
                {canPairMakeupBySettings && '提交后仍可到「妆造预约」页单独预约妆造档位。'}
              </p>
            </div>
          ) : (
            <>
              <div className="flex items-center gap-3 rounded-lg border border-border px-4 py-3">
                <Checkbox
                  id="need-makeup"
                  checked={needMakeup}
                  onCheckedChange={(v) => setNeedMakeup(v === true)}
                />
                <Label htmlFor="need-makeup" className="cursor-pointer text-sm font-medium">
                  同时预约妆造档位（与直播一起提交，任一失败自动取消）
                </Label>
              </div>

              {needMakeup && (
                <div className="space-y-4">
                  {recommendedSlot > 0 && (
                    <div className="flex items-center gap-2 text-xs">
                      <Clock className="size-3.5 text-tone-attention-600" />
                      <span className="text-muted-foreground">
                        按 {intervals[0]?.startHour}:00 开播时间推荐：
                      </span>
                      <span className="px-2 py-0.5 rounded bg-tone-attention-50/90 text-tone-attention-950 border border-tone-attention-200/80 font-semibold">
                        {getMakeupSlotName(recommendedSlot)}
                      </span>
                    </div>
                  )}

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4 max-w-3xl">
                    <div className="space-y-2">
                      <Label>化妆间</Label>
                      <Select
                        value={makeupRoomId}
                        onValueChange={(v) => {
                          setMakeupRoomId(v);
                        }}
                      >
                        <SelectTrigger className="w-full">
                          <SelectValue placeholder="选择化妆间" />
                        </SelectTrigger>
                        <SelectContent>
                          {makeupRooms.map((r) => (
                            <SelectItem key={r.id} value={r.id}>
                              {r.name}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                    <div className="space-y-2">
                      <Label>妆造师</Label>
                      <Select value={artistName} onValueChange={setArtistName}>
                        <SelectTrigger className="w-full">
                          <SelectValue placeholder="选择妆造师" />
                        </SelectTrigger>
                        <SelectContent>
                          {MAKEUP_ARTIST_OPTIONS.map((a) => {
                            const locked = makeupSlotIndex > 0 && isArtistLocked(a, makeupSlotIndex);
                            return (
                              <SelectItem key={a} value={a}>
                                {a}{locked ? ' (该档已调休)' : ''}
                              </SelectItem>
                            );
                          })}
                        </SelectContent>
                      </Select>
                    </div>
                  </div>

                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <Label>档位（{pairDate} · {makeupRoomName || '未选化妆间'}）</Label>
                      {makeupLoading && (
                        <span className="text-xs text-muted-foreground inline-flex items-center gap-1">
                          <Loader2 className="size-3.5 animate-spin" /> 加载档位状态…
                        </span>
                      )}
                    </div>
                    {makeupLoading || !makeupSlotError ? (
                      <MakeupSlotPickerGrid
                        loading={makeupLoading}
                        columnsClassName="grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2"
                        onSelect={setMakeupSlotIndex}
                        slots={MAKEUP_SLOTS.map((slot): MakeupSlotItemState => {
                          const occupant = slotOccupant(slot.index);
                          const mnt = slotMaintenance(slot.index);
                          const outOfWindow = isSlotOutOfWindow(slot.index);
                          const disabled = isMakeupSlotUnavailable(slot.index);
                          return {
                            slotIndex: slot.index,
                            slotName: slot.name,
                            selected: makeupSlotIndex === slot.index,
                            disabled,
                            recommended: slot.index === recommendedSlot,
                            outOfWindow,
                            availableLabel: '空闲可选',
                            title:
                              outOfWindow && intervals.length === 1
                                ? `妆造档位需在开播时间（${intervals[0].startHour}:00）前 2 小时内`
                                : mnt
                                  ? `${mnt.roomName} ${formatMaintenanceRange(mnt.startMinute, mnt.endMinute)} ${MAINTENANCE_TYPE_LABELS[mnt.maintenanceType]}：${mnt.reason}`
                                  : undefined,
                            occupant: occupant
                              ? {
                                  summary: `已约 · ${occupant.associatedStreamer || occupant.artistName}`,
                                }
                              : undefined,
                            maintenance: mnt
                              ? {
                                  label: MAINTENANCE_TYPE_LABELS[mnt.maintenanceType],
                                }
                              : undefined,
                          };
                        })}
                      />
                    ) : (
                      <ErrorState
                        title="档位占用状态加载失败"
                        description="无法确认哪些档位已被预约——为避免撞档，已暂停档位选择。"
                        onRetry={reloadMakeupOccupancy}
                      />
                    )}
                  </div>

                  {allMakeupSlotsUnavailable && (
                    <div className="rounded-md border border-tone-attention-200/80 bg-tone-attention-50/70 p-3 space-y-2">
                      <p className="text-xs font-semibold text-tone-attention-950 inline-flex items-center gap-1.5">
                        <AlertTriangle className="size-3.5" />
                        当前化妆间在开播窗口内没有可用档位
                      </p>
                      <p className="text-xs text-tone-attention-900/90 leading-relaxed">
                        5 个档位均不可用，请切换化妆间，或跳过妆造、只约直播间：
                      </p>
                      <div className="flex flex-wrap gap-2">
                        {alternativeMakeupRoom && (
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => setMakeupRoomId(alternativeMakeupRoom.id)}
                          >
                            切换至 {alternativeMakeupRoom.name}
                          </Button>
                        )}
                        <Button size="sm" variant="outline" onClick={() => setNeedMakeup(false)}>
                          跳过妆造，仅预约直播间
                        </Button>
                      </div>
                    </div>
                  )}

                  {selectedSlotOccupied && (
                    <p className="text-xs text-destructive">
                      所选档位已被占用，请更换档位或化妆间。
                    </p>
                  )}
                  {selectedSlotMaintenance && (
                    <p className="text-xs text-destructive">
                      所选档位与维保重叠（{MAINTENANCE_TYPE_LABELS[selectedSlotMaintenance.maintenanceType]}：
                      {selectedSlotMaintenance.reason}），请更换档位或化妆间。
                    </p>
                  )}
                  {selectedSlotOutOfWindow && (
                    <p className="text-xs text-destructive">
                      所选档位不在开播前 2 小时窗口内，请选择推荐档位
                      {allowedSlotIndexes.length > 0 ? `（可选：${allowedSlotIndexes.map((i) => getMakeupSlotName(i)).join('、')}）` : ''}。
                    </p>
                  )}
                </div>
              )}
            </>
          )}

          <div className="flex items-center justify-between pt-2 border-t border-border">
            <Button variant="outline" onClick={() => setStep(1)}>
              <ChevronLeft className="size-4" /> 上一步
            </Button>
            <Button
              onClick={() => setStep(3)}
              disabled={!step2MakeupReady}
            >
              下一步：核对提交
              <ChevronRight className="size-4" />
            </Button>
          </div>
        </div>
      )}

      {step === 3 && (
        <BookingCard
          roomName={roomName}
          dates={dates}
          intervals={intervals}
          bookingType={bookingType}
          nickname={nickname}
          operator={operator}
          currentUserName={currentUserName}
          useCombinedSubmit={useCombinedSubmit}
          makeupRoomName={makeupRoomName}
          pairDate={pairDate}
          makeupSlotIndex={makeupSlotIndex}
          artistName={artistName}
          canPairMakeup={canPairMakeup}
          pairEligibility={pairEligibility}
          submitting={submitting}
          previewing={previewing}
          canPreview={canPreview}
          canSubmit={canSubmit}
          totalSelectedHours={totalSelectedHours}
          onBack={() => setStep(2)}
          onSubmit={handleSubmit}
          onPreview={handlePreview}
        />
      )}

      {/* 预约规则提醒（#1+#11）：提交前弹窗，可关闭 */}
      {rulesDialog}
    </div>
  );
};

export default CreateBookingTab;
