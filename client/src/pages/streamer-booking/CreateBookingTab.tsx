import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { useLocation, useSearchParams } from 'react-router-dom';
import dayjs from 'dayjs';
import { toast } from 'sonner';
import {
  CheckCircle2,
  AlertTriangle,
  RefreshCw,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { FieldChip, type FieldChipFamily } from '@/components/business-ui/field-chip';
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
import { LiveBookingInfoForm } from './components/LiveBookingInfoForm';
import { MakeupPairingStep } from './components/MakeupPairingStep';
import { BookingSummaryAside } from './components/BookingSummaryAside';
import { useBookingSubmit } from './hooks/useBookingSubmit';
import { useBookingGrid } from './hooks/useBookingGrid';
import { useCanPreviewAsOperator } from '@/hooks/use-can-preview-as-operator';
import { useSystemSettings } from '@/hooks/use-system-settings';
import { logger } from '@/lib/logger';
import { useCurrentUserProfile } from '@/hooks/use-auth-session';
import { getMyExternalStreamers } from '@/api/live-booking';
import { getLiveBannedStreamers } from '@/api/live-attendance';
import { getMakeupBookings } from '@/api/makeup-booking';
import { useLiveRooms, useMakeupRooms, useRoomAvailability } from '@/api/booking-queries';
import type { LiveBannedStreamerItem } from '@shared/live-attendance';
import type { MakeupBookingSlotItem } from '@shared/makeup-booking';
import {
  MAKEUP_SLOTS,
  MAKEUP_SLOT_MINUTES,
  MAKEUP_ARTIST_OPTIONS,
  recommendMakeupSlotByLiveStartHour,
  allowedMakeupSlotsForLiveStart,
} from '@shared/makeup-booking';
import { canPairMakeupWithLive } from '@shared/combined-booking';
import type { RoomAvailabilityStatus } from '@shared/room-availability';
import type { MaintenanceBlock } from '@shared/room-maintenance';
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

const AVAILABILITY_BADGE_META: Record<
  RoomAvailabilityStatus,
  { label: string; family: FieldChipFamily }
> = {
  free: { label: '空闲', family: 'ok' },
  partial: { label: '部分可用', family: 'attention' },
  busy: { label: '已占', family: 'confirmed' },
  maintenance: { label: '维保', family: 'neutral' },
};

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
  const [selectedRoomTag, setSelectedRoomTag] = useState<string | null>(null);
  const [dates, setDates] = useState<Date[]>([]);
  const [nickname, setNickname] = useState('');
  const [sphId, setSphId] = useState('');
  const [operator, setOperator] = useState('');
  const [bookingType, setBookingType] = useState<BookingType>('streamer');
  const [myStreamers, setMyStreamers] = useState<Array<{ nickname: string; sphId: string }>>([]);
  const [hasAllAccess, setHasAllAccess] = useState(false);
  const [streamerKeyword, setStreamerKeyword] = useState('');
  const [bannedStreamers, setBannedStreamers] = useState<LiveBannedStreamerItem[]>([]);
  const userProfile = useCurrentUserProfile();
  const currentUserName = userProfile?.name ?? '';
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
    source: 'url' | 'alternative';
  } | null>(null);

  const [step, setStep] = useState<1 | 2 | 3>(1);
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

  useEffect(() => {
    if (currentUserName) setOperator(currentUserName);
  }, [currentUserName]);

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

  useEffect(() => {
    if (!hasAllAccess) return;
    if (!streamerKeyword.trim()) {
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
          setStreamerSearchError(true);
        });
    }, 300);
    return () => clearTimeout(timer);
  }, [streamerKeyword, hasAllAccess]);

  const previewDate = dates.length > 0 ? dates[dates.length - 1] : null;
  const previewDateStr = previewDate ? dayjs(previewDate).format('YYYY-MM-DD') : '';

  const { roles } = useMyRoles();
  const isAdminUser = roles.includes('admin');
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
    setHoursSelection,
    replaceSelectedHours,
    cellState,
  } = useBookingGrid({ roomId, previewDate, allowPastHours: isAdminUser });

  // 按已选小时反查可用房间（OPT-05 / OPT-06）
  const sortedSelectedHours = useMemo(
    () => Array.from(selectedHours).sort((a, b) => a - b),
    [selectedHours],
  );
  const roomAvailabilityQuery = useRoomAvailability(
    previewDateStr,
    sortedSelectedHours,
    Boolean(previewDateStr && sortedSelectedHours.length > 0),
  );
  const availabilityByRoomId = useMemo(
    () => new Map((roomAvailabilityQuery.data?.items ?? []).map((item) => [item.roomId, item])),
    [roomAvailabilityQuery.data],
  );
  const allRoomTags = useMemo(() => {
    const seen = new Set<string>();
    const list: string[] = [];
    for (const room of rooms) {
      for (const tag of room.tags ?? []) {
        const t = tag.trim();
        if (!t || seen.has(t)) continue;
        seen.add(t);
        list.push(t);
      }
    }
    return list;
  }, [rooms]);

  const sortedRooms = useMemo(() => {
    const items = roomAvailabilityQuery.data?.items;
    if (!items || items.length === 0) return rooms;
    const orderMap = new Map(items.map((item, idx) => [item.roomId, idx]));
    return [...rooms].sort(
      (a, b) => (orderMap.get(a.id) ?? 999) - (orderMap.get(b.id) ?? 999),
    );
  }, [rooms, roomAvailabilityQuery.data]);

  const filteredRooms = useMemo(() => {
    if (!selectedRoomTag) return sortedRooms;
    return sortedRooms.filter((r) => (r.tags ?? []).includes(selectedRoomTag));
  }, [sortedRooms, selectedRoomTag]);

  useEffect(() => {
    if (selectedRoomTag && !allRoomTags.includes(selectedRoomTag)) {
      setSelectedRoomTag(null);
      return;
    }
    if (
      selectedRoomTag &&
      filteredRooms.length > 0 &&
      !filteredRooms.some((r) => r.id === roomId) &&
      !pendingPrefillRef.current
    ) {
      setRoomId(filteredRooms[0].id);
    }
  }, [selectedRoomTag, allRoomTags, filteredRooms, roomId]);

  const alternativeRooms = useMemo(
    () =>
      (roomAvailabilityQuery.data?.items ?? [])
        .filter((item) => item.status === 'free' && item.roomId !== roomId)
        .slice(0, 2),
    [roomAvailabilityQuery.data, roomId],
  );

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
      source: 'url',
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
    const targetRoomName = rooms.find((r) => r.id === pending.roomId)?.name ?? '直播间';
    if (pending.source === 'url') {
      toast.info(
        `已预填 ${targetRoomName} · ${pending.date} ${String(pending.start).padStart(2, '0')}:00–${String(pending.end).padStart(2, '0')}:00`,
        { id: 'matrix-prefill-banner' },
      );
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
    } else {
      toast.success(`已切换至空闲直播间「${targetRoomName}」并保留所选时段`);
    }
    pendingPrefillRef.current = null;
  }, [gridStatus, roomId, previewDate, replaceSelectedHours, rooms, setSearchParams]);

  const handleSelectAlternativeRoom = useCallback(
    (nextRoomId: string) => {
      if (!previewDateStr || sortedSelectedHours.length === 0 || nextRoomId === roomId) {
        setRoomId(nextRoomId);
        return;
      }
      pendingPrefillRef.current = {
        roomId: nextRoomId,
        date: previewDateStr,
        start: sortedSelectedHours[0],
        end: sortedSelectedHours[sortedSelectedHours.length - 1] + 1,
        hours: sortedSelectedHours,
        source: 'alternative',
      };
      setRoomId(nextRoomId);
    },
    [previewDateStr, sortedSelectedHours, roomId],
  );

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
  const pairDate = dates.length === 1 ? dayjs(dates[0]).format('YYYY-MM-DD') : '';
  const allowedSlotIndexes = useMemo(
    () => (intervals.length === 1 ? allowedMakeupSlotsForLiveStart(intervals[0].startHour * 60) : []),
    [intervals],
  );
  const recommendedSlot = useMemo(() => {
    if (intervals.length !== 1) return 0;
    const base = recommendMakeupSlotByLiveStartHour(intervals[0].startHour);
    return allowedSlotIndexes.includes(base) ? base : (allowedSlotIndexes[0] ?? 0);
  }, [intervals, allowedSlotIndexes]);

  useEffect(() => {
    if (step === 2 && canPairMakeup) {
      setMakeupSlotIndex((prev) => (prev > 0 ? prev : recommendedSlot));
      if (!artistName) setArtistName(MAKEUP_ARTIST_OPTIONS[0] ?? '');
    }
  }, [step, canPairMakeup, recommendedSlot, artistName]);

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

  const useCombinedSubmit = canPairMakeup && canPairMakeupBySettings && needMakeup;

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

  const {
    submitting,
    previewing,
    handleSubmit,
    handleQuickSubmitLiveOnly,
    handlePreview,
    rulesDialog,
  } = useBookingSubmit({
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

  const isSlotOutOfWindow = (index: number) =>
    allowedSlotIndexes.length > 0 && !allowedSlotIndexes.includes(index);
  const isMakeupSlotUnavailable = (index: number) =>
    !!slotOccupant(index) || !!slotMaintenance(index) || isSlotOutOfWindow(index);

  const selectedSlotOccupied = makeupSlotIndex > 0 && !!slotOccupant(makeupSlotIndex);
  const selectedSlotMaintenance = makeupSlotIndex > 0 ? slotMaintenance(makeupSlotIndex) : undefined;
  const selectedArtistLocked =
    makeupSlotIndex > 0 && !!artistName.trim() && isArtistLocked(artistName, makeupSlotIndex);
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

      {(step === 1 || step === 2) && (
        <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_320px] gap-6 items-start">
          <div className="space-y-6 min-w-0">
            {step === 1 && (
              <>
                {allRoomTags.length > 0 && (
                  <div
                    role="group"
                    aria-label="按设备标签筛选直播间"
                    className="flex flex-wrap items-center gap-1.5"
                  >
                    <span className="text-xs font-medium text-muted-foreground mr-1">
                      设备标签：
                    </span>
                    <button
                      type="button"
                      onClick={() => setSelectedRoomTag(null)}
                      className={cn(
                        'rounded-md px-2.5 py-1 text-xs font-medium transition-colors',
                        selectedRoomTag === null
                          ? 'bg-primary text-primary-foreground'
                          : 'border border-border bg-card text-muted-foreground hover:bg-muted/40',
                      )}
                    >
                      全部
                    </button>
                    {allRoomTags.map((tag) => (
                      <button
                        key={tag}
                        type="button"
                        onClick={() =>
                          setSelectedRoomTag((prev) => (prev === tag ? null : tag))
                        }
                        className={cn(
                          'rounded-md px-2.5 py-1 text-xs font-medium transition-colors',
                          selectedRoomTag === tag
                            ? 'bg-primary text-primary-foreground'
                            : 'border border-border bg-card text-muted-foreground hover:bg-muted/40',
                        )}
                      >
                        {tag}
                      </button>
                    ))}
                  </div>
                )}

                <div className="flex flex-col md:flex-row gap-4 md:items-end border-b border-border pb-4">
                  <div className="flex-1 space-y-1.5">
                    <Label>直播间</Label>
                    <Select value={roomId} onValueChange={setRoomId}>
                      <SelectTrigger className="w-full">
                        <SelectValue placeholder="选择直播间" />
                      </SelectTrigger>
                      <SelectContent>
                        {filteredRooms.map((r) => {
                          const avail = availabilityByRoomId.get(r.id);
                          const badge = avail ? AVAILABILITY_BADGE_META[avail.status] : null;
                          const tags = r.tags ?? [];
                          return (
                            <SelectItem key={r.id} value={r.id}>
                              <span className="inline-flex items-center justify-between gap-2 w-full">
                                <span className="inline-flex items-center gap-1.5 min-w-0">
                                  <span className="truncate">
                                    {r.name}
                                    {r.floor ? ` · ${r.floor}` : ''}
                                  </span>
                                  {tags.slice(0, 2).map((tag) => (
                                    <FieldChip key={tag} family="neutral" className="py-0 text-xs">
                                      {tag}
                                    </FieldChip>
                                  ))}
                                </span>
                                {badge && (
                                  <FieldChip family={badge.family} className="ml-1 py-0 text-xs">
                                    {badge.label}
                                  </FieldChip>
                                )}
                              </span>
                            </SelectItem>
                          );
                        })}
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="flex-1 space-y-1.5">
                    <Label>预约类型</Label>
                    <Select
                      value={bookingType}
                      onValueChange={(v: string) => setBookingType(v as BookingType)}
                    >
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
                  onDragSelectHours={setHoursSelection}
                  onApplyPreset={applyPresetHours}
                  onClear={clearSelectedHours}
                />

                <LiveBookingInfoForm
                  bookingType={bookingType}
                  nickname={nickname}
                  sphId={sphId}
                  operator={operator}
                  myStreamers={myStreamers}
                  hasAllAccess={hasAllAccess}
                  streamerSearchError={streamerSearchError}
                  bannedSphSet={bannedSphSet}
                  bannedNameSet={bannedNameSet}
                  pickedBan={pickedBan}
                  selectedHoursCount={selectedHours.size}
                  datesCount={dates.length}
                  canSubmit={canSubmit}
                  onNicknameChange={(v) => {
                    setNickname(v);
                    const picked = myStreamers.find((s) => s.nickname === v);
                    if (!picked) setSphId('');
                  }}
                  onSphIdChange={setSphId}
                  onPickStreamer={handlePickStreamer}
                  onSearchStreamer={setStreamerKeyword}
                  onNextStep={() => setStep(2)}
                />
              </>
            )}

            {step === 2 && (
              <MakeupPairingStep
                canPairMakeup={canPairMakeup}
                canPairMakeupBySettings={canPairMakeupBySettings}
                loadedSettingsReady={Boolean(loadedSettings)}
                pairEligibilityReason={pairEligibility.reason}
                needMakeup={needMakeup}
                onNeedMakeupChange={setNeedMakeup}
                pairDate={pairDate}
                intervals={intervals}
                recommendedSlot={recommendedSlot}
                allowedSlotIndexes={allowedSlotIndexes}
                makeupRooms={makeupRooms}
                makeupRoomId={makeupRoomId}
                makeupRoomName={makeupRoomName}
                onMakeupRoomChange={setMakeupRoomId}
                artistName={artistName}
                onArtistNameChange={setArtistName}
                makeupSlotIndex={makeupSlotIndex}
                onMakeupSlotChange={setMakeupSlotIndex}
                makeupLoading={makeupLoading}
                makeupSlotError={makeupSlotError}
                onRetryMakeupOccupancy={reloadMakeupOccupancy}
                slotOccupant={slotOccupant}
                slotMaintenance={slotMaintenance}
                isArtistLocked={isArtistLocked}
                isSlotOutOfWindow={isSlotOutOfWindow}
                isMakeupSlotUnavailable={isMakeupSlotUnavailable}
                selectedSlotOccupied={selectedSlotOccupied}
                selectedSlotMaintenance={selectedSlotMaintenance}
                selectedSlotOutOfWindow={selectedSlotOutOfWindow}
                allMakeupSlotsUnavailable={allMakeupSlotsUnavailable}
                alternativeMakeupRoom={alternativeMakeupRoom}
                step2MakeupReady={step2MakeupReady}
                onBack={() => setStep(1)}
                onNext={() => setStep(3)}
              />
            )}
          </div>

          <BookingSummaryAside
            roomName={roomName}
            bookingType={bookingType}
            dates={dates}
            intervals={intervals}
            totalSelectedHours={totalSelectedHours}
            nickname={nickname}
            hasConflict={hasConflict}
            alternativeRooms={alternativeRooms}
            canSubmit={canSubmit}
            submitting={submitting}
            onSelectAlternativeRoom={handleSelectAlternativeRoom}
            onQuickSubmitLiveOnly={handleQuickSubmitLiveOnly}
          />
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
