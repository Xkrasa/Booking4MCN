import React from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  ShieldAlert,
  ClipboardCheck,
  CalendarOff,
  FlaskConical,
  Database,
  Users,
  SlidersHorizontal,
  KeyRound,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import CombinedBanPanel from './ban/CombinedBanPanel';
import CombinedAttendancePanel from './attendance/CombinedAttendancePanel';
import SlotStatusPanel from './slot-status/SlotStatusPanel';
import CombinedDebugBookingPanel from './debug/CombinedDebugBookingPanel';
import CombinedBaseDataPanel from './staff/CombinedBaseDataPanel';
import LocalStreamerPanel from './streamers/LocalStreamerPanel';
import SystemSettingsPanel from './settings/SystemSettingsPanel';
import AccountManagementPanel from './accounts/AccountManagementPanel';

type SectionKey =
  | 'slot'
  | 'ban'
  | 'attendance'
  | 'debug'
  | 'basedata'
  | 'streamers'
  | 'accounts'
  | 'settings';

const SECTIONS: Array<{
  key: SectionKey;
  title: string;
  description: string;
  icon: React.ComponentType<{ className?: string }>;
  content: React.ReactNode;
}> = [
  {
    key: 'slot',
    title: '时段管控',
    description: '直播间、妆造与调试师档位开关及跨日规则',
    icon: CalendarOff,
    content: <SlotStatusPanel />,
  },
  {
    key: 'ban',
    title: '封禁与风控',
    description: '直播/妆造封禁、取消记录与双域履约台账',
    icon: ShieldAlert,
    content: <CombinedBanPanel />,
  },
  {
    key: 'attendance',
    title: '考勤管理',
    description: '直播考勤判定/修订与妆造到岗录入',
    icon: ClipboardCheck,
    content: <CombinedAttendancePanel />,
  },
  {
    key: 'debug',
    title: '调试管理',
    description: '待确认档期、反馈缺失与调试封禁申诉',
    icon: FlaskConical,
    content: <CombinedDebugBookingPanel />,
  },
  {
    key: 'basedata',
    title: '基础数据',
    description: '人员角色名册与直播间/化妆间资源维护',
    icon: Database,
    content: <CombinedBaseDataPanel />,
  },
  {
    key: 'streamers',
    title: '主播档案',
    description: '本地主播档案库、运营归属与 CSV 批量导入',
    icon: Users,
    content: <LocalStreamerPanel />,
  },
  {
    key: 'accounts',
    title: '账号管理',
    description: '本地登录账号创建、启停与密码重置',
    icon: KeyRound,
    content: <AccountManagementPanel />,
  },
  {
    key: 'settings',
    title: '系统设置',
    description: '机构名称、模块开关与预约窗口规则配置',
    icon: SlidersHorizontal,
    content: <SystemSettingsPanel />,
  },
];

function parseSectionKey(raw: string | null): SectionKey {
  if (
    raw === 'slot' ||
    raw === 'ban' ||
    raw === 'attendance' ||
    raw === 'debug' ||
    raw === 'basedata' ||
    raw === 'streamers' ||
    raw === 'accounts' ||
    raw === 'settings'
  ) {
    return raw;
  }
  return 'slot';
}

/**
 * 「数据与系统管理」顶栏 5 项横向子导航（形态 A）：
 * 取消 5 卡宫格首页，默认直达「时段管控」，通过 URL 参数 `?section=&sub=` 同步定位，
 * 刷新/分享链接保留当前模块与内部子页签。
 */
const DataManagementSection: React.FC = () => {
  const [searchParams, setSearchParams] = useSearchParams();
  const activeKey = parseSectionKey(searchParams.get('section'));
  const activeSection = SECTIONS.find((s) => s.key === activeKey) ?? SECTIONS[0];

  const handleSelectSection = (nextKey: SectionKey) => {
    if (nextKey === activeKey) return;
    setSearchParams(
      (prev) => {
        const params = new URLSearchParams(prev);
        params.set('tab', 'data');
        params.set('section', nextKey);
        params.delete('sub');
        return params;
      },
      { replace: true },
    );
  };

  return (
    <div className="flex flex-col lg:flex-row lg:items-start gap-5">
      <nav
        aria-label="数据与系统管理子导航"
        className="flex lg:flex-col gap-1 overflow-x-auto border-b border-border pb-2 lg:w-44 lg:shrink-0 lg:border-b-0 lg:border-r lg:pb-0 lg:pr-4"
      >
        {SECTIONS.map((section) => {
          const Icon = section.icon;
          const isActive = section.key === activeSection.key;
          return (
            <button
              key={section.key}
              type="button"
              onClick={() => handleSelectSection(section.key)}
              aria-current={isActive ? 'page' : undefined}
              className={cn(
                'inline-flex items-center gap-2 whitespace-nowrap rounded-md px-3 py-2 text-sm text-left transition-colors cursor-pointer',
                isActive
                  ? 'bg-accent font-semibold text-foreground'
                  : 'font-medium text-muted-foreground hover:bg-muted/60 hover:text-foreground',
              )}
            >
              <Icon className="size-4 shrink-0" />
              <span>{section.title}</span>
            </button>
          );
        })}
      </nav>

      <div className="min-w-0 flex-1">{activeSection.content}</div>
    </div>
  );
};

export default DataManagementSection;
