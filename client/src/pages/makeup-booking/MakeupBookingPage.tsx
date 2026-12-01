import { type FC } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@client/src/components/ui/tabs';
import { useMyRoles } from '@/hooks/use-user-profile';
import { useSystemSettings } from '@/hooks/use-system-settings';
import CreateMakeupBookingTab from './CreateMakeupBookingTab';
import MyMakeupBookingsTab from './MyMakeupBookingsTab';

type MakeupTab = 'create' | 'mine';

function parseTab(raw: string | null): MakeupTab {
  return raw === 'mine' ? 'mine' : 'create';
}

const MakeupBookingPage: FC = () => {
  const [searchParams, setSearchParams] = useSearchParams();
  const tab = parseTab(searchParams.get('tab'));
  const { roles } = useMyRoles();
  const { loadedSettings } = useSystemSettings();
  // 妆造师仅可查看预约与提交妆造反馈，不可发起预约
  const isArtist = roles.includes('makeup_artist') && !roles.includes('admin');
  const canCreate = !isArtist && loadedSettings?.enableMakeupBooking === true;
  const effectiveTab: MakeupTab = !canCreate && tab === 'create' ? 'mine' : tab;

  const handleTabChange = (next: string) => {
    const target = parseTab(next);
    if (target === 'create' && !canCreate) return;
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

  return (
    <div className="space-y-6">
      <h1 className="sr-only">妆造师预约</h1>
      <Tabs value={effectiveTab} onValueChange={handleTabChange}>
        <TabsList>
          {canCreate && <TabsTrigger value="create">发起预约</TabsTrigger>}
          <TabsTrigger value="mine">我的预约</TabsTrigger>
        </TabsList>
        {canCreate && (
          <TabsContent value="create" className="mt-4">
            <CreateMakeupBookingTab />
          </TabsContent>
        )}
        <TabsContent value="mine" className="mt-4">
          <MyMakeupBookingsTab />
        </TabsContent>
      </Tabs>
    </div>
  );
};

export default MakeupBookingPage;
