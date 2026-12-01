import React from 'react';
import CombinedPanel, { type CombinedPanelTab } from '../combined-panel/CombinedPanel';
import AwaitingConfirmationPanel from './AwaitingConfirmationPanel';
import FeedbackGapsPanel from './FeedbackGapsPanel';
import BanAppealPanel from './BanAppealPanel';

const TABS: CombinedPanelTab[] = [
  { value: 'pending', label: '待确认档期', content: <AwaitingConfirmationPanel /> },
  { value: 'gaps', label: '反馈缺失', content: <FeedbackGapsPanel /> },
  { value: 'appeal', label: '调试封禁与申诉', content: <BanAppealPanel /> },
];

const CombinedDebugBookingPanel: React.FC = () => (
  <CombinedPanel
    title="调试预约管理"
    description="待确认调试档期、反馈缺失清单与调试运营封禁申诉"
    defaultTab="pending"
    tabs={TABS}
  />
);

export default CombinedDebugBookingPanel;
