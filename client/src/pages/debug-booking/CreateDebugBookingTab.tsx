import { useMemo, useState, type FC } from 'react';
import { useQuery, keepPreviousData } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Badge } from '@client/src/components/ui/badge';
import { Button } from '@client/src/components/ui/button';
import { Label } from '@client/src/components/ui/label';
import { Textarea } from '@client/src/components/ui/textarea';
import { ImageUploadSlot } from '@/components/image-upload-slot';
import { cn } from '@client/src/lib/utils';
import { DateField } from '@/components/date-field';
import { HintTooltip } from '@/components/hint-tooltip';
import { LoadingState, ErrorState } from '@/components/states';
import { StreamerCombobox } from '@/components/streamer-combobox';
import { getStreamerOptions } from '@/api/makeup-booking';
import { useDebouncedValue } from '@/hooks/use-debounced-value';
import { useImageUpload } from '@/hooks/use-image-upload';
import { useBookingSubmission } from '@/hooks/use-booking-submission';
import { useCanPreviewAsOperator } from '@/hooks/use-can-preview-as-operator';
import { useSystemSettings } from '@/hooks/use-system-settings';
import { useMyRoles } from '@/hooks/use-user-profile';
import { extractApiErrorMessage } from '@/lib/api-error';
import { notifyActionSuccess } from '@/lib/toast-feedback';
import { createDebugBooking } from '@/api/debug-booking';
import { DebugMatchPreviewBlock } from './DebugMatchPreviewBlock';
import { Eye } from 'lucide-react';
import {
  useCreateDebugBooking,
  useDebugMatchPreview,
  useDebugFeedbackHold,
  useDebugNewbie,
  useDebugSchedule,
  useMyDebugBans,
} from '@/api/booking-queries';
import { getBeijingDateStr } from '@shared/booking-window';
import {
  DEFAULT_SYSTEM_SETTINGS,
  isDateBookableBySettings,
} from '@shared/system-settings';
import {
  DEBUG_BAN_TIER_LABELS,
  DEBUG_BEFORE_IMAGE_REQUIRED_MESSAGE,
  getDebugBookingWindowRuleMessage,
  DEBUG_CATEGORIES,
  DEBUG_CATEGORY_LABELS,
  DEBUG_LIVE_ROOM_REQUIRED_MESSAGE,
  DEBUG_NEWBIE_CATEGORY,
  DEBUG_OTHER_NOTE_REQUIRED_MESSAGE,
  DEBUG_TYPE_LABELS,
  DEBUG_TYPES,
  hasRequiredOtherNote,
  type DebugCategory,
  type DebugSlotState,
  type DebugType,
} from '@shared/debug-booking';

/** 档位状态 → 展示文案与配色（已占为主、暂停为次，与档期网格的优先级一致） */
const SLOT_STATE_STYLE: Record<DebugSlotState, { label: string; className: string }> = {
  available: { label: '可约', className: 'border-border bg-card hover:border-primary' },
  booked: { label: '已占', className: 'border-tone-confirmed-200/70 bg-tone-confirmed-50/80 text-tone-confirmed-950' },
  suspended: { label: '已暂停', className: 'border-tone-attention-200/80 bg-tone-attention-50/85 text-tone-attention-900' },
  closed: { label: '休息', className: 'border-tone-neutral-200/80 bg-tone-neutral-50/80 text-tone-neutral-700' },
  past: { label: '已过', className: 'border-border bg-muted/40 text-muted-foreground' },
};

interface SelectedSlot {
  technicianId: string;
  technicianName: string;
  slotIndex: number;
  slotName: string;
}

