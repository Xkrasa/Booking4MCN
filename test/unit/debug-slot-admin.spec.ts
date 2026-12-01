import type { PostgresJsDatabase } from '@server/platform';
import { BadRequestException } from '@nestjs/common';
import { fake } from '../helpers/test-doubles';
import {
  debugBooking,
  debugSlotOpening,
} from '@server/database/schema';
import type { RoomMaintenanceService } from '@server/modules/room-maintenance/room-maintenance.service';
import {
  batchToggleAdminDebugSlots,
  getAdminDebugSlotBoard,
  toggleAdminDebugSlot,
} from '@server/modules/debug-booking/debug-slot-admin';
import { resetStaffSnapshotForTests } from '@server/common/staff-registry';
import { seedDefaultStaffRoster } from './support/staff-roster';
import type { AdminDebugSlotState } from '@shared/debug-booking';

/**
 * 管理端调试档位开关（工作日全员开放、周末默认休息）。
 *
 * 只验证「动作写到了哪张表 / 哪条记录」，不重复验证维保内部的时段计算——
 * 那部分由 room-maintenance 自己的用例守。
 */

const MONDAY = '2026-11-16';
const SATURDAY = '2026-11-21';

interface DepsOptions {
  openings?: Array<{ technicianId: string; slotIndex: number }>;
  booked?: Array<{ technicianId: string; slotIndex: number }>;
  paused?: Record<string, number[]>;
  pauses?: Array<{
    id: string;
    startDate: string;
    endDate: string;
    startMinute: number;
    endMinute: number;
    maintenanceType: 'leave';
    reason: string;
    contactPerson: null;
  }>;
}

function makeDeps(options: DepsOptions = {}): {
  deps: { db: PostgresJsDatabase; maintenance: RoomMaintenanceService };
  inserted: Array<Record<string, unknown>>;
  finished: string[];
  reopened: Array<{ roomId: string; date: string; startMinute: number; endMinute: number }>;
  created: Array<Record<string, unknown>>;
} {
  const inserted: Array<Record<string, unknown>> = [];
  const finished: string[] = [];
  const reopened: Array<{ roomId: string; date: string; startMinute: number; endMinute: number }> = [];
  const created: Array<Record<string, unknown>> = [];
  const openingRows = options.openings ?? [];
  const bookingRows = options.booked ?? [];

  const chain: Record<string, unknown> = {};
  let selected: unknown[] = [];
  Object.assign(chain, {
    from: (table: unknown) => {
      selected =
        table === debugSlotOpening
          ? openingRows
          : table === debugBooking
            ? bookingRows
            : [];
      return chain;
    },
    where: () => chain,
    limit: () => chain,
    then: (resolve: (value: unknown[]) => unknown) =>
      Promise.resolve(selected).then(resolve),
  });

  const db = fake<PostgresJsDatabase>({
    select: () => chain,
    insert: () => ({
      values: (values: Record<string, unknown>) => {
        inserted.push(values);
        return { onConflictDoNothing: async () => undefined };
      },
    }),
    delete: () => ({
      where: () => ({
        returning: async () => [{ id: 'opening-1' }],
      }),
    }),
  } as unknown as PostgresJsDatabase);

  const maintenance = fake<RoomMaintenanceService>({
    listPausedDebugSlots: async (technicianId: string) =>
      options.paused?.[technicianId] ?? [],
    listDebugPauses: async () => options.pauses ?? [],
    finishMaintenance: async (id: string) => {
      finished.push(id);
      return { success: true, message: 'ok' };
    },
    reopenSlotRange: async (
      _roomType: unknown,
      roomId: string,
      date: string,
      startMinute: number,
      endMinute: number,
    ) => {
      reopened.push({ roomId, date, startMinute, endMinute });
      return 1;
    },
    createMaintenance: async (body: Record<string, unknown>) => {
      created.push(body);
      return { success: true, message: 'ok' };
    },
  });

  return { deps: { db, maintenance }, inserted, finished, reopened, created };
}

describe('管理端调试档位板', () => {
  beforeEach(() => {
    resetStaffSnapshotForTests();
    seedDefaultStaffRoster();
  });
  afterAll(() => {
    resetStaffSnapshotForTests();
  });

  it('工作日：全员开放，已预约与已暂停各自标注', async () => {
    const { deps } = makeDeps({
      booked: [{ technicianId: 'debug_a', slotIndex: 2 }],
      paused: { debug_b: [3] },
    });
    const board = await getAdminDebugSlotBoard(deps, MONDAY);
    expect(board.workingDay).toBe(true);
    expect(board.technicians.map((t) => t.technicianId)).toEqual([
      'debug_a',
      'debug_b',
    ]);
    const a = board.technicians.find((t) => t.technicianId === 'debug_a');
    const b = board.technicians.find((t) => t.technicianId === 'debug_b');
    const stateOf = (
      slots: Array<{ slotIndex: number; state: AdminDebugSlotState }>,
      index: number,
    ) => slots.find((slot) => slot.slotIndex === index)?.state;
    expect(stateOf(a?.slots ?? [], 2)).toBe('booked');
    expect(stateOf(a?.slots ?? [], 1)).toBe('open');
    expect(stateOf(b?.slots ?? [], 3)).toBe('suspended');
  });

  it('周末：未加开时全部为休息', async () => {
    const { deps } = makeDeps();
    const board = await getAdminDebugSlotBoard(deps, SATURDAY);
    expect(board.workingDay).toBe(false);
    const states = board.technicians.flatMap((t) =>
      t.slots.map((slot) => slot.state),
    );
    expect(new Set(states)).toEqual(new Set(['closed']));
  });
});

