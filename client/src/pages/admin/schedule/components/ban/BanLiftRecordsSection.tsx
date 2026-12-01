import React, { useState } from 'react';
import { ChevronDown, ImageIcon } from 'lucide-react';
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '@/components/ui/collapsible';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Image } from '@client/src/components/ui/image';
import { cn } from '@/lib/utils';
import { AsyncPanelShell } from '@/components/states';
import {
  DataTable,
  type DataTableColumn,
} from '@/components/business-ui/data-table';
import {
  FieldChip,
  type FieldChipFamily,
} from '@/components/business-ui/field-chip';
import { useBanLiftRecords } from '@/api/admin-panel-queries';
import type { BanLiftRecordItem } from '@shared/ban-waiver';

const KIND_META: Record<BanLiftRecordItem['kind'], { label: string; family: FieldChipFamily }> = {
  unban: { label: '整人解封', family: 'neutral' },
  waive: { label: '单场豁免', family: 'confirmed' },
};

const formatTime = (iso: string): string =>
  iso ? new Date(iso).toLocaleString('zh-CN', { hour12: false }) : '--';

/**
 * 解封与豁免记录（#5）：「留存主播过往的所有违约记录，包括解除封禁的原因」的展示面。
 * 整合 ban_lift_record（整人解封）与两域考勤行上的单场豁免（原因 / 聊天图 / 操作人）。
 * 两域封禁面板共用；默认收起，展开时才拉取。
 */
export const BanLiftRecordsSection: React.FC<{
  domain: 'live' | 'makeup';
}> = ({ domain }) => {
  const [open, setOpen] = useState(false);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const { data, isLoading, isError, refetch } = useBanLiftRecords(domain, open);
  const items = data?.items ?? [];

  /** 记录列表列（聊天图列闭包 setPreviewUrl，组件内定义） */
  const recordColumns: DataTableColumn<BanLiftRecordItem>[] = [
    {
      key: 'createdAt',
      header: '时间',
      cell: (r) => (
        <span className="font-sans tabular-nums text-muted-foreground whitespace-nowrap">
          {formatTime(r.createdAt)}
        </span>
      ),
    },
    {
      key: 'nickname',
      header: '主播',
      cell: (r) => (
        <div>
          <div className="font-medium text-foreground">{r.nickname || '未填昵称'}</div>
          {r.sphId ? (
            <div className="font-mono text-xs text-muted-foreground">{r.sphId}</div>
          ) : null}
        </div>
      ),
    },
    {
      key: 'kind',
      header: '类型',
      cell: (r) => (
        <FieldChip family={KIND_META[r.kind].family} className="text-xs font-medium">
          {KIND_META[r.kind].label}
        </FieldChip>
      ),
    },
    {
      key: 'scopeLabel',
      header: '范围',
      cell: (r) => <span className="text-muted-foreground whitespace-nowrap">{r.scopeLabel}</span>,
    },
    {
      key: 'reason',
      header: '原因',
      cell: (r) => (
        <span className="text-muted-foreground max-w-[220px] truncate" title={r.reason}>
          {r.reason}
        </span>
      ),
    },
    {
      key: 'imageUrl',
      header: '聊天图',
      cell: (r) =>
        r.imageUrl ? (
          <button
            type="button"
            onClick={() => setPreviewUrl(r.imageUrl ?? null)}
            className="inline-flex items-center gap-1 text-tone-confirmed-600 hover:underline cursor-pointer"
          >
            <ImageIcon className="size-3.5" />
            查看
          </button>
        ) : (
          <span className="text-muted-foreground">-</span>
        ),
    },
    {
      key: 'operatorName',
      header: '操作人',
      cell: (r) => <span className="text-muted-foreground whitespace-nowrap">{r.operatorName}</span>,
    },
  ];

  return (
    <>
      <Collapsible open={open} onOpenChange={setOpen}>
        <div className="rounded-lg border border-border bg-card overflow-hidden">
          <CollapsibleTrigger asChild>
            <button
              type="button"
              className="flex w-full items-center justify-between px-4 py-2.5 text-left cursor-pointer select-none hover:bg-muted/20 transition-colors"
            >
              <span className="text-xs font-semibold text-foreground">
                解除与豁免记录
                {open && items.length > 0 ? (
                  <span className="ml-1.5 font-normal text-muted-foreground">
                    （{items.length}）
                  </span>
                ) : null}
              </span>
              <ChevronDown
                className={cn(
                  'size-3.5 text-muted-foreground transition-transform',
                  open && 'rotate-180',
                )}
              />
            </button>
          </CollapsibleTrigger>
          <CollapsibleContent>
            <div className="border-t border-border/60 p-3">
              <AsyncPanelShell
                isLoading={isLoading}
                isError={isError}
                onRetry={refetch}
                isEmpty={items.length === 0}
                loadingVariant="table"
                loadingRows={3}
                loadingColumns={7}
                emptyTitle="暂无解除或豁免记录"
              >
                <DataTable<BanLiftRecordItem>
                  columns={recordColumns}
                  data={items}
                  rowKey={(r) => r.id}
                />
              </AsyncPanelShell>
            </div>
          </CollapsibleContent>
        </div>
      </Collapsible>

      {/* 聊天记录图放大查看（不引入 lightbox 依赖，沿用 Dialog + max-h 的现状形态） */}
      <Dialog
        open={!!previewUrl}
        onOpenChange={(o) => {
          if (!o) setPreviewUrl(null);
        }}
      >
        <DialogContent className="max-w-2xl">
          {previewUrl ? (
            <Image
              src={previewUrl}
              alt="聊天记录图"
              className="w-full max-h-[70vh] rounded-md border border-border object-contain"
            />
          ) : null}
        </DialogContent>
      </Dialog>
    </>
  );
};

export default BanLiftRecordsSection;
