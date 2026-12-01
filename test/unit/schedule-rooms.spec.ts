import { AdminScheduleService } from '@server/modules/admin-schedule/admin-schedule.service';
import { liveRoom, makeupRoom } from '@server/database/schema';
import { normalizeRoomName } from '@shared/room-name';

/**
 * 房间下拉端点（C-房间列表）。
 *
 * 要防的回归是**性能回退**而不是格式：此端点一旦开始查预约或数仓，就等于把
 * "为了一个下拉跑完整条日流水线"重新引回来。因此断言三件事：
 * 1. 只发一次房间表查询；
 * 2. 完全不碰数仓（外部服务零调用）；
 * 3. 直播域名与网格口径一致（同一份规范化），妆造域保持原值。
 */

function makeService(rows: Array<{ id: string; name: string }>) {
  const from = jest.fn();
  const orderBy = jest.fn().mockResolvedValue(rows);
  const where = jest.fn().mockReturnValue({ orderBy });
  const select = jest.fn().mockReturnValue({ from: from.mockReturnValue({ where }) });
  const db = { select } as never;

  const externalStreamer = {
    getDailyRevenueMap: jest.fn(),
    getLiveDurationMap: jest.fn(),
    getOperatorGroupMap: jest.fn(),
  };

  const service = new AdminScheduleService(
    db,
    externalStreamer as never,
    {} as never,
    {} as never,
    {} as never,
  );

  return { service, select, from, externalStreamer };
}

describe('AdminScheduleService.listRooms — 房间下拉', () => {
  it('直播域：只查房间表、不查权限外数据，名称走同一份规范化', async () => {
    const { service, select, from, externalStreamer } = makeService([
      { id: 'room-1', name: 'B13楼-B2' },
    ]);

    const res = await service.listRooms('streamer');

    expect(res.rooms).toEqual([{ id: 'room-1', name: normalizeRoomName('B13楼-B2') }]);
    expect(select).toHaveBeenCalledTimes(1);
    expect(from).toHaveBeenCalledWith(liveRoom);
    // 不碰数仓：房间集合与流水/时长/运营组无关
    expect(externalStreamer.getDailyRevenueMap).not.toHaveBeenCalled();
    expect(externalStreamer.getLiveDurationMap).not.toHaveBeenCalled();
    expect(externalStreamer.getOperatorGroupMap).not.toHaveBeenCalled();
  });

  it('妆造域：读化妆间表，名称保持原值（与妆造网格一致）', async () => {
    const { service, from } = makeService([{ id: 'mk-1', name: '化妆间A' }]);

    const res = await service.listRooms('makeup');

    expect(from).toHaveBeenCalledWith(makeupRoom);
    expect(res.rooms).toEqual([{ id: 'mk-1', name: '化妆间A' }]);
  });

  it('没有启用中的房间时返回空数组，不抛错', async () => {
    const { service } = makeService([]);
    await expect(service.listRooms('streamer')).resolves.toEqual({ rooms: [] });
  });
});
