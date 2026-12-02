import { useState, type FC } from 'react';
import { ChevronsUpDown, GripVertical } from 'lucide-react';
import {
  DndContext,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
} from '@dnd-kit/core';
import {
  SortableContext,
  arrayMove,
  useSortable,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable';
import { toast } from 'sonner';
import { notifyActionSuccess } from '@/lib/toast-feedback';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/components/ui/tooltip';
import { FieldChip } from '@/components/business-ui/field-chip';
import { AsyncPanelShell, EmptyState } from '@/components/states';
import {
  useDeleteResource,
  useReorderResources,
  useResourceList,
  useRoomGroupOptions,
  useSetResourceActive,
  useSetRoomGroups,
  useUpsertResource,
} from '@/api/admin-panel-queries';
import { cn } from '@/lib/utils';
import {
  parseRoomTagsInput,
  RESOURCE_DISABLE_WARNING,
  RESOURCE_KIND_LABELS,
  RESOURCE_NAME_MAX_LENGTH,
  type ResourceItem,
  type ResourceKind,
} from '@shared/resource';
import { extractApiErrorMessage } from '@/lib/api-error';

/**
 * 直播间行内最多展示的绑定组 chips 数，超出折叠为 +N。
 * （配置弹窗里始终可见全部，折叠除了保住行高不炸开，没有别的语义。）
 */
const ROOM_GROUP_CHIP_LIMIT = 2;

/**
 * 排班资源（直播间 / 化妆间）。
 *
 * 删除分两层：**零引用**（无预约、无维保记录）的房间可硬删（连带清掉其范围绑定）；
 * 有历史记录的房间只可停用（历史不可毁，服务端会拒绝硬删）。
 * 排序用拖拽（`@dnd-kit/sortable`），数组下标即新的 `sortOrder`。
 *
 * 直播间行内展示可预约范围（绑定的数仓运营组 chips）与「设置范围」入口；
 * 化妆间不做范围绑定（spec 裁定），不出现范围字段与入口。
 *
 * ⚠️ 界面必须把停用的影响说清楚：停用的房间不再出现在排班网格与下拉里，
 * 而直播/妆造域的「行 = 在岗 ∪ 有预约」尚未实现（第三期），所以**它会从历史视图上消失**。
 * 这正是 `RESOURCE_DISABLE_WARNING` 存在的理由，不要在确认弹窗里把它简化成「确认停用？」。
 */
const ResourcePanel: FC = () => {
  const resources = useResourceList();
  const upsert = useUpsertResource();
  const setActive = useSetResourceActive();
  const reorder = useReorderResources();
  const setGroups = useSetRoomGroups();
  const remove = useDeleteResource();

  const [scopeTarget, setScopeTarget] = useState<ResourceItem | null>(null);
  const [scopeDraft, setScopeDraft] = useState<string[]>([]);
  const [pendingDisable, setPendingDisable] = useState<ResourceItem | null>(null);
  const [pendingDelete, setPendingDelete] = useState<ResourceItem | null>(null);
  // 行内「重命名」：预填当前值，保存走 upsert 带 id（即更新路径）
  const [editTarget, setEditTarget] = useState<ResourceItem | null>(null);
  const [editName, setEditName] = useState('');
  const [editFloor, setEditFloor] = useState('');
  const [editTags, setEditTags] = useState('');
  const [draftName, setDraftName] = useState<Record<ResourceKind, string>>({
    live: '',
    makeup: '',
  });
  const [draftFloor, setDraftFloor] = useState('');
  const [draftTags, setDraftTags] = useState<Record<ResourceKind, string>>({
    live: '',
    makeup: '',
  });
  /** 拖拽排序乐观顺序：松手即展示目标顺序，待服务端落库刷新或失败回滚后清除 */
  const [optimisticOrder, setOptimisticOrder] = useState<
    Partial<Record<ResourceKind, string[]>>
  >({});

  const sensors = useSensors(useSensor(PointerSensor));

  const handleDragEnd = (kind: ResourceKind, list: ResourceItem[]) => async (
    event: DragEndEvent,
  ) => {
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    const from = list.findIndex((item) => item.id === active.id);
    const to = list.findIndex((item) => item.id === over.id);
    if (from < 0 || to < 0) return;

    const nextIds = arrayMove(list, from, to).map((item) => item.id);
    setOptimisticOrder((prev) => ({ ...prev, [kind]: nextIds }));
    try {
      const res = await reorder.mutateAsync({
        kind,
        orderedIds: nextIds,
      });
      notifyActionSuccess(res.message, '排序已保存', { id: `resource-order-${kind}` });
    } catch (error) {
      toast.error(extractApiErrorMessage(error, '排序保存失败'));
    } finally {
      setOptimisticOrder((prev) => {
        const next = { ...prev };
        delete next[kind];
        return next;
      });
    }
  };

  const renderList = (kind: ResourceKind, list: ResourceItem[]) => (
    <div className="space-y-2">
      <div className="flex items-center justify-between">
        <Label className="text-xs font-semibold text-foreground">
          {RESOURCE_KIND_LABELS[kind]}（{list.length}）
        </Label>
      </div>

      {list.length === 0 && <EmptyState compact title={`还没有${RESOURCE_KIND_LABELS[kind]}`} />}

      <DndContext
        sensors={sensors}
        collisionDetection={closestCenter}
        onDragEnd={handleDragEnd(kind, list)}
      >
        <SortableContext
          items={list.map((item) => item.id)}
          strategy={verticalListSortingStrategy}
        >
          {list.map((item) => (
            <SortableResourceRow
              key={item.id}
              item={item}
              onToggle={(active) => {
                if (active) {
                  void (async () => {
                    try {
                      const res = await setActive.mutateAsync({ kind, id: item.id, active: true });
                      notifyActionSuccess(res.message, '已启用', { id: `resource-active-${item.id}` });
                    } catch (error) {
                      toast.error(extractApiErrorMessage(error, '启用失败'));
                    }
                  })();
                  return;
                }
                setPendingDisable(item);
              }}
              onOpenScope={
                kind === 'live'
                  ? () => {
                      setScopeTarget(item);
                      setScopeDraft(item.roomGroups ? [...item.roomGroups] : []);
                    }
                  : undefined
              }
              onRename={() => {
                setEditTarget(item);
                setEditName(item.name);
                setEditFloor(item.floor ?? '');
                setEditTags((item.tags ?? []).join('、'));
              }}
              onDelete={() => setPendingDelete(item)}
            />
          ))}
        </SortableContext>
      </DndContext>

      <div className="flex flex-wrap items-end gap-2 pt-1">
        <div className="space-y-1.5">
          <Label className="text-xs font-medium text-muted-foreground">
            新增名称
          </Label>
          <Input
            className="h-8 w-56"
            value={draftName[kind]}
            placeholder={`新${RESOURCE_KIND_LABELS[kind]}名称`}
            onChange={(event) =>
              setDraftName((prev) => ({ ...prev, [kind]: event.target.value }))
            }
          />
        </div>
        {kind === 'live' && (
          <div className="space-y-1.5">
            <Label className="text-xs font-medium text-muted-foreground">
              楼层
            </Label>
            <Input
              className="h-8 w-24"
              value={draftFloor}
              placeholder="如 12F"
              onChange={(event) => setDraftFloor(event.target.value)}
            />
          </div>
        )}
        <div className="space-y-1.5">
          <Label className="text-xs font-medium text-muted-foreground">
            设备标签（选填）
          </Label>
          <Input
            className="h-8 w-48"
            value={draftTags[kind]}
            placeholder="如 绿幕,4K相机"
            onChange={(event) =>
              setDraftTags((prev) => ({ ...prev, [kind]: event.target.value }))
            }
          />
        </div>
        <Button
          type="button"
          size="sm"
          disabled={upsert.isPending || !draftName[kind].trim()}
          onClick={async () => {
            try {
              const parsedTags = parseRoomTagsInput(draftTags[kind]);
              const res = await upsert.mutateAsync({
                kind,
                name: draftName[kind],
                floor: kind === 'live' ? draftFloor : null,
                ...(parsedTags.length > 0 ? { tags: parsedTags } : {}),
              });
              notifyActionSuccess(res.message, '已添加资源', { id: `resource-create-${kind}` });
              setDraftName((prev) => ({ ...prev, [kind]: '' }));
              setDraftTags((prev) => ({ ...prev, [kind]: '' }));
              if (kind === 'live') setDraftFloor('');
            } catch (error) {
              toast.error(extractApiErrorMessage(error, '新增失败'));
            }
          }}
        >
          新增
        </Button>
      </div>
    </div>
  );

  const applyOptimisticOrder = (kind: ResourceKind, raw: ResourceItem[]): ResourceItem[] => {
    const ids = optimisticOrder[kind];
    if (!ids || ids.length === 0) return raw;
    const byId = new Map(raw.map((item) => [item.id, item]));
    const ordered: ResourceItem[] = [];
    for (const id of ids) {
      const hit = byId.get(id);
      if (hit) {
        ordered.push(hit);
        byId.delete(id);
      }
    }
    for (const rest of byId.values()) ordered.push(rest);
    return ordered;
  };
  const liveRooms = applyOptimisticOrder('live', resources.data?.liveRooms ?? []);
  const makeupRooms = applyOptimisticOrder('makeup', resources.data?.makeupRooms ?? []);

  const handleSaveScope = async () => {
    if (!scopeTarget) return;
    try {
      const res = await setGroups.mutateAsync({
        roomId: scopeTarget.id,
        groups: scopeDraft,
      });
      notifyActionSuccess(res.message, '使用范围已更新', {
        id: `resource-scope-${scopeTarget.id}`,
      });
      setScopeTarget(null);
    } catch (error) {
      toast.error(extractApiErrorMessage(error, '保存失败'));
    }
  };

  return (
    <>
      <div className="space-y-6">
        <p className="text-xs text-muted-foreground">
          拖拽调整顺序；停用后不再出现在排班网格与下拉中
        </p>
        <AsyncPanelShell
          isLoading={resources.isLoading}
          isError={resources.isError}
          onRetry={() => resources.refetch()}
          isEmpty={liveRooms.length === 0 && makeupRooms.length === 0}
          loadingVariant="table"
          loadingRows={4}
          loadingColumns={3}
          emptyTitle="还没有排班资源"
        >
          {renderList('live', liveRooms)}
          {renderList('makeup', makeupRooms)}
        </AsyncPanelShell>
      </div>

      <RoomScopeDialog
        target={scopeTarget}
        draft={scopeDraft}
        onDraftChange={setScopeDraft}
        saving={setGroups.isPending}
        onClose={() => setScopeTarget(null)}
        onSave={handleSaveScope}
      />

      <RenameResourceDialog
        target={editTarget}
        name={editName}
        floor={editFloor}
        tagsInput={editTags}
        saving={upsert.isPending}
        onNameChange={setEditName}
        onFloorChange={setEditFloor}
        onTagsInputChange={setEditTags}
        onClose={() => setEditTarget(null)}
        onSave={async () => {
          if (!editTarget) return;
          try {
            const res = await upsert.mutateAsync({
              kind: editTarget.kind,
              id: editTarget.id,
              name: editName,
              floor: editTarget.kind === 'live' ? editFloor : null,
              tags: parseRoomTagsInput(editTags),
            });
            notifyActionSuccess(res.message, '名称已更新', { id: `resource-edit-${editTarget.id}` });
            setEditTarget(null);
          } catch (error) {
            toast.error(extractApiErrorMessage(error, '保存失败'));
          }
        }}
      />

      <Dialog
        open={pendingDelete !== null}
        onOpenChange={(next) => {
          if (!next) setPendingDelete(null);
        }}
      >
        <DialogContent className="rounded-lg">
          <DialogHeader>
            <DialogTitle>
              {pendingDelete && pendingDelete.referenceCount > 0
                ? `移除「${pendingDelete.name}」？`
                : `删除「${pendingDelete?.name}」？`}
            </DialogTitle>
          </DialogHeader>
          <p className="text-sm text-foreground">
            {pendingDelete && pendingDelete.referenceCount > 0
              ? `该房间已有 ${pendingDelete.referenceCount} 条历史预约/维保记录；移除后将从「基础数据管理」及排班与预约下拉中消失，所有历史预约和维保记录仍完整保留在系统中。`
              : '房间与其可预约范围绑定将被一并移除，操作不可恢复。'}
          </p>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setPendingDelete(null)}>
              取消
            </Button>
            <Button
              type="button"
              variant="destructive"
              disabled={remove.isPending}
              onClick={async () => {
                const target = pendingDelete;
                setPendingDelete(null);
                if (!target) return;
                try {
                  const res = await remove.mutateAsync({
                    kind: target.kind,
                    id: target.id,
                  });
                  notifyActionSuccess(res.message, '已移除', { id: `resource-delete-${target.id}` });
                } catch (error) {
                  toast.error(extractApiErrorMessage(error, '移除失败'));
                }
              }}
            >
              {pendingDelete && pendingDelete.referenceCount > 0 ? '确认移除' : '确认删除'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={pendingDisable !== null}
        onOpenChange={(next) => {
          if (!next) setPendingDisable(null);
        }}
      >
        <DialogContent className="rounded-lg">
          <DialogHeader>
            <DialogTitle>停用「{pendingDisable?.name}」？</DialogTitle>
          </DialogHeader>
          <p className="text-sm text-tone-attention-800">{RESOURCE_DISABLE_WARNING}</p>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setPendingDisable(null)}>
              取消
            </Button>
            <Button
              type="button"
              disabled={setActive.isPending}
              onClick={async () => {
                const target = pendingDisable;
                setPendingDisable(null);
                if (!target) return;
                try {
                  const res = await setActive.mutateAsync({
                    kind: target.kind,
                    id: target.id,
                    active: false,
                  });
                  notifyActionSuccess(res.message, '已停用', { id: `resource-disable-${target.id}` });
                } catch (error) {
                  toast.error(extractApiErrorMessage(error, '停用失败'));
                }
              }}
            >
              确认停用
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );

};

