import React from 'react';
import { useSearchParams } from 'react-router-dom';
import { Card } from '@/components/ui/card';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs';

export interface CombinedPanelTab {
  value: string;
  label: string;
  content: React.ReactNode;
}

/**
 * 「数据与系统管理」页签下合并分组面板的共用外壳。
 *
 * 与顶栏横向子导航配合，通过 URL 查询参数 `sub` 保持二级页签状态，
 * 刷新或复制链接可直接还原当前面板。
 */
const CombinedPanel: React.FC<{
  title?: string;
  description?: string;
  defaultTab: string;
  tabs: CombinedPanelTab[];
}> = ({ defaultTab, tabs }) => {
  const [searchParams, setSearchParams] = useSearchParams();
  const subParam = searchParams.get('sub');
  const activeTab =
    subParam && tabs.some((t: CombinedPanelTab) => t.value === subParam)
      ? subParam
      : defaultTab;

  const handleTabChange = (next: string) => {
    setSearchParams(
      (prev) => {
        const params = new URLSearchParams(prev);
        if (next === defaultTab) {
          params.delete('sub');
        } else {
          params.set('sub', next);
        }
        return params;
      },
      { replace: true },
    );
  };

  return (
    <Card className="rounded-lg border border-border bg-card shadow-xs p-4 sm:p-5">
      <Tabs value={activeTab} onValueChange={handleTabChange}>
        <TabsList>
          {tabs.map((t: CombinedPanelTab) => (
            <TabsTrigger key={t.value} value={t.value}>
              {t.label}
            </TabsTrigger>
          ))}
        </TabsList>
        {tabs.map((t: CombinedPanelTab) => (
          <TabsContent key={t.value} value={t.value} className="pt-4">
            {t.content}
          </TabsContent>
        ))}
      </Tabs>
    </Card>
  );
};

export default CombinedPanel;
