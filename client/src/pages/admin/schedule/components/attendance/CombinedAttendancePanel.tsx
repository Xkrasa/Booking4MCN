import React from 'react';
import CombinedPanel, { type CombinedPanelTab } from '../combined-panel/CombinedPanel';
import LiveAttendancePanel from './LiveAttendancePanel';
import MakeupAttendance from './MakeupAttendance';

const TABS: CombinedPanelTab[] = [
  { value: 'live', label: '直播考勤', content: <LiveAttendancePanel /> },
  { value: 'makeup', label: '妆造考勤', content: <MakeupAttendance /> },
];

const CombinedAttendancePanel: React.FC = () => (
  <CombinedPanel
    title="考勤管理"
    description="直播考勤自动判定/人工修订与妆造到岗录入"
    defaultTab="live"
    tabs={TABS}
  />
);

export default CombinedAttendancePanel;
