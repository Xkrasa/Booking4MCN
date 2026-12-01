import { useCallback, useRef, useState, type ReactNode } from 'react';
import { AlertTriangle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';

/**
 * 预约规则提醒（#1+#11，2026-09-30 业务拍板）：
 * 规则**不进页面**（无常驻卡片/悬浮块），改为**每次提交预约时弹窗提醒**，
 * 可勾选「下次不再提醒」（按域 + 按浏览器存 localStorage）。
 *
 * 内容口径与各域判定实现同源（改动规则时两处都要动）：
 * - 直播：`shared/live-attendance.ts`（月阶梯 resolveMonthlyBanTier）+
 *   `live-booking.service` 的取消爽约（开播前不足 30 分钟）；
 * - 妆造：`makeup-booking.service`（折算封禁 ≥4、取消爽约不足 2 小时）+
 *   到岗 15 分钟口径（`makeup-attendance`）；
 * - 调试：原 `BreachRulesCard` 的内容（该卡片已随本改动移除，内容收编至此）。
 */

export type RulesDomain = 'live' | 'makeup' | 'debug';

const STORAGE_KEY = (domain: RulesDomain) => `booking-rules-dismissed:${domain}`;

function isDismissed(domain: RulesDomain): boolean {
  try {
    return window.localStorage.getItem(STORAGE_KEY(domain)) === '1';
  } catch {
    // 隐私模式等 storage 不可用：每次都提醒（宁多勿漏）
    return false;
  }
}

interface RuleSection {
  heading: string;
  items: string[];
}

const RULES: Record<RulesDomain, { label: string; sections: RuleSection[]; footNote?: string }> = {
  live: {
    label: '直播间预约',
    sections: [
      {
        heading: '履约判定',
        items: [
          '场次结束后按数仓实播数据自动判定：未播 / 严重爽约记违约；实播不足 80% 或到岗迟到记迟到',
        ],
      },
      {
        heading: '封禁（自然月阶梯）',
        items: [
          '月折算分 = 违约数 + 迟到数 ÷ 2（向下取整）',
          '折算分 ≥2 封 7 天、≥4 封 14 天、≥5 封 30 天；跨月不解封，到期自动解除',
        ],
      },
      {
        heading: '取消',
        items: ['开播前不足 30 分钟取消将记违约爽约；时段开始后不可取消'],
      },
    ],
  },
  makeup: {
    label: '妆造预约',
    sections: [
      {
        heading: '考勤判定',
        items: ['实际到岗超过档位开始时刻 15 分钟以内记迟到；超过 15 分钟记违约'],
      },
      {
        heading: '封禁（全历史累计）',
        items: ['迟到 2 次折算 1 次违约', '累计折算违约 ≥4 次将永久封禁妆造预约，须管理员解除'],
      },
      {
        heading: '取消',
        items: ['档位开始前不足 2 小时取消将判定为爽约并留痕'],
      },
    ],
  },
  debug: {
    label: '调试预约',
    sections: [
      {
        heading: '档期归属',
        items: [
          '线下 = 调试当日系统内有该主播的直播间预约，且距档期不超过 120 分钟',
          '撞档时线下主播优先，线上主播的已确认预约可能被挤占（无时间窗口限制）',
          '双方都是线下时比谁离直播时段更近；同距按先到先得',
        ],
      },
      {
        heading: '爽约判定',
        items: [
          '未调试且主播未到场 → 计 1 次爽约',
          '迟到但完成调试 / 调试师未到 / 不可抗力 → 不计爽约',
        ],
      },
      {
        heading: '封禁（累计阶梯）',
        items: [
          '累计 2 次爽约 → 封禁 1 周；4 次 → 2 周；6 次 → 永久（可申诉）',
          '定时封禁到期自动解除；迟到 15 分钟内不计爽约，但会留痕',
        ],
      },
      {
        heading: '反馈义务',
        items: ['调试完成后 24 小时内需上传反馈，超时将挂起预约资格（补传后自动恢复）'],
      },
    ],
  },
};

function RulesContent({ domain }: { domain: RulesDomain }) {
  const rules = RULES[domain];
  return (
    <div className="space-y-3">
      {rules.sections.map((section) => (
        <div key={section.heading} className="space-y-1">
          <p className="text-[13px] font-semibold text-foreground">{section.heading}</p>
          <ul className="list-disc pl-4 space-y-0.5 text-[12px] leading-relaxed text-muted-foreground">
            {section.items.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}

/**
 * 预约规则提醒钩子：提交前调用 `confirm()`——未关闭提醒时弹窗，
 * 返回 true（确认继续 / 已关闭提醒）或 false（用户取消）。
 * 返回的 `dialog` 需在调用组件中渲染一次。
 */
export function useBookingRulesReminder(domain: RulesDomain): {
  confirm: () => Promise<boolean>;
  dialog: ReactNode;
} {
  const [open, setOpen] = useState(false);
  const [dontRemind, setDontRemind] = useState(false);
  const resolverRef = useRef<((ok: boolean) => void) | null>(null);
  /** 同一时刻只允许一个待确认的弹窗 */
  const pendingRef = useRef<Promise<boolean> | null>(null);

  const confirm = useCallback((): Promise<boolean> => {
    if (isDismissed(domain)) return Promise.resolve(true);
    // 重复调用复用同一个 Promise：覆盖 resolver 会让前一次提交**永久挂起**
    // （用户看到的是"点了没反应"，且不留任何错误）。
    if (pendingRef.current) return pendingRef.current;
    const pending = new Promise<boolean>((resolve) => {
      resolverRef.current = resolve;
      setDontRemind(false);
      setOpen(true);
    });
    pendingRef.current = pending;
    return pending;
  }, [domain]);

  const settle = (ok: boolean) => {
    if (ok && dontRemind) {
      try {
        window.localStorage.setItem(STORAGE_KEY(domain), '1');
      } catch {
        // storage 不可用：本次照常放行，下次仍会提醒
      }
    }
    setOpen(false);
    resolverRef.current?.(ok);
    resolverRef.current = null;
    pendingRef.current = null;
  };

  const dialog = (
    <Dialog open={open} onOpenChange={(o) => !o && settle(false)}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <AlertTriangle className="size-4 text-tone-attention-600" />
            预约规则提醒
          </DialogTitle>
          <DialogDescription>
            提交{RULES[domain].label}前请确认以下规则：
          </DialogDescription>
        </DialogHeader>
        <RulesContent domain={domain} />
        <label
          className="flex items-center gap-2 text-xs text-muted-foreground cursor-pointer select-none"
          onClick={(e) => e.stopPropagation()}
        >
          <Checkbox
            checked={dontRemind}
            onCheckedChange={(v) => setDontRemind(v === true)}
          />
          下次不再提醒（{RULES[domain].label}，本浏览器）
        </label>
        <DialogFooter>
          <Button variant="outline" onClick={() => settle(false)}>
            取消
          </Button>
          <Button onClick={() => settle(true)}>我知道了，继续预约</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );

  return { confirm, dialog };
}
