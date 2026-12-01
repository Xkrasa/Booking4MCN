import { type FC } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@client/src/components/ui/tabs';
import { hasPermission, useMyRoles } from '@/hooks/use-user-profile';
import { useSystemSettings } from '@/hooks/use-system-settings';
// 管理端档期板组件按角色复用：非管理员传 canForceCancel=false 即纯只读（与 ScheduleOverview 同一模式）
import DebugSlotBoard from '../admin/schedule/components/debug/DebugSlotBoard';
import CreateDebugBookingTab from './CreateDebugBookingTab';
import MyDebugBookingsTab from './MyDebugBookingsTab';
import MyDebugScheduleTab from './MyDebugScheduleTab';
import MyDebugTasksTab from './MyDebugTasksTab';

type DebugTab = 'create' | 'mine' | 'schedule' | 'tasks' | 'board';

function parseTab(raw: string | null): DebugTab | null {
  if (
    raw === 'create' ||
    raw === 'mine' ||
    raw === 'schedule' ||
    raw === 'tasks' ||
    raw === 'board'
  ) {
    return raw;
  }
  return null;
}

/** 可看「调试档期」板的角色：调试业务相关方全员（板数据接口本就登录可见，此处只做 UI 门） */
const BOARD_ROLES: ReadonlySet<string> = new Set([
  'operator',
  'debug_leader',
  'debug_technician',
  'admin',
]);

/**
 * 调试预约页。
 *
 * 三种视角按角色分流，互不混看：
 * - 调试师（非管理员）：「我的排班」（默认，本人九档）+「我的调试任务」确认台——
 *   他不发起预约，也不看运营的预约列表；
 * - 运营／经纪人：发起预约 + 我的调试预约；
 * - 管理员：两者都有，**但不走调试师的确认台**（补录走管理端待确认列表，保留审计口径）。
 *
 * 「调试档期」板（调试师 × 九档全景）对调试业务相关方全员可见：
 * 运营/组长只读，管理员可强制取消。
 */
const DebugBookingPage: FC = () => {
  const [searchParams, setSearchParams] = useSearchParams();
  const rawTab = parseTab(searchParams.get('tab'));
  const tab: DebugTab = rawTab ?? 'create';
  const { roles, permissions, isAuthorizing } = useMyRoles();
  const { loadedSettings } = useSystemSettings();

  const isTechnicianOnly =
    roles.includes('debug_technician') && !roles.includes('admin');
  const canCreate =
    hasPermission(permissions, 'debug_booking.create') &&
    loadedSettings?.enableDebugBooking === true;
  const canViewBoard = roles.some((role) => BOARD_ROLES.has(role));
  const isAdmin = roles.includes('admin');

  const handleTabChange = (next: string) => {
    const target = parseTab(next);
    if (!target || (target === 'create' && !canCreate)) return;
    setSearchParams(
      (prev) => {
        const params = new URLSearchParams(prev);
        params.set('tab', target);
        return params;
      },
      { replace: true },
    );
  };

  if (isAuthorizing) {
    return <div className="min-h-[200px]" />;
  }

  // 调试师：未显式选「我的调试任务」「调试档期」时一律落在「我的排班」
  const technicianTab: DebugTab =
    tab === 'tasks' || tab === 'board' ? tab : 'schedule';
  const effectiveTab: DebugTab = isTechnicianOnly
    ? technicianTab
    : !canCreate && tab === 'create'
      ? 'mine'
      : tab;

  return (
    <div className="space-y-6">
      <h1 className="sr-only">调试预约</h1>
      <Tabs value={effectiveTab} onValueChange={handleTabChange}>
        <TabsList>
          {isTechnicianOnly ? (
            <>
              <TabsTrigger value="schedule">我的排班</TabsTrigger>
              <TabsTrigger value="tasks">我的调试任务</TabsTrigger>
              {canViewBoard && (
                <TabsTrigger value="board">调试档期</TabsTrigger>
              )}
            </>
          ) : (
            <>
              {canCreate && <TabsTrigger value="create">发起预约</TabsTrigger>}
              <TabsTrigger value="mine">我的调试预约</TabsTrigger>
              {canViewBoard && (
                <TabsTrigger value="board">调试档期</TabsTrigger>
              )}
            </>
          )}
        </TabsList>

        {isTechnicianOnly ? (
          <>
            <TabsContent value="schedule" className="mt-4">
              <MyDebugScheduleTab />
            </TabsContent>
            <TabsContent value="tasks" className="mt-4">
              <MyDebugTasksTab />
            </TabsContent>
          </>
        ) : (
          <>
            {canCreate && (
              <TabsContent value="create" className="mt-4">
                <CreateDebugBookingTab />
              </TabsContent>
            )}
            <TabsContent value="mine" className="mt-4">
              <MyDebugBookingsTab />
            </TabsContent>
          </>
        )}
        {canViewBoard && (
          <TabsContent value="board" className="mt-4">
            <DebugSlotBoard canForceCancel={isAdmin} />
          </TabsContent>
        )}
      </Tabs>
    </div>
  );
};

export default DebugBookingPage;