describe('管理端切换调试档位', () => {
  beforeEach(() => {
    resetStaffSnapshotForTests();
    seedDefaultStaffRoster();
  });
  afterAll(() => {
    resetStaffSnapshotForTests();
  });

  const actor = { userId: 'u-admin', userName: '管理员乙' };

  it('工作日开放 → 写调休维保（精确覆盖该档）', async () => {
    const { deps, created } = makeDeps();
    const res = await toggleAdminDebugSlot(
      deps,
      { date: MONDAY, technicianId: 'debug_a', slotIndex: 1 },
      actor,
    );
    expect(res.state).toBe('suspended');
    expect(created).toHaveLength(1);
    expect(created[0]).toMatchObject({
      roomType: 'debug',
      roomId: 'debug_a',
      startDate: MONDAY,
      endDate: MONDAY,
      startMinute: 900,
      endMinute: 960,
      maintenanceType: 'leave',
    });
    expect(String(created[0].reason)).toContain('管理员乙');
  });

  it('已暂停的档位 → 调用精准裁剪放开该档，恢复开放', async () => {
    const { deps, reopened } = makeDeps({
      paused: { debug_a: [1] },
      pauses: [
        {
          id: 'pause-1',
          startDate: MONDAY,
          endDate: MONDAY,
          startMinute: 900,
          endMinute: 960,
          maintenanceType: 'leave',
          reason: '管理员关闭调试档期',
          contactPerson: null,
        },
      ],
    });
    const res = await toggleAdminDebugSlot(
      deps,
      { date: MONDAY, technicianId: 'debug_a', slotIndex: 1 },
      actor,
    );
    expect(res.state).toBe('open');
    expect(reopened).toEqual([
      { roomId: 'debug_a', date: MONDAY, startMinute: 900, endMinute: 960 },
    ]);
  });

  it('跨档维保覆盖时只放开目标档位，不整条结束', async () => {
    const { deps, finished, reopened } = makeDeps({
      paused: { debug_a: [1] },
      pauses: [
        {
          id: 'pause-wide',
          startDate: MONDAY,
          endDate: MONDAY,
          startMinute: 900,
          endMinute: 1080,
          maintenanceType: 'leave',
          reason: '半天调休',
          contactPerson: null,
        },
      ],
    });
    const res = await toggleAdminDebugSlot(
      deps,
      { date: MONDAY, technicianId: 'debug_a', slotIndex: 1 },
      actor,
    );
    expect(res.state).toBe('open');
    expect(finished).toHaveLength(0);
    expect(reopened).toEqual([
      { roomId: 'debug_a', date: MONDAY, startMinute: 900, endMinute: 960 },
    ]);
  });

  it('周末休息 → 写加开记录', async () => {
    const { deps, inserted } = makeDeps();
    const res = await toggleAdminDebugSlot(
      deps,
      { date: SATURDAY, technicianId: 'debug_a', slotIndex: 4 },
      actor,
    );
    expect(res.state).toBe('open');
    expect(inserted[0]).toMatchObject({
      bookingDate: SATURDAY,
      technicianId: 'debug_a',
      slotIndex: 4,
    });
  });

  it('周末已加开 → 删除加开，回到休息', async () => {
    const { deps } = makeDeps({
      openings: [{ technicianId: 'debug_a', slotIndex: 4 }],
    });
    const res = await toggleAdminDebugSlot(
      deps,
      { date: SATURDAY, technicianId: 'debug_a', slotIndex: 4 },
      actor,
    );
    expect(res.state).toBe('closed');
  });

  it('已预约的档位不可调整', async () => {
    const { deps } = makeDeps({
      booked: [{ technicianId: 'debug_a', slotIndex: 1 }],
    });
    await expect(
      toggleAdminDebugSlot(
        deps,
        { date: MONDAY, technicianId: 'debug_a', slotIndex: 1 },
        actor,
      ),
    ).rejects.toThrow('已被预约');
  });
});

describe('管理端批量切换调试档位', () => {
  beforeEach(() => {
    resetStaffSnapshotForTests();
    seedDefaultStaffRoster();
  });
  afterAll(() => {
    resetStaffSnapshotForTests();
  });

  const actor = { userId: 'u-admin', userName: '管理员乙' };

  it('包含已预约档期时整体拒绝，不写任何暂停', async () => {
    const { deps, created } = makeDeps({
      booked: [{ technicianId: 'debug_a', slotIndex: 2 }],
    });
    await expect(
      batchToggleAdminDebugSlots(
        deps,
        {
          date: MONDAY,
          action: 'close',
          items: [
            { technicianId: 'debug_a', slotIndex: 1 },
            { technicianId: 'debug_a', slotIndex: 2 },
          ],
        },
        actor,
      ),
    ).rejects.toThrow('已被预约');
    expect(created).toHaveLength(0);
  });

  it('工作日批量关闭跳过已暂停档位，其余写调休', async () => {
    const { deps, created } = makeDeps({
      paused: { debug_a: [1] },
    });
    const res = await batchToggleAdminDebugSlots(
      deps,
      {
        date: MONDAY,
        action: 'close',
        items: [
          { technicianId: 'debug_a', slotIndex: 1 },
          { technicianId: 'debug_a', slotIndex: 2 },
        ],
      },
      actor,
    );
    expect(res.updatedCount).toBe(1);
    expect(created).toHaveLength(1);
    expect(created[0]).toMatchObject({ roomId: 'debug_a', startMinute: 960, endMinute: 1020 });
  });
});