const SortableResourceRow: FC<{
  item: ResourceItem;
  onToggle: (active: boolean) => void;
  onOpenScope?: () => void;
  onRename: () => void;
  /** 有值才可删（referenceCount > 0 时父组件不传，按钮退化为禁用 + 提示） */
  onDelete?: () => void;
}> = ({ item, onToggle, onOpenScope, onRename, onDelete }) => {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } =
    useSortable({ id: item.id });

  // transform 用 @dnd-kit/core 提供的原语自行拼接，不引 @dnd-kit/utilities：
  // 后者是 core/sortable 的传递依赖，未在 package.json 中声明，直接 import 属于隐式依赖。
  return (
    <div
      ref={setNodeRef}
      style={{
        transform: transform
          ? `translate3d(${transform.x}px, ${transform.y}px, 0)`
          : undefined,
        transition,
      }}
      className={cn(
        'flex flex-wrap items-center justify-between gap-x-3 gap-y-2 rounded-md border border-border bg-card px-3 py-2',
        !item.active && 'opacity-60',
        isDragging && 'shadow-sm',
      )}
    >
      <div className="flex min-w-0 flex-1 basis-[220px] flex-wrap items-center gap-2">
        <button
          type="button"
          aria-label="拖拽排序"
          className="cursor-grab touch-none text-muted-foreground shrink-0"
          {...attributes}
          {...listeners}
        >
          <GripVertical className="size-4" />
        </button>
        <span className="truncate max-w-full text-sm font-bold leading-tight tracking-tight text-foreground">
          {item.name}
        </span>
        {item.floor && (
          <span className="font-mono text-xs text-muted-foreground shrink-0">{item.floor}</span>
        )}
        {!item.active && (
          <Badge
            variant="outline"
            className="rounded border-border bg-muted/40 px-1.5 text-xs font-semibold text-muted-foreground shrink-0"
          >
            已停用
          </Badge>
        )}
        <RoomEquipmentTags tags={item.tags} />
        <RoomGroupChips groups={item.roomGroups} />
      </div>
      <div className="ml-auto flex shrink-0 flex-wrap items-center gap-1.5">
        {onOpenScope && (
          <Button type="button" size="sm" variant="ghost" onClick={onOpenScope}>
            设置范围
          </Button>
        )}
        <Button type="button" size="sm" variant="ghost" onClick={onRename}>
          重命名
        </Button>
        {onDelete ? (
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="text-destructive border-destructive/40 hover:bg-destructive/10"
            onClick={onDelete}
          >
            删除
          </Button>
        ) : (
          // 禁用态按钮的 pointer-events 被基础样式吃掉，TooltipTrigger 挂在 span 上承接悬停与键盘聚焦
          <Tooltip>
            <TooltipTrigger asChild>
              <span className="inline-flex">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled
                  className="text-destructive border-destructive/40"
                >
                  删除
                </Button>
              </span>
            </TooltipTrigger>
            <TooltipContent>该房间已有预约或维保记录，无法删除；请改用「停用」</TooltipContent>
          </Tooltip>
        )}
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={() => onToggle(!item.active)}
        >
          {item.active ? '停用' : '启用'}
        </Button>
      </div>
    </div>
  );
};

