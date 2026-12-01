import { useEffect } from 'react';
import { useLocation, useSearchParams } from 'react-router-dom';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import CreateBookingTab from './CreateBookingTab';
import MyBookingsTab from './MyBookingsTab';

type StreamerTab = 'create' | 'mine';

function parseTab(raw: string | null): StreamerTab {
  return raw === 'mine' ? 'mine' : 'create';
}

const StreamerBookingPage = () => {
  const location = useLocation();
  const [searchParams, setSearchParams] = useSearchParams();
  const activeTab = parseTab(searchParams.get('tab'));

  const handleTabChange = (next: string) => {
    const target = parseTab(next);
    setSearchParams(
      (prev) => {
        const params = new URLSearchParams(prev);
        if (target === 'create') {
          params.delete('tab');
        } else {
          params.set('tab', target);
        }
        return params;
      },
      { replace: true },
    );
  };

  useEffect(() => {
    if (location.state && (location.state as { presetDate?: string }).presetDate) {
      setSearchParams(
        (prev) => {
          const params = new URLSearchParams(prev);
          params.delete('tab');
          return params;
        },
        { replace: true },
      );
    }
  }, [location.state, setSearchParams]);

  return (
    <div className="space-y-6">
      <h1 className="sr-only">直播间预约</h1>
      <Tabs value={activeTab} onValueChange={handleTabChange} className="w-full">
        <TabsList>
          <TabsTrigger value="create">发起预约</TabsTrigger>
          <TabsTrigger value="mine">我的预约</TabsTrigger>
        </TabsList>
        <TabsContent value="create" className="mt-4">
          <CreateBookingTab />
        </TabsContent>
        <TabsContent value="mine" className="mt-4">
          <MyBookingsTab />
        </TabsContent>
      </Tabs>
    </div>
  );
};

export default StreamerBookingPage;
