import { AlertTriangle, ChevronRight } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { StreamerCombobox } from '@/components/streamer-combobox';
import type { LiveBannedStreamerItem } from '@shared/live-attendance';
import type { BookingType } from '@shared/api.interface';

interface LiveBookingInfoFormProps {
  bookingType: BookingType;
  nickname: string;
  sphId: string;
  operator: string;
  myStreamers: Array<{ nickname: string; sphId: string }>;
  hasAllAccess: boolean;
  streamerSearchError: boolean;
  bannedSphSet: Set<string>;
  bannedNameSet: Set<string>;
  pickedBan: LiveBannedStreamerItem | null | undefined;
  selectedHoursCount: number;
  datesCount: number;
  canSubmit: boolean;
  onNicknameChange: (value: string) => void;
  onSphIdChange: (value: string) => void;
  onPickStreamer: (nickname: string, sphId: string) => void;
  onSearchStreamer: (keyword: string) => void;
  onNextStep: () => void;
}

/** Step 1 预约信息表单：按预约类型展示主播字段与封禁预警 */
export function LiveBookingInfoForm({
  bookingType,
  nickname,
  sphId,
  operator,
  myStreamers,
  hasAllAccess,
  streamerSearchError,
  bannedSphSet,
  bannedNameSet,
  pickedBan,
  selectedHoursCount,
  datesCount,
  canSubmit,
  onNicknameChange,
  onSphIdChange,
  onPickStreamer,
  onSearchStreamer,
  onNextStep,
}: LiveBookingInfoFormProps) {
  return (
    <div>
      <h3 className="text-sm font-semibold text-foreground mb-3">预约信息</h3>
      <div className="space-y-4">
        {bookingType === 'streamer' && (
          <>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 max-w-3xl">
              <div className="space-y-1.5">
                <Label>主播昵称</Label>
                <StreamerCombobox
                  value={nickname}
                  onNicknameChange={onNicknameChange}
                  onPick={onPickStreamer}
                  myStreamers={myStreamers}
                  hasAllAccess={hasAllAccess}
                  onSearch={onSearchStreamer}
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
                  onChange={(e) => onSphIdChange(e.target.value)}
                  placeholder="选择主播后自动填充"
                />
              </div>
            </div>

            {pickedBan && (
              <div className="rounded-lg border border-destructive/40 bg-destructive/10 p-3.5 text-xs text-destructive flex items-start gap-2.5 max-w-3xl">
                <AlertTriangle className="size-4 shrink-0 mt-0.5" />
                <div>
                  <div className="font-semibold text-sm">
                    该主播当前预约受限（
                    {pickedBan.banType === 'monthly_auto' ? '月阶梯封禁' : '全站封禁'}）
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
              onChange={(e) => onNicknameChange(e.target.value)}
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
                onNicknameChange={onNicknameChange}
                onPick={onPickStreamer}
                myStreamers={myStreamers}
                hasAllAccess={hasAllAccess}
                onSearch={onSearchStreamer}
                placeholder="输入昵称搜索选择，或手输"
              />
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 max-w-2xl">
              <div className="space-y-1.5">
                <Label>主播昵称</Label>
                <Input
                  value={nickname}
                  onChange={(e) => onNicknameChange(e.target.value)}
                  placeholder="选择主播后自动填充"
                />
              </div>
              <div className="space-y-1.5">
                <Label>主播 SphID</Label>
                <Input
                  value={sphId}
                  onChange={(e) => onSphIdChange(e.target.value)}
                  placeholder="选择主播后自动填充"
                />
              </div>
            </div>
          </div>
        )}

        <div className="flex items-center justify-end gap-3 pt-2 border-t border-border">
          {selectedHoursCount === 0 && (
            <span className="text-xs text-muted-foreground">请选择至少一个时段</span>
          )}
          {datesCount === 0 && (
            <span className="text-xs text-muted-foreground">请至少选择一个日期</span>
          )}
          <Button onClick={onNextStep} disabled={!canSubmit}>
            下一步：妆造联动
            <ChevronRight className="size-4" />
          </Button>
        </div>
      </div>
    </div>
  );
}