/** 行内设备标签 chips：最多三个，超出折叠为 +N */
const ROOM_EQUIPMENT_TAG_LIMIT = 3;

const RoomEquipmentTags: FC<{ tags?: string[] }> = ({ tags }) => {
  const list = tags ?? [];
  if (list.length === 0) return null;
  return (
    <div className="flex min-w-0 items-center gap-1">
      {list.slice(0, ROOM_EQUIPMENT_TAG_LIMIT).map((tag) => (
        <FieldChip key={tag} family="neutral" className="max-w-28 truncate">
          {tag}
        </FieldChip>
      ))}
      {list.length > ROOM_EQUIPMENT_TAG_LIMIT && (
        <span className="shrink-0 rounded border border-border bg-muted/40 px-1.5 py-0.5 font-mono text-xs font-semibold leading-4 text-muted-foreground">
          +{list.length - ROOM_EQUIPMENT_TAG_LIMIT}
        </span>
      )}
    </div>
  );
};

/** 行内绑定组 chips：最多两个，超出折叠为 +N（数字用等宽字体与徽标同款微标） */
const RoomGroupChips: FC<{ groups?: string[] }> = ({ groups }) => {
  const names = groups ?? [];
  if (names.length === 0) return null;
  return (
    <div className="flex min-w-0 items-center gap-1">
      {names.slice(0, ROOM_GROUP_CHIP_LIMIT).map((name) => (
        <FieldChip key={name} family="group" className="max-w-32 truncate">
          {name}
        </FieldChip>
      ))}
      {names.length > ROOM_GROUP_CHIP_LIMIT && (
        <span className="shrink-0 rounded border border-border bg-muted/40 px-1.5 py-0.5 font-mono text-xs font-semibold leading-4 text-muted-foreground">
          +{names.length - ROOM_GROUP_CHIP_LIMIT}
        </span>
      )}
    </div>
  );
};

