import { useState } from "react";
import { Outlet, NavLink, useLocation, Navigate, useNavigate } from "react-router-dom";
import { useAuthActions, useCurrentUserProfile } from "@/hooks/use-auth-session";
import { useSystemSettings } from "@/hooks/use-system-settings";
import { logger } from "@/lib/logger";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Check, Eye, KeyRound, Menu, X } from "lucide-react";
import { toast } from "sonner";
import { ChangePasswordDialog } from "@/components/ChangePasswordDialog";
import { InAppNotificationBell } from "@/components/InAppNotificationBell";
import { UserAvatarThumb } from "@/components/UserAvatarThumb";
import { AdminOnboardingBanner } from "@/components/AdminOnboardingBanner";
import {
  hasPermission,
  useMyRealProfile,
  useMyRoles,
  useSimulatedRole,
} from '@/hooks/use-user-profile';
import type { UserPermission } from '@shared/user-profile';
import {
  SIMULATED_ROLE_OPTIONS,
  setSimulatedRole,
  simulatedRoleLabel,
} from '@/lib/role-simulation';

type NavItem = { path: string; label: string; permission?: UserPermission };

// 入口自带所需权限点位（只登记真正有门的入口）：不再靠「路径是否属于只读管理页」去推断，
// 否则「大屏要 live_wall.read」会被 schedule.read 的通用规则静默顶替。
// 没登记 permission 的入口与之前一样，只看角色过滤。
const NAV_ITEMS: readonly NavItem[] = [
  { path: "/streamer-booking", label: "直播间预约" },
  { path: "/makeup-booking", label: "妆造师预约" },
  { path: "/debug-booking", label: "调试预约" },
  { path: "/admin/schedule", label: "排班总览", permission: "schedule.read" },
  { path: "/live-wall", label: "直播间大屏", permission: "live_wall.read" },
];

const GUEST_AVATAR = "/favicon.svg";

