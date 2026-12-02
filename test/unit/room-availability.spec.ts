import { evaluateRoomsAvailability } from '@shared/room-availability';
import type { MaintenanceBlock } from '@shared/room-maintenance';

describe('房间时段反查可用性（evaluateRoomsAvailability / OPT-05）', () => {
  const rooms = [
    { id: 'r1', name: '直播间1', floor: '3F' },
    { id: 'r2', name: '直播间2', floor: '3F' },
    { id: 'r3', name: '直播间3', floor: '4F' },
    { id: 'r4', name: '直播间4', floor: '4F' },
  ];

  const maintenanceBlocks: MaintenanceBlock[] = [
    {
      id: 'm1',
      roomType: 'live',
      roomId: 'r4',
      roomName: '直播间4',
      startMinute: 18 * 60,
      endMinute: 22 * 60,
      maintenanceType: 'repair',
      reason: '灯光检修',
      contactPerson: null,
    },
  ];

  it('准确识别 free / partial / busy / maintenance 并按空闲优先排序', () => {
    const items = evaluateRoomsAvailability({
      date: '2026-12-10',
      hours: [18, 19, 20],
      rooms,
      bookings: [
        // r1 全占
        { roomId: 'r1', bookingDate: '2026-12-10', startHour: 18, endHour: 22 },
        // r2 部分占（19-20）
        { roomId: 'r2', bookingDate: '2026-12-10', startHour: 19, endHour: 20 },
        // r3 全空
      ],
      maintenanceBlocks,
    });

    expect(items.map((it) => [it.roomId, it.status])).toEqual([
      ['r3', 'free'],
      ['r2', 'partial'],
      ['r1', 'busy'],
      ['r4', 'maintenance'],
    ]);
    expect(items[0].summary).toBe('全部空闲');
    expect(items[1].freeHours).toEqual([18, 20]);
    expect(items[1].conflictHours).toEqual([19]);
  });

  it('前一日跨午夜延伸段压到本日凌晨时段时判定为 busy', () => {
    const items = evaluateRoomsAvailability({
      date: '2026-12-10',
      hours: [0, 1],
      rooms: [{ id: 'r1', name: '直播间1' }],
      bookings: [
        { roomId: 'r1', bookingDate: '2026-12-09', startHour: 22, endHour: 2 },
      ],
      maintenanceBlocks: [],
    });

    expect(items[0].status).toBe('busy');
    expect(items[0].conflictHours).toEqual([0, 1]);
  });
});