/**
 * 「设置范围」弹窗：从数仓真实组名中多选绑定（精确值，不会拼出错组）。
 *
 * - 选项来自数仓映射缓存视图的组名去重集合，与预约判定同一数据源；
 * - 数仓不可用（available=false）时下拉为空并提示，保存禁用——此时无法配置，
 *   绝不允许凭记忆手选出永远没人命中的死组；
 * - 清空全部 = 不限制（所有有建单权的运营都可约）。
 */
const RoomScopeDialog: FC<{
  target: ResourceItem | null;
  draft: string[];
  onDraftChange: (next: string[]) => void;
  saving: boolean;
  onClose: () => void;
  onSave: () => void;
}> = ({ target, draft, onDraftChange, saving, onClose, onSave }) => {
  const [optionsOpen, setOptionsOpen] = useState(false);
  // 下拉搜索词：组多时靠子串过滤定位（不区分大小写）；随弹窗关闭重置
  const [search, setSearch] = useState('');
  // 组选项只在弹窗打开时拉取：数据源是数仓映射缓存视图（服务端 10 分钟正缓存），
  // 面板常驻时没必要提前请求
  const options = useRoomGroupOptions(target !== null);
  const groups = options.data?.groups ?? [];
  const query = search.trim().toLowerCase();
  const filteredGroups = query
    ? groups.filter((name) => name.toLowerCase().includes(query))
    : groups;
  // 数仓不可用含两种情况：接口明确 available=false，或选项请求本身失败——都视作不可配置
  const unavailable =
    target !== null &&
    (options.isError || (options.isSuccess && !options.data.available));
  // 组列表没就绪（首次打开还在拉）或数仓不可用时，都不允许保存
  const saveDisabled = saving || options.isPending || unavailable;

  const toggle = (name: string) => {
    onDraftChange(
      draft.includes(name)
        ? draft.filter((item) => item !== name)
        : [...draft, name],
    );
  };

  return (
    <Dialog
      open={target !== null}
      onOpenChange={(next) => {
        if (!next) {
          onClose();
          setSearch('');
        }
      }}
    >
      <DialogContent className="rounded-lg sm:max-w-md">
        <DialogHeader>
          <DialogTitle>设置可预约范围 —「{target?.name}」</DialogTitle>
        </DialogHeader>
        <p className="text-xs text-muted-foreground">
          不绑定任何组 = 不限制（所有有建单权的运营都可约）；绑定后仅命中任一绑定组的运营可约，其它人的预约页不再显示该直播间。
        </p>

        {unavailable ? (
          <p className="text-sm text-tone-attention-800">数仓不可用，无法加载组列表</p>
        ) : (
          <div className="space-y-2">
            <Label className="text-xs font-medium text-muted-foreground">
              绑定组
            </Label>
            <Popover open={optionsOpen} onOpenChange={setOptionsOpen}>
              <PopoverTrigger asChild>
                <Button
                  type="button"
                  variant="outline"
                  className="w-full justify-between rounded-md font-normal"
                  disabled={options.isPending || groups.length === 0}
                >
                  {draft.length > 0 ? `已选 ${draft.length} 组` : '选择组'}
                  <ChevronsUpDown className="size-4 text-muted-foreground" />
                </Button>
              </PopoverTrigger>
              <PopoverContent
                className="w-[var(--radix-popover-trigger-width)] rounded-md p-1"
                align="start"
              >
                <div className="p-1 pb-0">
                  <Input
                    className="h-8"
                    value={search}
                    placeholder="搜索组名…"
                    onChange={(event) => setSearch(event.target.value)}
                  />
                </div>
                <div className="max-h-56 overflow-y-auto">
                  {filteredGroups.length === 0 ? (
                    <p className="px-2 py-3 text-center text-xs text-muted-foreground">
                      无匹配组名
                    </p>
                  ) : (
                    filteredGroups.map((name) => (
                      <label
                        key={name}
                        className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-[13px] hover:bg-muted/40"
                      >
                        <Checkbox
                          checked={draft.includes(name)}
                          onCheckedChange={() => toggle(name)}
                        />
                        <span className="truncate">{name}</span>
                      </label>
                    ))
                  )}
                </div>
              </PopoverContent>
            </Popover>

            {!options.isPending && !unavailable && groups.length === 0 && (
              <p className="text-xs text-muted-foreground">
                数仓暂无运营组记录，暂无法绑定
              </p>
            )}

            {draft.length > 0 && (
              <div className="flex flex-wrap gap-1">
                {draft.map((name) => (
                  <FieldChip key={name} family="external">
                    {name}
                  </FieldChip>
                ))}
              </div>
            )}

            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="rounded-md px-2 text-muted-foreground"
              disabled={draft.length === 0}
              onClick={() => onDraftChange([])}
            >
              清空全部（= 不限制）
            </Button>
          </div>
        )}

        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose}>
            取消
          </Button>
          <Button type="button" disabled={saveDisabled} onClick={onSave}>
            保存
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};

