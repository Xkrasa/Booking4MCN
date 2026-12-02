import React from 'react';
import { useSearchParams } from 'react-router-dom';
import { BellRing } from 'lucide-react';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs';
import { useMyRoles } from '@/hooks/use-user-profile';
import { usePendingApprovals } from '@/api/admin-panel-queries';
import ScheduleOverview from './components/schedule-overview/ScheduleOverview';
import ConflictLogPanel from './components/conflict-log/ConflictLogPanel';
import ApprovalPanel from './components/approval/ApprovalPanel';
import Dashboard from './components/dashboard/Dashboard';
import DataManagementSection from './components/DataManagementSection';
import { PanelErrorBoundary } from '@/components/panel-error-boundary';

type TopTab = 'overview' | 'dashboard' | 'data';

function parseTopTab(raw: string | null): TopTab {
  return raw === 'dashboard' || raw === 'data' ? raw : 'overview';
}

const AdminSchedulePage: React.FC = () => {
  const [searchParams, setSearchParams] = useSearchParams();
  const activeTab = parseTopTab(searchParams.get('tab'));
  const { roles } = useMyRoles();
  const isAdmin = roles.includes('admin');
  const isViewerOnly = roles.includes('branch_viewer') || roles.includes('team_leader');
  // 妆造师：仅开放排班总览日历（查档期 + 上传妆造图），隐藏数据看板/冲突日志等全部管理面板
  const isArtistUser = roles.includes('makeup_artist') && !isAdmin;

  // 非管理员仅能查看排班总览与数据看板（只读），管理类 tab 仅管理员可见
  const effectiveTab: TopTab = !isAdmin && activeTab === 'data' ? 'overview' : activeTab;
  const { data: pendingApprovals } = usePendingApprovals(isAdmin);
  const pendingCount = pendingApprovals?.length ?? 0;

  const handleTabChange = (next: string) => {
    const target = parseTopTab(next);
    setSearchParams(
      (prev) => {
        const params = new URLSearchParams(prev);
        if (target === 'overview') {
          params.delete('tab');
        } else {
          params.set('tab', target);
        }
        if (target !== 'data') {
          params.delete('section');
          params.delete('sub');
        }
        return params;
      },
      { replace: true },
    );
  };

  const handleJumpToApprovals = () => {
    if (effectiveTab !== 'overview') {
      handleTabChange('overview');
    }
    window.setTimeout(() => {
      document.getElementById('admin-approval-panel')?.scrollIntoView({
        behavior: 'smooth',
        block: 'start',
      });
    }, 50);
  };

  // 妆造师视图：仅渲染排班总览日历，不渲染任何 Tab 切换与管理面板
  if (isArtistUser) {
    return (
      <div className="space-y-6">
        <h1 className="sr-only">排班总览</h1>
        <PanelErrorBoundary title="排班总览没能显示">
          <ScheduleOverview />
        </PanelErrorBoundary>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <h1 className="sr-only">排班总览</h1>
      <Tabs value={effectiveTab} onValueChange={handleTabChange}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <TabsList>
            <TabsTrigger value="overview">
              排班总览
            </TabsTrigger>

            <TabsTrigger value="dashboard">
              数据看板
            </TabsTrigger>
            {isAdmin && (
              <TabsTrigger value="data">
                数据与系统管理
              </TabsTrigger>
            )}
          </TabsList>

          {isAdmin && pendingCount > 0 && (
            <button
              type="button"
              onClick={handleJumpToApprovals}
              className="inline-flex items-center gap-1.5 rounded-md border border-tone-attention-200 bg-tone-attention-50/80 px-2.5 py-1 text-xs font-semibold tabular-nums text-tone-attention-800 transition-colors hover:bg-tone-attention-100/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
            >
              <BellRing className="size-3.5" />
              <span>待审批 {pendingCount}</span>
            </button>
          )}
        </div>

        <TabsContent value="overview" className="space-y-6 mt-4">
          <PanelErrorBoundary title="排班总览没能显示">
            <ScheduleOverview />
          </PanelErrorBoundary>
          <PanelErrorBoundary title="审批与冲突日志没能显示">
            <div
              className={
                !isViewerOnly && isAdmin
                  ? 'grid grid-cols-1 lg:grid-cols-2 gap-6'
                  : 'space-y-6'
              }
            >
              {/* 负责人与组长仅只读查看排班总览与数据看板，不展示冲突日志 */}
              {!isViewerOnly && <ConflictLogPanel />}
              {isAdmin && (
                <div id="admin-approval-panel">
                  <ApprovalPanel />
                </div>
              )}
            </div>
          </PanelErrorBoundary>
        </TabsContent>

        <TabsContent value="dashboard" className="mt-4">
          <PanelErrorBoundary title="数据看板没能显示">
            <Dashboard />
          </PanelErrorBoundary>
        </TabsContent>

        {isAdmin && (
          <TabsContent value="data" className="mt-4">
            <PanelErrorBoundary title="管理与系统设置没能显示">
              <DataManagementSection />
            </PanelErrorBoundary>
          </TabsContent>
        )}

      </Tabs>
    </div>
  );
};

export default AdminSchedulePage;