const CreateDebugBookingTab: FC = () => {
  const { settings } = useSystemSettings();
  const bookingSettings = { ...DEFAULT_SYSTEM_SETTINGS, ...settings };
  const [bookingDate, setBookingDate] = useState(getBeijingDateStr(new Date()));
  const [selected, setSelected] = useState<SelectedSlot | null>(null);
  const [nickname, setNickname] = useState('');
  const [sphId, setSphId] = useState('');
  const [debugTypes, setDebugTypes] = useState<DebugType[]>([]);
  const [debugOtherNote, setDebugOtherNote] = useState('');
  const [category, setCategory] = useState<DebugCategory>('dance');
  const [selectedLiveBookingId, setSelectedLiveBookingId] = useState<string | null>(null);

  const schedule = useDebugSchedule(bookingDate);
  const hold = useDebugFeedbackHold();
  const bans = useMyDebugBans();

  const [searchInput, setSearchInput] = useState('');
  const streamerKeyword = useDebouncedValue(searchInput, 300);
  const rawDebouncedNickname = useDebouncedValue(nickname, 300);
  const debouncedNickname = nickname.trim() ? rawDebouncedNickname : '';
  // 下拉点选会写入 sphId，此时无需等待防抖；纯手输则走 300ms 防抖避免逐字请求风暴
  const queryNickname = sphId ? nickname : debouncedNickname;
  const nicknamePending =
    Boolean(nickname.trim()) && queryNickname.trim() !== nickname.trim();

  const streamers = useQuery({
    queryKey: ['streamer-options', streamerKeyword],
    queryFn: async () =>
      (await getStreamerOptions(streamerKeyword || undefined)).items,
    staleTime: streamerKeyword ? 0 : 5 * 60 * 1000,
    placeholderData: streamerKeyword ? keepPreviousData : undefined,
  });

  // 新人判定：决定「新人主播」人群是否可选（服务端口径 = 当日有试播排班）
  const newbie = useDebugNewbie(bookingDate, queryNickname);
  const newbieChecking = newbie.isLoading || nicknamePending;
  const isNewbie = !nicknamePending && (newbie.data?.isNewbie ?? false);

  // 匹配预览（ADR-0022）：候选直播间、线上标识，以及带上调试师后的撞档裁决。
  // 它不是门禁——只把「提交后会发生什么」提前说清楚。
  const matchPreview = useDebugMatchPreview({
    bookingDate,
    slotIndex: selected?.slotIndex ?? 0,
    sphId,
    nickname: queryNickname,
    technicianId: selected?.technicianId,
  });

  const create = useCreateDebugBooking();

  const { roles } = useMyRoles();
  // 线上调试组长（2026-10-13）：只做线上调试，约的主播未必有同时段直播间预约，
  // 资格预检与后端同口径豁免（后端 isDebugLeaderUser）
  const isDebugLeader = roles.includes('debug_leader');
  const canPreview = useCanPreviewAsOperator();

  // 调试前照片：运营在创建时提交的调试前基线（必填，服务端同样拦截）。
  // 目标是"本页草稿"而非某条预约——草稿在提交前还没有 ID，用固定标识即可；
  // 离开页面即卸载，不存在跨目标的串图面。
  const beforeImageUpload = useImageUpload({
    targetId: 'debug-booking:draft',
    errorMessage: '调试前照片上传失败',
  });
  const beforeImage = beforeImageUpload.url;

  const activeBan = bans.data?.activeBan ?? null;
  const isHeld = hold.data?.held ?? false;
  const otherNoteRequired = debugTypes.includes('other');

  /** 非新人不得选「新人主播」：请求回来后如果发现选错了，回落到舞蹈 */
  const effectiveCategory: DebugCategory =
    category === DEBUG_NEWBIE_CATEGORY && !isNewbie ? 'dance' : category;

  /**
   * 当前档期时段内的候选直播间（单一数据源：服务端 `match-preview.candidates`）。
   * 自动覆盖跨午夜场次、手输新人昵称与切换日期刷新，不在客户端重复维护时间重叠计算。
   */
  const liveCandidates = useMemo(() => {
    if (!selected || nicknamePending) return [];
    return matchPreview.data?.candidates ?? [];
  }, [selected, nicknamePending, matchPreview.data]);

  /** 本次调试实际关联的直播间：单候选自动选，多候选必须运营点选 */
  const effectiveLiveBookingId = useMemo(() => {
    if (!selected) return null;
    if (
      selectedLiveBookingId &&
      liveCandidates.some((b) => b.id === selectedLiveBookingId)
    ) {
      return selectedLiveBookingId;
    }
    return liveCandidates.length === 1 ? liveCandidates[0].id : null;
  }, [selected, selectedLiveBookingId, liveCandidates]);

  const canSubmit = useMemo(() => {
    if (!selected || !nickname.trim() || debugTypes.length === 0) return false;
    if (otherNoteRequired && !debugOtherNote.trim()) return false;
    if (!beforeImage) return false;
    // 上传未结束不得提交：否则会带着空图提交、或提交后才落地一条看不见的图
    if (beforeImageUpload.pendingCount > 0) return false;
    // 同档期多个直播间时必须明确选一个，否则调试师不知道该去哪个房间
    if (liveCandidates.length > 1 && !effectiveLiveBookingId) return false;
    return true;
  }, [
    selected,
    nickname,
    debugTypes,
    otherNoteRequired,
    debugOtherNote,
    beforeImage,
    beforeImageUpload.pendingCount,
    liveCandidates,
    effectiveLiveBookingId,
  ]);

  const handleToggleType = (type: DebugType) => {
    setDebugTypes((prev) =>
      prev.includes(type) ? prev.filter((t) => t !== type) : [...prev, type],
    );
  };

  const prepareDebugPayload = () => {
    if (!selected) {
      toast.error('请选择调试师与档期');
      return null;
    }
    if (!nickname.trim()) {
      toast.error('请填写或选择主播');
      return null;
    }
    if (debugTypes.length === 0) {
      toast.error('请至少选择一项调试类型');
      return null;
    }
    if (!hasRequiredOtherNote({ debugTypes, debugOtherNote })) {
      toast.error(DEBUG_OTHER_NOTE_REQUIRED_MESSAGE);
      return null;
    }
    if (beforeImageUpload.pendingCount > 0) {
      toast.error('调试前照片还在上传，请稍候');
      return null;
    }
    if (!beforeImage) {
      toast.error(DEBUG_BEFORE_IMAGE_REQUIRED_MESSAGE);
      return null;
    }

    // 同档期有多个直播间时必须点选一个（后端的同口径兜底见 createBooking）。
    if (liveCandidates.length > 1 && !effectiveLiveBookingId) {
      toast.error(DEBUG_LIVE_ROOM_REQUIRED_MESSAGE);
      return null;
    }

    // 匹配预览只用于表单展示，不作门禁（服务端提交时自行实时裁决），不再阻塞等待一次数仓往返。
    return {
      bookingDate,
      technicianId: selected.technicianId,
      slotIndex: selected.slotIndex,
      streamerNickname: nickname.trim(),
      streamerSphId: sphId.trim() || undefined,
      streamerCategory: effectiveCategory,
      debugTypes,
      debugOtherNote: otherNoteRequired ? debugOtherNote.trim() : undefined,
      beforeImage,
      // 调试师据此知道去哪个房间；豁免且无候选时为空
      liveBookingId: effectiveLiveBookingId ?? undefined,
    };
  };

  const { submitting, previewing, handleSubmit, handlePreview, rulesDialog } =
    useBookingSubmission({
      domain: 'debug',
      prepareSubmit: prepareDebugPayload,
      submit: (body) => create.mutateAsync(body),
      onSubmitSuccess: (res) => {
        notifyActionSuccess(res.message, '调试预约已提交', { id: 'debug-submit' });
        setSelected(null);
        setDebugTypes([]);
        setDebugOtherNote('');
        beforeImageUpload.setUrl('');
      },
      preparePreview: prepareDebugPayload,
      preview: (body) => createDebugBooking({ ...body, preview: true }),
    });

  const outOfWindow = !isDateBookableBySettings(bookingDate, bookingSettings);

  return (
    <div className="space-y-6">
      {/* 入口处的区分化提示：挂起（补传即可恢复）与封禁（爽约累计，可申诉）是两回事 */}
      {isHeld && (
        <div className="rounded-lg border border-tone-attention-200/80 bg-tone-attention-50/85 px-4 py-3 text-[13px] text-tone-attention-900">
          <span className="font-bold">反馈挂起：</span>
          {hold.data?.message}
          <span className="ml-1 text-tone-attention-800/80">
            （请先在「我的调试预约」上传反馈，提交后立即恢复预约资格）
          </span>
        </div>
      )}
      {activeBan && (
        <div className="rounded-lg border border-tone-danger-200 bg-tone-danger-50 px-4 py-3 text-[13px] text-tone-danger-900">
          <span className="font-bold">爽约封禁：</span>
          累计爽约 {activeBan.noShowCount} 次，
          {DEBUG_BAN_TIER_LABELS[activeBan.tier]}中
          {activeBan.until ? `（至 ${activeBan.until.slice(0, 10)}）` : '（永久）'}
          。
          <span className="ml-1 text-tone-danger-800/80">可在「我的调试预约」页提交申诉。</span>
        </div>
      )}

      <div className="rounded-lg border border-border bg-card p-4 space-y-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor="debug-date">调试日期</Label>
            <DateField
              id="debug-date"
              value={bookingDate}
              disabledDate={(d) => !isDateBookableBySettings(d, bookingSettings)}
              onChange={(d) => {
                setBookingDate(d);
                setSelected(null);
                setSelectedLiveBookingId(null);
              }}
            />
            {/* 窗口规则**常驻可见**：控件把窗口外日期置灰了，「想选窗口外日期」这条最常见的路径
                因此不再有任何解释 —— 而那一刻正是最需要解释的（整改工单 07）。
                命中时仍用下面那句琥珀色拒绝文案（它另有可达路径：页面跨窗口边界停留时窗口前移）。 */}
            <p className="text-xs text-muted-foreground">
              {getDebugBookingWindowRuleMessage(bookingSettings)}
            </p>
            {outOfWindow && (
              <p className="text-xs text-tone-attention-700">
                {`该日期尚未开放预约（${getDebugBookingWindowRuleMessage(bookingSettings)}）`}
              </p>
            )}
          </div>
          <div className="space-y-1.5">
            <Label>主播</Label>
            <StreamerCombobox
              value={nickname}
              onNicknameChange={(v) => {
                setNickname(v);
                // 手改昵称即视为重新选择，清掉可能残留的旧 SPH ID 与选中房间
                setSphId('');
                setSelectedLiveBookingId(null);
              }}
              onPick={(pickedNickname, pickedSphId) => {
                setNickname(pickedNickname);
                setSphId(pickedSphId);
                // 不预选第一条：同档期多场时由运营明确点选
                setSelectedLiveBookingId(null);
              }}
              myStreamers={streamers.data ?? []}
              hasAllAccess={true}
              heading={isDebugLeader ? '组内主播' : '搜索结果'}
              onSearch={(kw) => setSearchInput(kw)}
              placeholder="输入主播姓名搜索，或直接手填新人昵称"
            />
          </div>
        </div>

        {/* 本次调试的直播间：顶部发丝线分组 */}
        {nickname.trim() && (
          <div className="space-y-2 border-t border-border pt-3">
            <div className="flex items-baseline justify-between gap-2">
              <p className="text-xs font-bold text-foreground">本次调试的直播间</p>
              <p className="text-xs text-muted-foreground">
                {selected
                  ? `${bookingDate} ${selected.slotName}`
                  : '选择档期后自动匹配'}
              </p>
            </div>
            {!selected ? (
              <p className="text-xs text-muted-foreground">
                请先选择调试档期，系统会带出该时段主播所在的直播间。
              </p>
            ) : nicknamePending || matchPreview.isLoading ? (
              <p className="text-xs text-muted-foreground">
                正在匹配同时段直播间…
              </p>
            ) : matchPreview.isError ? (
              <p className="text-xs text-tone-breach-700">
                直播间匹配加载失败（提交时会由服务端复核）：
                {extractApiErrorMessage(matchPreview.error, '请稍后重试')}
              </p>
            ) : liveCandidates.length === 0 ? (
              <p className="text-xs text-muted-foreground">
                该主播在所选档期暂无同时段直播预约；可不关联直播间直接提交
              </p>
            ) : liveCandidates.length === 1 ? (
              <div className="text-xs">
                <span className="font-semibold text-foreground">
                  {liveCandidates[0].roomName}
                </span>
                <span className="ml-2 tabular-nums text-muted-foreground">
                  {liveCandidates[0].bookingDate !== bookingDate
                    ? `${liveCandidates[0].bookingDate} `
                    : ''}
                  {liveCandidates[0].startHour}:00–{liveCandidates[0].endHour}:00
                </span>
              </div>
            ) : (
              <>
                <p className="text-xs text-muted-foreground">
                  该档期有 {liveCandidates.length} 个直播间预约，请选择本次调试去哪一个
                </p>
                <div className="flex flex-wrap gap-2">
                  {liveCandidates.map((b) => (
                    <button
                      key={b.id}
                      type="button"
                      onClick={() => setSelectedLiveBookingId(b.id)}
                      className={cn(
                        'rounded-md border px-3 py-2 text-left text-xs transition-colors',
                        effectiveLiveBookingId === b.id
                          ? 'border-primary bg-card ring-2 ring-primary ring-offset-1'
                          : 'border-border bg-card hover:border-primary/50',
                      )}
                    >
                      <span className="block font-semibold text-foreground">{b.roomName}</span>
                      <span className="mt-0.5 block tabular-nums text-muted-foreground">
                        {b.bookingDate !== bookingDate ? `${b.bookingDate} ` : ''}
                        {b.startHour}:00–{b.endHour}:00
                      </span>
                    </button>
                  ))}
                </div>
              </>
            )}
          </div>
        )}

        {nickname.trim() && selected ? (
          <DebugMatchPreviewBlock
            preview={matchPreview}
            pending={nicknamePending}
          />
        ) : null}

        {/* 档期网格：在岗调试师 × 9 档 */}
        <div className="space-y-3">
          <Label>调试档期</Label>
          {schedule.isLoading && (
            <LoadingState variant="card" rows={2} />
          )}
          {schedule.isError && (
            <ErrorState
              onRetry={() => {
                void schedule.refetch();
              }}
            />
          )}
          {!schedule.isLoading &&
            !schedule.isError &&
            (schedule.data?.technicians ?? []).length === 0 && (
              <p className="text-sm text-muted-foreground">
                该日调试师休息（周末默认休息，管理员可加开）
              </p>
            )}
          {(schedule.data?.technicians ?? []).map((tech) => (
            <div key={tech.technicianId} className="space-y-2">
              <p className="text-[13px] font-bold leading-tight">
                {tech.technicianName}
              </p>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
                {tech.slots.map((slot) => {
                  const style = SLOT_STATE_STYLE[slot.state];
                  const active =
                    selected?.technicianId === tech.technicianId &&
                    selected.slotIndex === slot.slotIndex;
                  const disabled = slot.state !== 'available';
                  return (
                    <button
                      key={`${tech.technicianId}-${slot.slotIndex}`}
                      type="button"
                      disabled={disabled}
                      onClick={() =>
                        setSelected({
                          technicianId: tech.technicianId,
                          technicianName: tech.technicianName,
                          slotIndex: slot.slotIndex,
                          slotName: slot.slotName,
                        })
                      }
                      className={cn(
                        'rounded-md border px-2.5 py-2 text-left text-xs transition-colors',
                        style.className,
                        active && 'ring-2 ring-primary ring-offset-1',
                        disabled && 'cursor-not-allowed opacity-70',
                      )}
                    >
                      <span className="block text-xs font-semibold tabular-nums">
                        {slot.slotName}
                      </span>
                      <span className="mt-0.5 block text-xs font-medium">
                        {slot.state === 'booked' && slot.occupant
                          ? slot.occupant.streamerNickname
                          : style.label}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      </div>

      <div className="rounded-lg border border-border bg-card p-4 space-y-4">
        <div className="space-y-2">
          <Label>调试类型</Label>
          <div className="flex flex-wrap gap-2">
            {DEBUG_TYPES.map((type) => (
              <Button
                key={type}
                type="button"
                size="sm"
                variant={debugTypes.includes(type) ? 'default' : 'outline'}
                onClick={() => handleToggleType(type)}
              >
                {DEBUG_TYPE_LABELS[type]}
              </Button>
            ))}
          </div>
          {otherNoteRequired && (
            <Textarea
              value={debugOtherNote}
              onChange={(e) => setDebugOtherNote(e.target.value)}
              placeholder="选择「其他」时必须说明具体需求"
              rows={2}
            />
          )}
        </div>

        <div className="space-y-2">
          <Label>调试人群</Label>
          <div className="flex flex-wrap gap-2">
            {DEBUG_CATEGORIES.map((item) => {
              const isNewbieOption = item === DEBUG_NEWBIE_CATEGORY;
              const disabled = isNewbieOption && !isNewbie;
              // 判定未回时禁用只是"先别选"，原因必须如实说是"正在判定"，
              // 不能沿用"仅对试播新人开放"——那会把"还不知道"说成"不符合"。
              const newbieHint = newbieChecking
                ? '正在判定是否为试播新人，请稍候'
                : (newbie.data?.message ?? '「新人主播」仅对试播新人开放');
              return (
                <HintTooltip
                  key={item}
                  content={disabled ? newbieHint : undefined}
                  wrapDisabled={disabled}
                >
                  <Button
                    type="button"
                    size="sm"
                    variant={effectiveCategory === item ? 'default' : 'outline'}
                    disabled={disabled}
                    onClick={() => setCategory(item)}
                  >
                    {DEBUG_CATEGORY_LABELS[item]}
                    {isNewbieOption && isNewbie && (
                      <Badge variant="secondary" className="ml-1.5">
                        新人
                      </Badge>
                    )}
                  </Button>
                </HintTooltip>
              );
            })}
          </div>
          {nickname.trim() && !isNewbie && !newbieChecking && (
            <p className="text-xs text-muted-foreground">
              该主播当日无试播排班，「新人主播」人群不可选
            </p>
          )}
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="before-image">调试前照片（必填）</Label>
          <ImageUploadSlot
            id="before-image"
            value={beforeImage}
            uploading={beforeImageUpload.uploading}
            onPickFile={(file) => beforeImageUpload.pick(file)}
            previewAlt="调试前照片"
            helperText="点击选图，或聚焦卡槽后按 Ctrl+V 粘贴截图"
          />
        </div>

        <div className="flex items-center justify-between gap-4 pt-1">
          <p className="text-xs text-muted-foreground">
            {liveCandidates.length > 1 && !effectiveLiveBookingId
              ? DEBUG_LIVE_ROOM_REQUIRED_MESSAGE
              : (matchPreview.data?.message ??
                '选定主播与档位后自动预览匹配结果')}
          </p>
          <div className="flex items-center gap-2 shrink-0">
            {canPreview && (
              <HintTooltip
                content="以普通运营身份模拟校验（不会真的创建预约）：检查提交会被哪一步拦住"
                wrapDisabled={!canSubmit || previewing || submitting}
              >
                <Button
                  type="button"
                  variant="outline"
                  onClick={handlePreview}
                  disabled={!canSubmit || previewing || submitting}
                >
                  <Eye className="size-4" />
                  {previewing ? '预演中…' : '以运营身份预演'}
                </Button>
              </HintTooltip>
            )}
            <Button
              type="button"
              onClick={handleSubmit}
              disabled={!canSubmit || submitting || outOfWindow}
            >
              {submitting ? '提交中…' : '提交预约'}
            </Button>
          </div>
        </div>
      </div>

      {/* 预约规则提醒（#1+#11）：提交前弹窗，可关闭 */}
      {rulesDialog}
    </div>
  );
};

export default CreateDebugBookingTab;