/**
 * 行内「重命名」弹窗：预填当前值，保存走 upsert 带 id（即更新路径，服务端零改动）。
 * 直播间附带楼层编辑；化妆间只有名称。名称清空或超长由服务端兜底校验。
 */
const RenameResourceDialog: FC<{
  target: ResourceItem | null;
  name: string;
  floor: string;
  tagsInput: string;
  saving: boolean;
  onNameChange: (next: string) => void;
  onFloorChange: (next: string) => void;
  onTagsInputChange: (next: string) => void;
  onClose: () => void;
  onSave: () => void;
}> = ({
  target,
  name,
  floor,
  tagsInput,
  saving,
  onNameChange,
  onFloorChange,
  onTagsInputChange,
  onClose,
  onSave,
}) => {
  const saveDisabled = saving || !name.trim();

  return (
    <Dialog
      open={target !== null}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <DialogContent className="rounded-lg sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>重命名「{target?.name}」</DialogTitle>
        </DialogHeader>
        <div className="space-y-3">
          <div className="space-y-1.5">
            <Label className="text-xs font-medium text-muted-foreground">
              名称
            </Label>
            <Input
              className="h-8"
              value={name}
              maxLength={RESOURCE_NAME_MAX_LENGTH}
              autoFocus
              onChange={(event) => onNameChange(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !saveDisabled) onSave();
              }}
            />
          </div>
          {target?.kind === 'live' && (
            <div className="space-y-1.5">
              <Label className="text-xs font-medium text-muted-foreground">
                楼层
              </Label>
              <Input
                className="h-8"
                value={floor}
                maxLength={20}
                placeholder="如 12F"
                onChange={(event) => onFloorChange(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && !saveDisabled) onSave();
                }}
              />
            </div>
          )}
          <div className="space-y-1.5">
            <Label className="text-xs font-medium text-muted-foreground">
              设备标签（逗号或顿号分隔）
            </Label>
            <Input
              className="h-8"
              value={tagsInput}
              placeholder="如 绿幕, 4K相机, 立体声"
              onChange={(event) => onTagsInputChange(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !saveDisabled) onSave();
              }}
            />
          </div>
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose}>
            取消
          </Button>
          <Button type="button" disabled={saveDisabled} onClick={onSave}>
            保存
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};

export default ResourcePanel;
