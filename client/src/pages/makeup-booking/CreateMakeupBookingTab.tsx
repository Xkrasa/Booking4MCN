import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FC,
} from 'react';
import { useLocation } from 'react-router-dom';
import dayjs from 'dayjs';
import { toast } from 'sonner';
import { Eye, Info, Send } from 'lucide-react';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@client/src/components/ui/popover';
import { Button } from '@client/src/components/ui/button';
import { Input } from '@client/src/components/ui/input';
import { Label } from '@client/src/components/ui/label';
import { FieldChip } from '@/components/business-ui/field-chip';
import { HintTooltip } from '@/components/hint-tooltip';
import { MakeupAttendanceChip } from '@/components/schedule/MakeupAttendanceChip';
import {
  MakeupSlotPickerGrid,
  type MakeupSlotItemState,
} from '@/components/schedule/MakeupSlotPickerGrid';
import { ErrorState } from '@client/src/components/states';
import { StreamerCombobox } from '@client/src/components/streamer-combobox';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@client/src/components/ui/select';
import {
  createMakeupBooking,
  checkMakeupTrialBooking,
  checkMakeupLiveBooking,
} from '@client/src/api/makeup-booking';
import {
  useCreateMakeupBooking,
  useMaintenanceBlocks,
  useMakeupBookings,
  useMakeupRooms,
} from '@/api/booking-queries';
import { getMyExternalStreamers } from '@client/src/api/live-booking';
import { useCurrentUserProfile } from '@/hooks/use-auth-session';
import { useMyRoles } from '@/hooks/use-user-profile';
import { useCanPreviewAsOperator } from '@/hooks/use-can-preview-as-operator';
import { useSystemSettings } from '@/hooks/use-system-settings';
import { useBookingSubmission } from '@/hooks/use-booking-submission';
import {
  MAKEUP_SLOTS,
  MAKEUP_BOOKING_TYPE_LABELS,
  MAKEUP_ARTIST_OPTIONS,
  MAKEUP_SLOT_MINUTES,
  allowedMakeupSlotsForLiveStarts,
  formatLiveStartHours,
  formatMakeupSlotWindowMessage,
  getMakeupSlotName,
  isMakeupSlotStarted,
} from '@shared/makeup-booking';
import {
  MAINTENANCE_TYPE_LABELS,
  formatMaintenanceRange,
  type MaintenanceBlock,
} from '@shared/room-maintenance';
import {
  findMakeupMaintenance,
  isArtistLockedByMaintenance,
} from '@shared/booking-grid';
import type {
  MakeupBookingSlotItem,
  MakeupBookingType,
  CreateMakeupBookingBody,
} from '@shared/makeup-booking';
import {
  getBeijingDateStr,
  getNextWeekMonday,
  getCurrentWeekMonday,
} from '@shared/booking-window';
import {
  DEFAULT_SYSTEM_SETTINGS,
  isDateBookableBySettings,
} from '@shared/system-settings';
import { extractApiErrorMessage } from '@/lib/api-error';
import { notifyActionSuccess } from '@/lib/toast-feedback';
import { cn } from '@client/src/lib/utils';
import {
  getBookingWeekMondays,
  getBookingWeekLabel,
} from '@/pages/streamer-booking/components/DateRangePicker';
import { SCHEDULE_WEEKDAYS as WEEKDAY_LABELS } from '@shared/schedule-board';

