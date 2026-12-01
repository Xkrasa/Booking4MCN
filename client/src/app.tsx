import { Route, Routes } from 'react-router-dom';
import { lazy, Suspense } from 'react';
import { LoadingState } from '@/components/states/loading-state';

import Layout from './components/Layout';
import StreamerBookingPage from './pages/streamer-booking/StreamerBookingPage';
import LoginPage from './pages/login/LoginPage';
import NotFound from './pages/NotFound/NotFound';

const MakeupBookingPage = lazy(() => import('./pages/makeup-booking/MakeupBookingPage'));
const DebugBookingPage = lazy(() => import('./pages/debug-booking/DebugBookingPage'));
const AdminSchedulePage = lazy(() => import('./pages/admin/schedule/AdminSchedulePage'));
const LiveWallPage = lazy(() => import('./pages/live-wall/LiveWallPage'));

const RoutesComponent = () => {
  return (
    <Suspense fallback={<div className="p-6"><LoadingState variant="table" rows={6} /></div>}>
      <Routes>
        <Route path="login" element={<LoginPage />} />
        <Route element={<Layout />}>
          <Route index element={<StreamerBookingPage />} />
          <Route path="streamer-booking" element={<StreamerBookingPage />} />
          <Route path="makeup-booking" element={<MakeupBookingPage />} />
          <Route path="debug-booking" element={<DebugBookingPage />} />
          <Route path="admin/schedule" element={<AdminSchedulePage />} />
        </Route>
        {/* 直播间大屏：刻意在 Layout 之外——无导航、可全屏投屏；页面自带权限与失败态守卫 */}
        <Route path="live-wall" element={<LiveWallPage />} />
        <Route path="*" element={<NotFound />} />
      </Routes>
    </Suspense>
  );
};

export default RoutesComponent;
