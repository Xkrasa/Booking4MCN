import React from 'react';
import CombinedPanel, { type CombinedPanelTab } from '../combined-panel/CombinedPanel';
import StaffPanel from './StaffPanel';
import ResourcePanel from './ResourcePanel';

const TABS: CombinedPanelTab[] = [
  { value: 'staff', label: '人员与角色', content: <StaffPanel /> },
  { value: 'resources', label: '排班资源', content: <ResourcePanel /> },
];

const CombinedBaseDataPanel: React.FC = () => (
  <CombinedPanel
    title="基础数据管理"
    description="人员角色与排班资源的基础配置"
    defaultTab="staff"
    tabs={TABS}
  />
);

export default CombinedBaseDataPanel;
