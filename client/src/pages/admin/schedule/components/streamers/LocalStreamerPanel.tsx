import { useState, type ChangeEvent, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, Trash2, Upload, Download, Pencil } from 'lucide-react';
import { toast } from 'sonner';
import {
  deleteLocalStreamer,
  importLocalStreamersCsv,
  listLocalStreamers,
  upsertLocalStreamer,
} from '@/api/local-streamers';
import { DataTable, type DataTableColumn } from '@/components/business-ui/data-table';
import { FieldChip } from '@/components/business-ui/field-chip';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { extractApiErrorMessage } from '@/lib/api-error';
import type { LocalStreamerItem } from '@shared/local-streamer';

const CSV_TEMPLATE =
  'sphId,nickname,operatorName,groupName,compositeScore,grade,monthlyRevenue\n' +
  'sph_demo_001,示例主播A,系统管理员,默认运营组,85,S,120000\n' +
  'sph_demo_002,示例主播B,系统管理员,默认运营组,72,A,65000\n';

export default function LocalStreamerPanel() {
  const queryClient = useQueryClient();
  const [keyword, setKeyword] = useState('');
  const [editOpen, setEditOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [csvText, setCsvText] = useState('');

  const [formSphId, setFormSphId] = useState('');
  const [formNickname, setFormNickname] = useState('');
  const [formOperator, setFormOperator] = useState('');
  const [formGroup, setFormGroup] = useState('');
  const [formScore, setFormScore] = useState('60');
  const [formGrade, setFormGrade] = useState('B');
  const [formRevenue, setFormRevenue] = useState('0');

  const queryKey = ['local-streamers', keyword] as const;

  const { data = [], isLoading, error, refetch } = useQuery({
    queryKey,
    queryFn: () => listLocalStreamers(keyword),
  });

  const invalidateAll = async () => {
    await queryClient.invalidateQueries({ queryKey: ['local-streamers'] });
  };

  const upsertMutation = useMutation({
    mutationFn: upsertLocalStreamer,
    onSuccess: async (res) => {
      await invalidateAll();
      setEditOpen(false);
      toast.success(res.created ? '主播档案已添加' : '主播档案已更新');
    },
    onError: (err) => {
      toast.error(extractApiErrorMessage(err, '保存主播档案失败'));
    },
  });

  const deleteMutation = useMutation({
    mutationFn: deleteLocalStreamer,
    onSuccess: async () => {
      await invalidateAll();
      toast.success('已删除主播档案');
    },
    onError: (err) => {
      toast.error(extractApiErrorMessage(err, '删除主播档案失败'));
    },
  });

  const importMutation = useMutation({
    mutationFn: importLocalStreamersCsv,
    onSuccess: async (res) => {
      await invalidateAll();
      toast.success(
        `导入完成：新增 ${res.imported} 条，更新 ${res.updated} 条，跳过 ${res.skipped} 条`,
      );
      if (res.errors.length === 0) {
        setImportOpen(false);
        setCsvText('');
      }
    },
    onError: (err) => {
      toast.error(extractApiErrorMessage(err, '导入 CSV 失败'));
    },
  });

  const openCreateDialog = () => {
    setFormSphId('');
    setFormNickname('');
    setFormOperator('');
    setFormGroup('');
    setFormScore('60');
    setFormGrade('B');
    setFormRevenue('0');
    setEditOpen(true);
  };

  const openEditDialog = (item: LocalStreamerItem) => {
    setFormSphId(item.sphId);
    setFormNickname(item.nickname);
    setFormOperator(item.operatorName);
    setFormGroup(item.groupName);
    setFormScore(String(item.compositeScore));
    setFormGrade(item.grade);
    setFormRevenue(String(item.monthlyRevenue));
    setEditOpen(true);
  };

  const handleSaveSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!formSphId.trim() || !formNickname.trim()) {
      toast.error('视频号ID 与主播昵称不能为空');
      return;
    }
    upsertMutation.mutate({
      sphId: formSphId.trim(),
      nickname: formNickname.trim(),
      operatorName: formOperator.trim(),
      groupName: formGroup.trim(),
      compositeScore: Number(formScore) || 60,
      grade: formGrade.trim().toUpperCase() || 'B',
      monthlyRevenue: Number(formRevenue) || 0,
      active: true,
    });
  };

  const handleFileUpload = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setCsvText(reader.result);
      }
    };
    reader.readAsText(file, 'utf-8');
  };

  const handleDownloadTemplate = () => {
    const blob = new Blob([`\uFEFF${CSV_TEMPLATE}`], {
      type: 'text/csv;charset=utf-8;',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'streamers-template.csv';
    a.click();
    URL.revokeObjectURL(url);
  };

  const columns: DataTableColumn<LocalStreamerItem>[] = [
    {
      key: 'nickname',
      header: '主播昵称',
      cell: (row) => (
        <span className="font-semibold text-foreground">{row.nickname}</span>
      ),
    },
    {
      key: 'sphId',
      header: '主播 ID',
      cell: (row) => (
        <code className="font-mono text-xs text-muted-foreground">{row.sphId}</code>
      ),
    },
    {
      key: 'operatorName',
      header: '责任运营',
    },
    {
      key: 'groupName',
      header: '运营分组',
      cell: (row) =>
        row.groupName ? (
          <FieldChip family="group">{row.groupName}</FieldChip>
        ) : (
          <span className="text-muted-foreground">—</span>
        ),
    },
    {
      key: 'grade',
      header: '等级',
      cell: (row) => (
        <FieldChip family={row.grade === 'S' ? 'ok' : 'neutral'}>
          {row.grade || 'B'}
        </FieldChip>
      ),
    },
    {
      key: 'compositeScore',
      header: '综合评分',
      align: 'right',
      cell: (row) => (
        <span className="tabular-nums font-medium">{row.compositeScore}</span>
      ),
    },
    {
      key: 'monthlyRevenue',
      header: '参考月流水',
      align: 'right',
      cell: (row) => (
        <span className="tabular-nums text-muted-foreground">
          {row.monthlyRevenue.toLocaleString('zh-CN')}
        </span>
      ),
    },
    {
      key: 'actions',
      header: '操作',
      align: 'right',
      cell: (row) => (
        <div className="inline-flex items-center gap-1">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => openEditDialog(row)}
            aria-label={`编辑 ${row.nickname}`}
          >
            <Pencil className="size-3.5" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => deleteMutation.mutate(row.id)}
            disabled={deleteMutation.isPending}
            aria-label={`删除 ${row.nickname}`}
            className="text-destructive hover:text-destructive"
          >
            <Trash2 className="size-3.5" />
          </Button>
        </div>
      ),
    },
  ];

  return (
    <div className="space-y-4">
      <div className="rounded-lg border border-border bg-card p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div className="space-y-0.5">
            <h2 className="text-sm font-bold text-foreground">本地主播档案库</h2>
            <p className="text-xs text-muted-foreground">
              未配置外部 MySQL 数仓时，主播候选列表、运营分组与高分置换评分自动从此处读取
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={handleDownloadTemplate}
              className="rounded-md"
            >
              <Download className="size-3.5 mr-1.5" />
              CSV 模板
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setImportOpen(true)}
              className="rounded-md"
            >
              <Upload className="size-3.5 mr-1.5" />
              批量导入 CSV
            </Button>
            <Button
              type="button"
              size="sm"
              onClick={openCreateDialog}
              className="rounded-md"
            >
              <Plus className="size-3.5 mr-1.5" />
              新增主播
            </Button>
          </div>
        </div>

        <div className="flex items-center gap-2 max-w-sm">
          <Input
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
            placeholder="搜索昵称 / 主播 ID / 运营 / 分组..."
            className="rounded-md"
          />
        </div>

        <DataTable
          columns={columns}
          data={data}
          rowKey={(row) => row.id}
          isLoading={isLoading}
          error={error}
          onRetry={() => void refetch()}
          emptyTitle="暂无本地主播档案"
          emptyDescription="点击「新增主播」或「批量导入 CSV」添加主播资料"
          emptyCompact
        />
      </div>

      <Dialog open={editOpen} onOpenChange={setEditOpen}>
        <DialogContent className="rounded-lg">
          <DialogHeader>
            <DialogTitle>编辑主播档案</DialogTitle>
            <DialogDescription>
              按主播 ID（sphId）唯一去重，已存在时自动覆盖更新
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleSaveSubmit} className="space-y-3">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1">
                <Label className="text-xs">主播 ID (sphId) *</Label>
                <Input
                  value={formSphId}
                  onChange={(e) => setFormSphId(e.target.value)}
                  placeholder="例如 sph_demo_001"
                  className="rounded-md font-mono"
                />
              </div>
              <div className="space-y-1">
                <Label className="text-xs">主播昵称 *</Label>
                <Input
                  value={formNickname}
                  onChange={(e) => setFormNickname(e.target.value)}
                  placeholder="例如 示例主播A"
                  className="rounded-md"
                />
              </div>
              <div className="space-y-1">
                <Label className="text-xs">责任运营姓名</Label>
                <Input
                  value={formOperator}
                  onChange={(e) => setFormOperator(e.target.value)}
                  placeholder="对应登录人姓名"
                  className="rounded-md"
                />
              </div>
              <div className="space-y-1">
                <Label className="text-xs">运营分组</Label>
                <Input
                  value={formGroup}
                  onChange={(e) => setFormGroup(e.target.value)}
                  placeholder="例如 默认运营组"
                  className="rounded-md"
                />
              </div>
              <div className="space-y-1">
                <Label className="text-xs">综合评分</Label>
                <Input
                  type="number"
                  min={0}
                  max={1000}
                  value={formScore}
                  onChange={(e) => setFormScore(e.target.value)}
                  className="rounded-md tabular-nums"
                />
              </div>
              <div className="space-y-1">
                <Label className="text-xs">主播等级</Label>
                <Input
                  value={formGrade}
                  onChange={(e) => setFormGrade(e.target.value)}
                  placeholder="S / A / B / C"
                  maxLength={8}
                  className="rounded-md"
                />
              </div>
            </div>
            <div className="space-y-1">
              <Label className="text-xs">参考月流水</Label>
              <Input
                type="number"
                min={0}
                value={formRevenue}
                onChange={(e) => setFormRevenue(e.target.value)}
                className="rounded-md tabular-nums"
              />
            </div>
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => setEditOpen(false)}
                className="rounded-md"
              >
                取消
              </Button>
              <Button
                type="submit"
                disabled={upsertMutation.isPending}
                className="rounded-md"
              >
                {upsertMutation.isPending ? '保存中...' : '保存'}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={importOpen} onOpenChange={setImportOpen}>
        <DialogContent className="rounded-lg max-w-lg">
          <DialogHeader>
            <DialogTitle>批量导入主播 CSV</DialogTitle>
            <DialogDescription>
              支持直接选择 `.csv` 文件或粘贴文本（必填列：sphId、nickname）
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <Input
              type="file"
              accept=".csv,text/csv"
              onChange={handleFileUpload}
              className="rounded-md"
            />
            <Textarea
              rows={8}
              value={csvText}
              onChange={(e) => setCsvText(e.target.value)}
              placeholder={CSV_TEMPLATE}
              className="rounded-md font-mono text-xs"
            />
            {importMutation.data && importMutation.data.errors.length > 0 && (
              <div className="rounded-md border border-tone-attention-200 bg-tone-attention-50 p-3 text-xs text-tone-attention-900 space-y-1 max-h-32 overflow-auto">
                {importMutation.data.errors.map((errMsg, idx) => (
                  <div key={idx}>{errMsg}</div>
                ))}
              </div>
            )}
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => setImportOpen(false)}
              className="rounded-md"
            >
              关闭
            </Button>
            <Button
              type="button"
              disabled={!csvText.trim() || importMutation.isPending}
              onClick={() => importMutation.mutate(csvText)}
              className="rounded-md"
            >
              {importMutation.isPending ? '导入中...' : '开始导入'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
