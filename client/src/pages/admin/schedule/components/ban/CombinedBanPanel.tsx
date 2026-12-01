import React from 'react';
import CombinedPanel, { type CombinedPanelTab } from '../combined-panel/CombinedPanel';
import LiveBanPanel from '../live-ban/LiveBanPanel';
import MakeupBanPanel from '../makeup-ban/MakeupBanPanel';
import CancelLogPanel from '../cancel-log/CancelLogPanel';
import StreamerLedgerPanel from './StreamerLedgerPanel';

const TABS: CombinedPanelTab[] = [
  { value: 'live-ban', label: '直播间封禁', content: <LiveBanPanel /> },
  { value: 'makeup-ban', label: '妆造封禁', content: <MakeupBanPanel /> },
  { value: 'cancel-log', label: '取消记录', content: <CancelLogPanel /> },
  // 主播维度全量视图（直播 + 妆造双域）：封禁到期/派生消失后，历史违约场次仍可查、仍可逐场豁免
  { value: 'ledger', label: '履约台账', content: <StreamerLedgerPanel /> },
];

const CombinedBanPanel: React.FC = () => (
  <CombinedPanel
    title="封禁与风控管理"
    description="直播间/妆造封禁阶梯、三域取消记录与主播双域履约台账"
    defaultTab="live-ban"
    tabs={TABS}
  />
);

export default CombinedBanPanel;