const Layout = () => {
  const userInfo = useCurrentUserProfile();
  const { settings } = useSystemSettings();
  const { logout } = useAuthActions();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [logoutDialogOpen, setLogoutDialogOpen] = useState(false);
  const [changePasswordOpen, setChangePasswordOpen] = useState(false);
  const { roles, permissions, isAuthorizing } = useMyRoles();
  // 角色模拟（仅真实管理员可用）：真实身份另走一路，不受模拟覆盖影响
  const realProfile = useMyRealProfile();
  const isRealAdmin = Boolean((realProfile.data?.roles ?? []).includes('admin'));
  const simulatedRole = useSimulatedRole();

  const isGuest = !userInfo.user_id;
  const displayName = isGuest ? "游客" : userInfo.name;
  const displayAvatar = isGuest ? GUEST_AVATAR : userInfo.avatar;
  // 服务端 profile 是角色事实源；负责人与组长仅可查看排班总览与数据看板。
  const isViewerOnly = roles.includes('branch_viewer') || roles.includes('team_leader');
  // 妆造师仅开放「排班总览」查阅 + 妆造图上传。
  const makeupArtistOnly = !isViewerOnly && roles.includes('makeup_artist');
  // 调试师侧只有「调试确认」一件事，落地到调试页的任务台（管理员不走此入口，另有后台）
  const debugTechnicianOnly =
    !isViewerOnly &&
    !makeupArtistOnly &&
    roles.includes('debug_technician') &&
    !roles.includes('admin');
  // 线上调试组长（2026-10-13）：只看调试预约页（档期 + 预约），其他功能一律没有。
  // 与调试师同构：都不给直播/妆造/排班总览入口，但组长落在「发起预约 + 我的调试预约」。
  const debugLeaderOnly =
    !isViewerOnly &&
    !makeupArtistOnly &&
    !debugTechnicianOnly &&
    roles.includes('debug_leader') &&
    !roles.includes('admin');
  // 入口可见性：负责人/组长只看排班总览，调试师与线上调试组长只看调试预约，其余角色可见全部入口。
  // 排班总览额外要求 `schedule.read` —— 与后端守卫同一份权限清单，避免"前端按角色、
  // 后端无门"的两套口径（线上调试组长正是被这条挡住的角色）。
  const baseNavItems = isViewerOnly
    ? NAV_ITEMS.filter(
        (item) => item.path === "/admin/schedule" || item.path === "/live-wall",
      )
    : makeupArtistOnly
      ? NAV_ITEMS.filter((item) => item.path === "/admin/schedule")
      : debugTechnicianOnly || debugLeaderOnly
        ? NAV_ITEMS.filter((item) => item.path === "/debug-booking")
        : NAV_ITEMS;
  const visibleNavItems = baseNavItems.filter((item) => {
    if (item.path === "/makeup-booking" && !settings.enableMakeupBooking) {
      return false;
    }
    if (item.path === "/debug-booking" && !settings.enableDebugBooking) {
      return false;
    }
    if (item.path === "/live-wall" && !settings.enableLiveWall) {
      return false;
    }
    return !item.permission || hasPermission(permissions, item.permission);
  });

  // profile 加载中不判定角色（避免角色闪现/错误放行），渲染顶栏外壳与轻量骨架防白屏
  if (isAuthorizing || userInfo.isLoading) {
    return (
      <div className="min-h-screen min-h-dvh bg-background">
        <header className="sticky top-0 z-50 border-b border-border bg-card print:hidden">
          <div className="max-w-[1400px] mx-auto px-4 md:px-6 h-14 flex items-center justify-between gap-4">
            <div className="flex items-center gap-2.5 shrink-0">
              <div className="size-6 rounded-md bg-muted animate-pulse" />
              <div className="h-4 w-24 rounded bg-muted animate-pulse" />
            </div>
            <div className="hidden md:flex items-center gap-2">
              <div className="h-7 w-20 rounded-md bg-muted animate-pulse" />
              <div className="h-7 w-20 rounded-md bg-muted animate-pulse" />
              <div className="h-7 w-20 rounded-md bg-muted animate-pulse" />
            </div>
            <div className="size-7 rounded-full bg-muted animate-pulse" />
          </div>
        </header>
        <main className="max-w-[1400px] mx-auto px-4 md:px-6 py-6 md:py-8">
          <div className="space-y-4">
            <div className="h-8 w-52 rounded-md bg-muted animate-pulse" />
            <div className="h-64 w-full rounded-lg border border-border bg-card animate-pulse" />
          </div>
        </main>
      </div>
    );
  }

  // 未登录且非加载态时跳转至本地登录页
  if (!userInfo.isLoading && !userInfo.user_id) {
    return <Navigate to="/login" replace />;
  }

  // 路由守卫：负责人/组长可访问排班总览与大屏，妆造师仅排班总览，其余一律重定向
  if (isViewerOnly || makeupArtistOnly) {
    const allowed =
      pathname.startsWith("/admin/schedule") ||
      (isViewerOnly && pathname.startsWith("/live-wall"));
    if (!allowed) {
      return <Navigate to="/admin/schedule" replace />;
    }
  }

  // 调试师 / 线上调试组长登录后落到调试预约页
  if ((debugTechnicianOnly || debugLeaderOnly) && !pathname.startsWith("/debug-booking")) {
    return <Navigate to="/debug-booking" replace />;
  }



  const handleLogout = async () => {
    try {
      await logout();
      navigate("/login", { replace: true });
    } catch (err) {
      logger.error("退出登录异常:", err instanceof Error ? err.message : String(err));
      toast.error("退出登录失败，请重试");
    }
  };

  const handleLogin = () => {
    navigate("/login");
  };

  const navLinkClass = (isActive: boolean) =>
    `px-3.5 py-1.5 rounded-md text-sm font-medium transition-colors ${
      isActive
        ? "bg-primary text-tone-neutral-50 shadow-xs font-semibold"
        : "text-muted-foreground hover:text-foreground hover:bg-tone-neutral-100/80"
    }`;

  return (
    <div className="min-h-screen min-h-dvh bg-background">
      <header className="sticky top-0 z-50 border-b border-border bg-card print:hidden">
        <div className="max-w-[1400px] mx-auto px-4 md:px-6 h-14 flex items-center justify-between gap-4">
          <div className="flex items-center gap-2.5 shrink-0">
            <span
              aria-hidden="true"
              className="flex size-6 items-center justify-center rounded-md bg-primary text-primary-foreground"
            >
              <svg
                viewBox="0 0 20 20"
                fill="none"
                xmlns="http://www.w3.org/2000/svg"
                className="size-3.5"
              >
                <rect
                  x="2.5"
                  y="3.5"
                  width="15"
                  height="13"
                  rx="2"
                  stroke="currentColor"
                  strokeWidth="1.6"
                />
                <path
                  d="M2.5 7.5H17.5M7.5 7.5V16.5"
                  stroke="currentColor"
                  strokeWidth="1.5"
                />
                <rect x="9.5" y="9.5" width="5.5" height="2.5" rx="0.75" fill="currentColor" />
              </svg>
            </span>
            <span className="font-bold text-foreground text-sm tracking-tight">
              {settings.organizationName}
            </span>
          </div>

          <nav className="hidden md:flex items-center gap-1">
            {visibleNavItems.map((item) => (
              <NavLink
                key={item.path}
                to={item.path}
                className={({ isActive }) => navLinkClass(isActive)}
              >
                <span>{item.label}</span>
              </NavLink>
            ))}
          </nav>

          <div className="flex items-center gap-2 shrink-0">
            {/* 角色视角切换（仅真实管理员）：进入其他角色的权限下查看效果、发现问题 */}
            {isRealAdmin && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <button
                    type="button"
                    className={
                      simulatedRole
                        ? "flex items-center gap-1.5 rounded-md border border-tone-attention-300 bg-tone-attention-50 px-2.5 py-1.5 text-xs font-medium text-tone-attention-900 transition-colors hover:bg-tone-attention-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                        : "flex items-center gap-1.5 rounded-md border border-border px-2.5 py-1.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                    }
                    aria-label="切换角色视角"
                  >
                    <Eye className="size-3.5" />
                    <span className="hidden sm:inline">
                      {simulatedRole
                        ? `视角：${simulatedRoleLabel(simulatedRole)}`
                        : "管理员视角"}
                    </span>
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuLabel>以其他角色视角预览</DropdownMenuLabel>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onClick={() => setSimulatedRole(null)}>
                    <span className="flex-1">管理员（真实视角）</span>
                    {!simulatedRole && <Check className="size-3.5" />}
                  </DropdownMenuItem>
                  {SIMULATED_ROLE_OPTIONS.map((option) => (
                    <DropdownMenuItem
                      key={option.value}
                      onClick={() => setSimulatedRole(option.value)}
                    >
                      <span className="flex-1">{option.label}</span>
                      {simulatedRole === option.value && (
                        <Check className="size-3.5" />
                      )}
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuContent>
              </DropdownMenu>
            )}

            {!isGuest && Boolean(userInfo.user_id) && (
              <InAppNotificationBell enabled />
            )}

            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  className="flex items-center gap-2 rounded-md hover:bg-accent p-1 pr-2 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                  aria-label={`用户菜单：${displayName}`}
                >
                  <UserAvatarThumb src={displayAvatar} name={displayName} />
                  <span className="text-xs font-medium text-foreground hidden sm:inline">
                    {displayName}
                  </span>
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuLabel>
                  <div className="flex flex-col">
                    <span className="font-medium text-xs text-foreground">{displayName}</span>
                    {userInfo.email && (
                      <span className="text-xs text-muted-foreground">{userInfo.email}</span>
                    )}
                  </div>
                </DropdownMenuLabel>
                <DropdownMenuSeparator />
                {isGuest ? (
                  <DropdownMenuItem onClick={handleLogin}>
                    登录
                  </DropdownMenuItem>
                ) : (
                  <>
                    <DropdownMenuItem onClick={() => setChangePasswordOpen(true)}>
                      <KeyRound className="size-3.5" />
                      修改密码
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      onClick={() => setLogoutDialogOpen(true)}
                      className="text-destructive focus:text-destructive text-xs"
                    >
                      退出登录
                    </DropdownMenuItem>
                  </>
                )}
              </DropdownMenuContent>
            </DropdownMenu>

            <button
              type="button"
              className="md:hidden p-2 rounded-md hover:bg-accent text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
              onClick={() => setMobileMenuOpen(!mobileMenuOpen)}
              aria-label="菜单"
              aria-expanded={mobileMenuOpen}
              aria-controls="mobile-primary-nav"
            >
              {mobileMenuOpen ? <X className="size-5" /> : <Menu className="size-5" />}
            </button>
          </div>
        </div>

        <div
          id="mobile-primary-nav"
          className={`md:hidden grid transition-[grid-template-rows,opacity] duration-150 ease-out ${
            mobileMenuOpen ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0 pointer-events-none'
          }`}
          aria-hidden={!mobileMenuOpen}
        >
          <nav className="overflow-hidden border-t border-border bg-card px-4 flex flex-col gap-1">
            <div className="py-3 flex flex-col gap-1">
              {visibleNavItems.map((item) => (
                <NavLink
                  key={item.path}
                  to={item.path}
                  tabIndex={mobileMenuOpen ? undefined : -1}
                  onClick={() => setMobileMenuOpen(false)}
                  className={({ isActive }) =>
                    `px-4 py-2.5 rounded-md text-sm font-medium transition-colors ${
                      isActive
                        ? "bg-primary text-tone-neutral-50 font-semibold"
                        : "text-muted-foreground hover:text-foreground hover:bg-tone-neutral-100/80"
                    }`
                  }
                >
                  <span>{item.label}</span>
                </NavLink>
              ))}
            </div>
          </nav>
        </div>
      </header>

      {/* 模拟横幅：常驻提示 + 一键退出（模拟态下写操作被请求层统一阻止） */}
      {simulatedRole && (
        <div className="border-b border-tone-attention-200 bg-tone-attention-50">
          <div className="max-w-[1400px] mx-auto px-4 md:px-6 py-2 flex items-center justify-between gap-3">
            <p className="text-xs text-tone-attention-900">
              正在以「{simulatedRoleLabel(simulatedRole)}」视角预览（只读，不保存修改；验证拦截规则请用「以运营身份预演」）。
            </p>
            <button
              type="button"
              onClick={() => setSimulatedRole(null)}
              className="shrink-0 text-xs font-medium text-tone-attention-900 underline underline-offset-2 hover:text-tone-attention-950"
            >
              退出模拟
            </button>
          </div>
        </div>
      )}

      <main className="max-w-[1400px] mx-auto px-4 md:px-6 py-6 md:py-8">
        <AdminOnboardingBanner
          enabled={
            isRealAdmin &&
            !simulatedRole &&
            (pathname === "/" ||
              pathname.startsWith("/streamer-booking") ||
              pathname.startsWith("/admin/schedule"))
          }
        />
        <Outlet />
      </main>

      <ChangePasswordDialog open={changePasswordOpen} onOpenChange={setChangePasswordOpen} />

      <AlertDialog open={logoutDialogOpen} onOpenChange={setLogoutDialogOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>确认退出登录？</AlertDialogTitle>
            <AlertDialogDescription>
              退出后需要重新登录才能继续使用。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction onClick={handleLogout}>
              确认退出
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
};

export default Layout;
