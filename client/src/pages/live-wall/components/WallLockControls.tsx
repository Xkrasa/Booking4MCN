import { useState } from 'react';
import { Lock, Unlock } from 'lucide-react';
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
import { PIN_LENGTH, type WallLock } from '../hooks/use-wall-lock';

/**
 * 展示模式锁定 / 解锁弹窗。
 *
 * 提示条与头部触发按钮已分别收敛到 `WallStatusBars` 与 `WallHeader`，
 * 消除过去用负 margin 硬撑 header padding 的脆弱布局。
 */
export function WallLockDialog({
  mode,
  lock,
  onClose,
}: {
  mode: 'set' | 'unlock';
  lock: WallLock;
  onClose: () => void;
}) {
  const [pin, setPin] = useState('');
  const [error, setError] = useState('');

  const submit = () => {
    if (mode === 'set') {
      if (!lock.lock(pin)) {
        setError(`请输入 ${PIN_LENGTH} 位数字`);
        return;
      }
      onClose();
      return;
    }
    if (!lock.unlock(pin)) {
      setError('解锁码不对');
      return;
    }
    onClose();
  };

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="max-w-[340px] gap-4 bg-card p-5 shadow-md">
        <DialogHeader className="text-left">
          <DialogTitle className="text-sm font-bold tracking-tight text-foreground">
            {mode === 'set' ? `设置 ${PIN_LENGTH} 位解锁码` : '输入解锁码'}
          </DialogTitle>
          <DialogDescription className="text-xs leading-relaxed text-muted-foreground">
            {mode === 'set'
              ? '锁定后隐藏返回入口并屏蔽误触离开；解锁需输入这 4 位数字。'
              : '展示模式锁定中，输入 4 位解锁码即可恢复导航。'}
          </DialogDescription>
        </DialogHeader>

        <div>
          <Input
            autoFocus
            type="password"
            autoComplete="off"
            inputMode="numeric"
            maxLength={PIN_LENGTH}
            value={pin}
            onChange={(event) => {
              setPin(event.target.value.replace(/\D/g, '').slice(0, PIN_LENGTH));
              setError('');
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter') submit();
            }}
            placeholder={'•'.repeat(PIN_LENGTH)}
            aria-label="解锁码"
            className="h-11 rounded-md text-center font-mono text-lg font-bold tracking-[0.5em]"
          />

          {error && <p className="mt-1.5 text-xs font-medium text-tone-breach-700">{error}</p>}
        </div>

        <DialogFooter className="flex-row justify-end gap-2">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-8 rounded-md text-xs"
            onClick={onClose}
          >
            取消
          </Button>
          <Button type="button" size="sm" className="h-8 rounded-md text-xs" onClick={submit}>
            {mode === 'set' ? (
              <>
                <Lock className="mr-1 size-3.5" />
                锁定大屏
              </>
            ) : (
              <>
                <Unlock className="mr-1 size-3.5" />
                确认解锁
              </>
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