const CreateMakeupBookingTab: FC = () => {
  const location = useLocation();
  const presetState = location.state as
    | {
        presetDate?: string;
        presetStreamer?: string;
        presetSphId?: string;
        presetSlotIndex?: number;
        presetOperator?: string;
        presetBookingType?: MakeupBookingType;
      }
    | undefined;

  const roomsQuery = useMakeupRooms();
  const rooms = roomsQuery.data ?? [];
  // 化妆间只有一个，自动使用第一个，无需选择
  const roomId = rooms[0]?.id ?? '';
  // 日期选择三阶段（与直播间一致）：weeks=选周，weekdays=选周几
  const [dateStep, setDateStep] = useState<'weeks' | 'weekdays'>('weeks');
  const [selectedWeek, setSelectedWeek] = useState<dayjs.Dayjs | null>(null);
  const [datePopoverOpen, setDatePopoverOpen] = useState(false);
  const [date, setDate] = useState(
    presetState?.presetDate ?? dayjs().format('YYYY-MM-DD'),
  );
  const bookingsQuery = useMakeupBookings(date, roomId);
  const bookings = bookingsQuery.data ?? [];
  const loading = bookingsQuery.isPending && Boolean(date && roomId);
  // 档位占用加载失败置位：占用状态未知时不能把档位渲染成可约（票 06，同直播向导口径）
  const bookingsError = bookingsQuery.isError;
  // 当日化妆间维保块（档位与维保时段重叠则不可预约；失败不阻塞主流程，后端提交时仍有最终校验）
  const maintenanceQuery = useMaintenanceBlocks(date);
  const maintenanceBlocks = useMemo(
    () =>
      (maintenanceQuery.data ?? []).filter(
        (b) => b.roomType === 'makeup' || b.roomType === 'artist',
      ),
    [maintenanceQuery.data],
  );
  const createMakeupMutation = useCreateMakeupBooking();
  const [selectedSlot, setSelectedSlot] = useState<number | null>(
    presetState?.presetSlotIndex ?? null,
  );
  const [artistName, setArtistName] = useState(MAKEUP_ARTIST_OPTIONS[0] ?? '');
  // 妆造预约分类：streamer=主播预约(默认) | trial=新人预约 | short_video=短视频预约
  const [bookingType, setBookingType] = useState<MakeupBookingType>(
    presetState?.presetBookingType ?? 'streamer',
  );
  const [sphId, setSphId] = useState(
    presetState?.presetBookingType === 'streamer'
      ? (presetState?.presetSphId ?? '')
      : '',
  );
  const [nickname, setNickname] = useState(presetState?.presetStreamer ?? '');
  const [operatorName, setOperatorName] = useState(
    presetState?.presetOperator ?? '',
  );
  // 名下主播（外部数据源 dim_anchor，按当前运营过滤）
  const [myStreamers, setMyStreamers] = useState<
    Array<{ nickname: string; sphId: string }>
  >([]);
  // 全量权限（管理员）：搜索模式，避免一次拉取 2 万+ 主播导致卡顿
  const [hasAllAccess, setHasAllAccess] = useState(false);
  const [streamerKeyword, setStreamerKeyword] = useState('');
  // 当日全部场次的开播小时（streamer/trial 预检获得，用于妆造档位「开播前 2 小时」窗口校验；short_video 不限）
  const [liveStartHours, setLiveStartHours] = useState<number[]>([]);
  /** 场次校验（trial-check/live-check）失败标记：影响档位窗口提示的可信度，需可见（评审修复） */
  const [liveStartCheckError, setLiveStartCheckError] = useState(false);
  // 当前登录用户飞书姓名（自动填运营，不再手输）
  const userProfile = useCurrentUserProfile();
  const currentUserName = userProfile?.name ?? '';
  const { roles } = useMyRoles();
  const isMakeupArtistUser =
    roles.includes('makeup_artist') && !roles.includes('admin');
  // 管理员（#管理员权限）：预约窗口与「档位已过」豁免，用于补录历史场次
  const isAdminUser = roles.includes('admin');
  const canPreview = useCanPreviewAsOperator();
  const { settings } = useSystemSettings();
  const isRollingWindow = settings.bookingWindowMode === 'rolling_days';
  const isDateBookable = useCallback(
    (dateStr: string) =>
      isAdminUser ||
      isDateBookableBySettings(dateStr, {
        ...DEFAULT_SYSTEM_SETTINGS,
        ...settings,
      }),
    [isAdminUser, settings],
  );

  // 竞态守卫：搜索关键字切换时仅保留最新一次请求的结果
  const searchIdRef = useRef(0);

  // 候选周列表：rolling 按窗口末日补全所覆盖的自然周；周规则仅追加已开放的下一周。
  // 管理员再追加最近 12 周（补录历史场次用），由近及远排在后面——默认视图不变。
  const weekOptions: dayjs.Dayjs[] = useMemo(
    () =>
      (
        getBookingWeekMondays(settings, isAdminUser) ??
        [
          getCurrentWeekMonday(),
          ...(isDateBookableBySettings(getNextWeekMonday(), {
            ...DEFAULT_SYSTEM_SETTINGS,
            ...settings,
          })
            ? [getNextWeekMonday()]
            : []),
        ]
      ).map((monday) => dayjs(monday).startOf('day')),
    [isRollingWindow, settings, isAdminUser],
  );

  useEffect(() => {
    if (roomsQuery.error) {
      toast.error(
        extractApiErrorMessage(roomsQuery.error, '化妆间列表加载失败'),
      );
    }
  }, [roomsQuery.error]);

  useEffect(() => {
    if (bookingsQuery.error) {
      toast.error(
        extractApiErrorMessage(bookingsQuery.error, '档位状态加载失败'),
      );
    }
  }, [bookingsQuery.error]);

  useEffect(() => {
    let cancelled = false;
    getMyExternalStreamers()
      .then((my) => {
        if (cancelled) return;
        setMyStreamers(my.items ?? []);
        setHasAllAccess(!!my.hasAllAccess);
      })
      .catch(() => {
        if (cancelled) return;
        setMyStreamers([]);
        setHasAllAccess(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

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
        })
        .catch(() => {
          if (searchIdRef.current !== requestId) return;
          setMyStreamers([]);
        });
    }, 300);
    return () => clearTimeout(timer);
  }, [streamerKeyword, hasAllAccess]);

  // 运营姓名自动填当前登录用户飞书姓名（未指定 preset 时）
  useEffect(() => {
    if (currentUserName && !presetState?.presetOperator) {
      setOperatorName(currentUserName);
    }
  }, [currentUserName, presetState]);

  // 监听 presetState 变化并提示
  useEffect(() => {
    if (presetState?.presetStreamer) {
      toast.info(`已带入 ${presetState.presetStreamer} 的直播排班与推荐档位`, {
        id: 'makeup-preset-banner',
      });
    }
  }, [presetState]);

  // 档位维保判定：该化妆间当日维保块与档位分钟区间重叠即不可约
  const slotMaintenance = useCallback(
    (slotIndex: number): MaintenanceBlock | undefined => {
      const range = MAKEUP_SLOT_MINUTES[slotIndex];
      if (!range) return undefined;
      if (roomId) {
        return findMakeupMaintenance(
          maintenanceBlocks,
          roomId,
          range.start,
          range.end,
        );
      }
      return maintenanceBlocks.find(
        (b) =>
          b.roomType === 'makeup' &&
          b.startMinute < range.end &&
          b.endMinute > range.start,
      );
    },
    [maintenanceBlocks, roomId],
  );

  // 化妆师锁定判定：所选化妆师在该档位是否调休
  const isArtistLocked = useCallback(
    (artist: string, slotIdx: number): boolean => {
      const range = MAKEUP_SLOT_MINUTES[slotIdx];
      if (!range) return false;
      return isArtistLockedByMaintenance(
        maintenanceBlocks,
        artist,
        range.start,
        range.end,
      );
    },
    [maintenanceBlocks],
  );

  // 已选档位进入维保期或时段已开始时自动取消选择（与服务端同规则；
  // 管理员补录历史场次时，「已过」不自动取消已选档位）
  useEffect(() => {
    if (selectedSlot === null) return;
    if (slotMaintenance(selectedSlot)) {
      setSelectedSlot(null);
      return;
    }
    if (!isAdminUser && isMakeupSlotStarted(date, selectedSlot))
      setSelectedSlot(null);
  }, [slotMaintenance, selectedSlot, date, isAdminUser]);

  const bookedMap = new Map<number, MakeupBookingSlotItem>();
  for (const b of bookings) bookedMap.set(b.slotIndex, b);

  // 阶段一：选择周
  const selectWeek = (weekStart: dayjs.Dayjs) => {
    setSelectedWeek(weekStart);
    setDateStep('weekdays');
  };

  // 阶段二：选择该周内的具体某一天
  const selectDate = (d: dayjs.Dayjs) => {
    const dateStr = d.format('YYYY-MM-DD');
    if (!isDateBookable(dateStr)) return;
    setDate(dateStr);
    setDatePopoverOpen(false);
  };

  // 回到选周阶段
  const backToWeeks = () => {
    setDateStep('weeks');
  };

  // 当前周内可选日期（周一至周日）
  const weekDays = useMemo(() => {
    if (!selectedWeek) return [] as dayjs.Dayjs[];
    return Array.from({ length: 7 }, (_, i) => selectedWeek.add(i, 'day'));
  }, [selectedWeek]);

  // 预检当日全部场次的开播小时：档位需落在**任一场**开播前 2 小时窗口内（与后端同规则）
  useEffect(() => {
    const finalSphId = sphId.trim();
    const finalNickname = nickname.trim();
    const bookingTypeForCheck = bookingType ?? 'streamer';
    if (
      bookingTypeForCheck === 'short_video' ||
      !date ||
      (!finalSphId && !finalNickname)
    ) {
      setLiveStartHours([]);
      setLiveStartCheckError(false);
      return;
    }
    let cancelled = false;
    setLiveStartCheckError(false);
    const applyStartHours = (hours: number[] | null | undefined) => {
      if (!cancelled) setLiveStartHours(Array.isArray(hours) ? hours : []);
    };
    // 场次校验失败可见化：静默置空会让用户以为「没有限制」/「不可约」，实际由后端兜底拦截（评审修复）
    if (bookingTypeForCheck === 'trial') {
      checkMakeupTrialBooking(date, finalNickname)
        .then((check) =>
          applyStartHours(check.hasTrial ? check.trialStartHours : []),
        )
        .catch(() => {
          applyStartHours([]);
          if (!cancelled) setLiveStartCheckError(true);
        });
    } else {
      checkMakeupLiveBooking(date, finalSphId, finalNickname)
        .then((check) =>
          applyStartHours(check.hasLive ? check.liveStartHours : []),
        )
        .catch(() => {
          applyStartHours([]);
          if (!cancelled) setLiveStartCheckError(true);
        });
    }
    return () => {
      cancelled = true;
    };
  }, [bookingType, date, sphId, nickname]);

  // 任一场开播前 2 小时窗口内可选档位（当日多场取并集）；未获取到场次时暂不限制（后端兜底校验）。
  // 管理员补录：不做窗口限制（后端同口径豁免），否则历史场次会被前端禁选。
  const allowedSlotIndexes = useMemo(
    () =>
      isAdminUser
        ? []
        : allowedMakeupSlotsForLiveStarts(
            liveStartHours.map((hour) => hour * 60),
          ),
    [liveStartHours, isAdminUser],
  );

  /**
   * 校验并组装妆造预约请求体。preview=true 为「以运营身份预演」：
   * 跳过前端「已过」与试播/直播预检拦截，由后端按普通运营跑完整校验链。
   */
  const prepareMakeupPayload = async (
    preview: boolean,
  ): Promise<CreateMakeupBookingBody | null> => {
    if (selectedSlot === null) {
      toast.error(preview ? '请选择一个档位' : '请选择一个可约档位');
      return null;
    }
    const maintenance = slotMaintenance(selectedSlot);
    if (maintenance) {
      toast.error(
        `该档位处于维保中（${MAINTENANCE_TYPE_LABELS[maintenance.maintenanceType]} ${formatMaintenanceRange(
          maintenance.startMinute,
          maintenance.endMinute,
        )}），请选择其他档位`,
      );
      return null;
    }
    // 管理员正常提交豁免「已过」；预演时也不在此拦——那正是要交给后端暴露的拦截点
    if (!isAdminUser && !preview && isMakeupSlotStarted(date, selectedSlot)) {
      toast.error('该档位时段已过，不可预约');
      return null;
    }
    if (!artistName.trim()) {
      toast.error('请填写妆造师姓名');
      return null;
    }
    if (isArtistLocked(artistName, selectedSlot)) {
      toast.error(`${artistName} 在所选档位处于调休/暂停状态，请更换妆造师`);
      return null;
    }
    const finalNickname = nickname.trim();
    const finalSphId = sphId.trim();
    if (!finalSphId && !finalNickname) {
      toast.error('请填写主播姓名或选择名下主播');
      return null;
    }
    // 新人/短视频预约仅需主播名称，无需 SphID
    const finalBookingType = bookingType ?? 'streamer';
    if (finalBookingType === 'streamer' && !finalSphId && !finalNickname) {
      toast.error('主播预约请填写主播姓名或选择名下主播');
      return null;
    }
    if (finalBookingType !== 'streamer' && !finalNickname) {
      toast.error('请填写主播名称');
      return null;
    }
    // 新人试妆 / 主播妆造预检：当天须先有对应类型的直播排班；同时按各场窗口的并集校验档位。
    // 管理员正常提交豁免；预演不豁免——那正是预演要暴露的拦截点。
    if (
      !preview &&
      !isAdminUser &&
      (finalBookingType === 'trial' || finalBookingType === 'streamer')
    ) {
      const isTrial = finalBookingType === 'trial';
      try {
        let hasLiveSchedule = false;
        let startHours: number[] = [];
        let missingMessage = '';
        if (isTrial) {
          const check = await checkMakeupTrialBooking(date, finalNickname);
          hasLiveSchedule = check.hasTrial;
          startHours = check.trialStartHours;
          missingMessage =
            '新人试妆前需先预约当天直播间试播，请先在直播间预约中添加试播排班';
        } else {
          const check = await checkMakeupLiveBooking(
            date,
            finalSphId,
            finalNickname,
          );
          hasLiveSchedule = check.hasLive;
          startHours = check.liveStartHours;
          missingMessage =
            check.message ||
            '该主播当天还没有直播间预约，请先预约直播间后再预约妆造师';
        }
        if (!hasLiveSchedule) {
          toast.error(missingMessage);
          return null;
        }
        if (startHours.length > 0) {
          setLiveStartHours(startHours);
          const allowed = allowedMakeupSlotsForLiveStarts(
            startHours.map((hour) => hour * 60),
          );
          if (!allowed.includes(selectedSlot)) {
            toast.error(
              formatMakeupSlotWindowMessage(
                startHours,
                allowed,
                isTrial ? { isTrial: true } : undefined,
              ),
            );
            return null;
          }
        }
      } catch {
        // 预检失败不阻塞，交给后端最终校验
      }
    }
    const finalOperator = currentUserName || operatorName || '运营';
    return {
      roomId,
      bookingDate: date,
      slotIndex: selectedSlot,
      artistName: artistName.trim(),
      associatedSphId: finalBookingType === 'streamer' ? finalSphId : '',
      associatedNickname: finalNickname || undefined,
      operatorName: finalOperator,
      bookingType: finalBookingType,
    };
  };

  const { submitting, previewing, handleSubmit, handlePreview, rulesDialog } =
    useBookingSubmission({
      domain: 'makeup',
      prepareSubmit: () => prepareMakeupPayload(false),
      submit: (body) => createMakeupMutation.mutateAsync(body),
      onSubmitSuccess: (res) => {
        if (res.status === 'replaced') {
          notifyActionSuccess(
            `${res.message}（保留方：${res.winnerStreamer ?? ''} ${res.winnerScore ?? ''}分）`,
            '预约已被更高评分主播替换',
            { id: 'makeup-submit' },
          );
        } else {
          notifyActionSuccess(res.message, '妆造预约已提交', {
            id: 'makeup-submit',
          });
        }
        setSphId('');
        setNickname('');
        setSelectedSlot(null);
      },
      preparePreview: () => prepareMakeupPayload(true),
      preview: (body) => createMakeupBooking({ ...body, preview: true }),
    });

  const selectedSlotName = MAKEUP_SLOTS.find(
    (s) => s.index === selectedSlot,
  )?.name;

  return (
    <div className="space-y-8">
      {isMakeupArtistUser && (
        <div className="rounded-lg border border-tone-attention-200 bg-tone-attention-50/80 p-3.5 text-xs text-tone-attention-950 flex items-start gap-2">
          <Info className="size-4 text-tone-attention-600 shrink-0 mt-0.5" />
          <div>
            <div className="font-bold">妆造师权限说明</div>
            <div className="mt-0.5 text-tone-attention-900">
              当前为妆造师账号，仅支持查看排班与上传反馈图；如需调整预约请联系运营或管理员。
            </div>
          </div>
        </div>
      )}

      <div className="pb-4 border-b border-border">
        <div className="space-y-1.5 max-w-sm">
          <Label>预约日期</Label>
          <Popover open={datePopoverOpen} onOpenChange={setDatePopoverOpen}>
            <PopoverTrigger asChild>
              <Button
                variant="outline"
                className="w-full justify-start font-normal"
                type="button"
              >
                {date || '选择预约日期'}
              </Button>
            </PopoverTrigger>
            <PopoverContent className="w-[320px] p-3" align="start">
              {dateStep === 'weeks' ? (
                <div className="space-y-1.5">
                  <p className="text-xs font-semibold">① 选择周</p>
                  <div className="space-y-1 max-h-64 overflow-y-auto">
                    {weekOptions.map((ws, index) => {
                      const disabled = !Array.from({ length: 7 }, (_, i) =>
                        ws.add(i, 'day').format('YYYY-MM-DD'),
                      ).some(isDateBookable);
                      return (
                        <button
                          key={ws.format('YYYY-MM-DD')}
                          type="button"
                          disabled={disabled}
                          onClick={() => selectWeek(ws)}
                          className={`w-full flex items-center justify-between rounded-md border px-3 py-2 text-xs transition-colors ${
                            disabled
                              ? 'border-border bg-muted/40 text-muted-foreground cursor-not-allowed'
                              : 'border-border hover:bg-accent/50'
                          }`}
                        >
                          <span className="font-medium">
                            {getBookingWeekLabel(ws.format('YYYY-MM-DD'), index)}
                          </span>
                          <span className="flex items-center gap-2">
                            {disabled && !isRollingWindow && (
                              <span className="text-muted-foreground">
                                周五 16:00 开放
                              </span>
                            )}
                            <span>
                              {ws.format('MM/DD')} -{' '}
                              {ws.add(6, 'day').format('MM/DD')}
                            </span>
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              ) : (
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <p className="text-xs font-semibold">② 选择日期</p>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={backToWeeks}
                      className="text-xs"
                    >
                      返回改周
                    </Button>
                  </div>
                  <div className="grid grid-cols-7 gap-1">
                    {weekDays.map((d) => {
                      const dateStr = d.format('YYYY-MM-DD');
                      const selected = dateStr === date;
                      const isToday = dateStr === getBeijingDateStr();
                      const isPast = dateStr < getBeijingDateStr();
                      const disabled = !isDateBookable(dateStr);
                      return (
                        <HintTooltip
                          key={dateStr}
                          content={
                            disabled
                              ? isPast && isAdminUser
                                ? '该日期已过（管理员可补录）'
                                : '该日期不在当前可预约范围内'
                              : undefined
                          }
                          wrapDisabled={disabled}
                        >
                          <button
                            type="button"
                            disabled={disabled}
                            onClick={() => selectDate(d)}
                            className={`flex flex-col items-center rounded-md border px-1 py-2 text-xs transition-colors ${
                              selected
                                ? 'border-primary bg-accent text-accent-foreground'
                                : disabled
                                  ? 'border-border bg-muted/40 text-muted-foreground cursor-not-allowed'
                                  : 'border-border hover:bg-accent/50'
                            }`}
                          >
                            <span className="text-xs text-muted-foreground">
                              {WEEKDAY_LABELS[d.day() === 0 ? 6 : d.day() - 1]}
                            </span>
                            <span
                              className={cn(
                                'mt-0.5 font-medium',
                                isToday && 'text-primary',
                              )}
                            >
                              {d.date()}
                            </span>
                          </button>
                        </HintTooltip>
                      );
                    })}
                  </div>
                  <p className="text-xs text-muted-foreground">
                    {selectedWeek
                      ? `${selectedWeek.format('MM/DD')} - ${selectedWeek.add(6, 'day').format('MM/DD')}`
                      : ''}
                    {isRollingWindow
                      ? `（未来 ${settings.rollingWindowDays} 天内可选）`
                      : isDateBookableBySettings(getNextWeekMonday(), {
                            ...DEFAULT_SYSTEM_SETTINGS,
                            ...settings,
                          })
                        ? '（本周及下一周可选）'
                        : '（本周可选，下一周周五 16:00 开放）'}
                  </p>
                </div>
              )}
            </PopoverContent>
          </Popover>
          <p className="text-xs text-muted-foreground">
            已选日期：<span className="font-medium text-primary">{date}</span>
          </p>
        </div>
      </div>

      <div>
        <div className="flex items-center justify-between mb-3">
          <span className="text-sm font-semibold text-foreground">
            档位状态
          </span>
          {loading && (
            <span className="text-xs text-muted-foreground">加载中…</span>
          )}
        </div>
        {liveStartHours.length > 0 && allowedSlotIndexes.length > 0 && (
          <p className="mb-2 text-xs text-muted-foreground">
            当日场次 {formatLiveStartHours(liveStartHours)}
            ，妆造仅可选择任一场开播前 2 小时内的档位（
            {allowedSlotIndexes.map((i) => getMakeupSlotName(i)).join('、')}）
          </p>
        )}
        {liveStartCheckError && (
          <p className="mb-2 text-xs text-destructive">
            当天直播场次校验失败——档位窗口提示可能不准确，提交时以后端校验为准；可修改日期重试。
          </p>
        )}
        {loading || !bookingsError ? (
          <MakeupSlotPickerGrid
            loading={loading}
            columnsClassName="grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3"
            onSelect={setSelectedSlot}
            slots={MAKEUP_SLOTS.map((slot): MakeupSlotItemState => {
              const booked = bookedMap.get(slot.index);
              const maintenance = slotMaintenance(slot.index);
              const started = isMakeupSlotStarted(date, slot.index);
              // 管理员补录：已过档位不置灰（后端对管理员豁免该限制）
              const startedBlocked = started && !isAdminUser;
              const outOfWindow =
                allowedSlotIndexes.length > 0 &&
                !allowedSlotIndexes.includes(slot.index);
              const maintenanceTitle = maintenance
                ? `${MAINTENANCE_TYPE_LABELS[maintenance.maintenanceType]}（${formatMaintenanceRange(
                    maintenance.startMinute,
                    maintenance.endMinute,
                  )}）\n原因：${maintenance.reason}${
                    maintenance.contactPerson
                      ? `\n负责人：${maintenance.contactPerson}`
                      : ''
                  }`
                : undefined;
              const detailLines: string[] = [];
              if (booked?.associatedStreamer) {
                const typeOrScore =
                  booked.bookingType && booked.bookingType !== 'streamer'
                    ? ` (${MAKEUP_BOOKING_TYPE_LABELS[booked.bookingType] ?? ''})`
                    : booked.compositeScore != null
                      ? `（${booked.compositeScore}分）`
                      : '';
                detailLines.push(
                  `主播：${booked.associatedStreamer}${typeOrScore}`,
                );
              }
              if (booked?.makeupEffect) {
                detailLines.push(`效果：${booked.makeupEffect}`);
              }
              return {
                slotIndex: slot.index,
                slotName: slot.name,
                selected: selectedSlot === slot.index,
                disabled: Boolean(maintenance) || startedBlocked || outOfWindow,
                startedBlocked,
                outOfWindow,
                availableLabel: '可约',
                title: started
                  ? isAdminUser
                    ? '该档位时段已过（管理员可补录）'
                    : '该档位时段已过，不可预约'
                  : outOfWindow && liveStartHours.length > 0
                    ? `妆造档位需落在当日任一场开播前 2 小时内（当日场次 ${formatLiveStartHours(liveStartHours)}）`
                    : maintenanceTitle,
                maintenance: maintenance
                  ? {
                      label:
                        MAINTENANCE_TYPE_LABELS[maintenance.maintenanceType],
                      rangeText: formatMaintenanceRange(
                        maintenance.startMinute,
                        maintenance.endMinute,
                      ),
                      reason: maintenance.reason,
                      contactPerson: maintenance.contactPerson ?? undefined,
                    }
                  : undefined,
                occupant: booked
                  ? {
                      summary: `妆造师：${booked.artistName}`,
                      detailLines,
                      typeChip:
                        booked.bookingType &&
                        booked.bookingType !== 'streamer' ? (
                          <FieldChip
                            family={
                              booked.bookingType === 'trial'
                                ? 'type-trial'
                                : 'type-video'
                            }
                            className="text-xs font-semibold px-1.5 py-0"
                          >
                            {MAKEUP_BOOKING_TYPE_LABELS[booked.bookingType] ??
                              ''}
                          </FieldChip>
                        ) : undefined,
                      footerBadge: booked.attendanceStatus ? (
                        <MakeupAttendanceChip
                          status={booked.attendanceStatus}
                          className="text-xs font-semibold"
                        />
                      ) : undefined,
                    }
                  : undefined,
              };
            })}
          />
        ) : (
          <ErrorState
            title="档位占用状态加载失败"
            description="无法确认哪些档位已被预约——为避免撞档，已暂停档位选择。"
            onRetry={() => void bookingsQuery.refetch()}
          />
        )}
        <p className="mt-3 text-xs text-muted-foreground">
          已约档位在创建后 1 小时内、且关联主播评分更高时可提交替换；超过 1
          小时或评分不足将被拒绝。
          斜条纹档位为房间维保中（OOO），不可预约，悬浮可查看原因与负责人。
        </p>
      </div>

      <div className="border-t border-border pt-5">
        <span className="text-sm font-semibold text-foreground mb-3 block">
          预约信息
        </span>
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {/* 妆造分类选择 */}
          <div className="space-y-1.5">
            <Label>
              妆造分类 <span className="text-primary">*</span>
            </Label>
            <Select
              value={bookingType}
              onValueChange={(v) => setBookingType(v as MakeupBookingType)}
            >
              <SelectTrigger className="w-full">
                <SelectValue placeholder="选择妆造分类" />
              </SelectTrigger>
              <SelectContent>
                {(
                  Object.keys(MAKEUP_BOOKING_TYPE_LABELS) as MakeupBookingType[]
                ).map((k) => (
                  <SelectItem key={k} value={k}>
                    {MAKEUP_BOOKING_TYPE_LABELS[k]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <p className="text-xs text-muted-foreground">
              {bookingType === 'streamer'
                ? '需当天有直播间预约'
                : bookingType === 'trial'
                  ? '需当天有直播间试播排班'
                  : '直接填写主播名称'}
            </p>
          </div>

          {/* 妆造师选择 */}
          <div className="space-y-1.5">
            <Label>妆造师</Label>
            <Select value={artistName} onValueChange={setArtistName}>
              <SelectTrigger className="w-full">
                <SelectValue placeholder="选择妆造师" />
              </SelectTrigger>
              <SelectContent>
                {MAKEUP_ARTIST_OPTIONS.map((a) => {
                  const locked =
                    selectedSlot !== null && isArtistLocked(a, selectedSlot);
                  return (
                    <SelectItem key={a} value={a}>
                      {a}
                      {locked ? ' (该档已调休)' : ''}
                    </SelectItem>
                  );
                })}
              </SelectContent>
            </Select>
          </div>

          {/* 主播姓名 */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <Label>
                主播姓名
                {bookingType === 'trial'
                  ? '（新人）'
                  : bookingType === 'short_video'
                    ? '（短视频）'
                    : ''}
                <span className="text-primary"> *</span>
              </Label>
              {bookingType === 'streamer' && myStreamers.length > 0 && (
                <span className="text-xs text-muted-foreground">
                  名下 {myStreamers.length} 位
                </span>
              )}
            </div>
            {bookingType === 'streamer' ? (
              <StreamerCombobox
                value={nickname}
                onNicknameChange={(v) => {
                  setNickname(v);
                  // 手动修改昵称后，若与选中主播不一致则清空 SphID（视为新主播试妆）
                  const picked = myStreamers.find((s) => s.nickname === v);
                  if (!picked) setSphId('');
                }}
                onPick={(n, sid) => {
                  setNickname(n);
                  setSphId(sid);
                }}
                myStreamers={myStreamers}
                hasAllAccess={hasAllAccess}
                onSearch={(kw) => setStreamerKeyword(kw)}
                placeholder="输入主播姓名或搜索选择"
              />
            ) : (
              <Input
                value={nickname}
                onChange={(e) => setNickname(e.target.value)}
                placeholder={
                  bookingType === 'trial'
                    ? '输入新人主播名称'
                    : '输入短视频主播名称'
                }
              />
            )}
          </div>

          {/* 主播 SphID（仅主播预约显示） */}
          {bookingType === 'streamer' && (
            <div className="space-y-1.5">
              <Label className="flex items-center justify-between">
                <span>主播 SphID</span>
                <span className="text-xs text-muted-foreground font-normal">
                  试妆可留空
                </span>
              </Label>
              <Input
                value={sphId}
                onChange={(e) => setSphId(e.target.value)}
                placeholder="已签约主播 SphID（选填）"
              />
            </div>
          )}
        </div>

        <div className="mt-5 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3 flex-wrap text-sm text-muted-foreground">
            {selectedSlotName ? (
              <div>
                已选档位：
                <span className="font-semibold text-primary">
                  {selectedSlotName}
                </span>
              </div>
            ) : (
              <div>请点击上方可约档位</div>
            )}
            <div className="h-3.5 w-px bg-border hidden sm:block" />
            <div className="text-xs text-muted-foreground">
              当前提交运营：
              <span className="font-medium text-foreground">
                {currentUserName || operatorName || '当前运营'}
              </span>
            </div>
          </div>
          <div className="flex items-center gap-2">
            {canPreview && (
              <HintTooltip
                content="以普通运营身份模拟校验（不会真的创建预约）：检查提交会被哪一步拦住"
                wrapDisabled={previewing || submitting}
              >
                <Button
                  variant="outline"
                  onClick={handlePreview}
                  disabled={previewing || submitting}
                >
                  <Eye className="size-4" />
                  {previewing ? '预演中…' : '以运营身份预演'}
                </Button>
              </HintTooltip>
            )}
            <Button
              onClick={handleSubmit}
              disabled={submitting || isMakeupArtistUser}
            >
              <Send className="size-4" />
              {isMakeupArtistUser
                ? '仅限运营预约'
                : submitting
                  ? '提交中…'
                  : '提交预约'}
            </Button>
          </div>
        </div>
      </div>

      {/* 预约规则提醒（#1+#11）：提交前弹窗，可关闭 */}
      {rulesDialog}
    </div>
  );
};

export default CreateMakeupBookingTab;
