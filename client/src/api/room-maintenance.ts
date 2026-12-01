import { apiClient as axiosForBackend } from '@/lib/api-client';
import type {
  BatchToggleMaintenanceBody,
  BatchToggleMaintenanceResponse,
  CreateRoomMaintenanceBody,
  MaintenanceBlocksResponse,
  RoomMaintenanceItem,
  RoomMaintenanceListResponse,
  RoomMaintenanceMutationResponse,
} from '@shared/room-maintenance';

/** 维保记录列表（含已结束，管理员） */
export async function listRoomMaintenances(): Promise<RoomMaintenanceListResponse> {
  const res = await axiosForBackend.get('/api/admin/room-maintenance');
  return res.data as RoomMaintenanceListResponse;
}

/** 创建维保记录（管理员） */
export async function createRoomMaintenance(
  body: CreateRoomMaintenanceBody,
): Promise<RoomMaintenanceMutationResponse> {
  const res = await axiosForBackend.post('/api/admin/room-maintenance', body);
  return res.data as RoomMaintenanceMutationResponse;
}

/** 结束维保，房间恢复可约（管理员） */
export async function finishRoomMaintenance(
  id: string,
): Promise<RoomMaintenanceMutationResponse> {
  const res = await axiosForBackend.patch(`/api/admin/room-maintenance/${id}/finish`);
  return res.data as RoomMaintenanceMutationResponse;
}

/** 删除维保记录（管理员） */
export async function deleteRoomMaintenance(
  id: string,
): Promise<RoomMaintenanceMutationResponse> {
  const res = await axiosForBackend.delete(`/api/admin/room-maintenance/${id}`);
  return res.data as RoomMaintenanceMutationResponse;
}

/** 批量关闭或开放指定日时段/档位（管理员） */
export async function batchToggleRoomMaintenance(
  body: BatchToggleMaintenanceBody,
): Promise<BatchToggleMaintenanceResponse> {
  const res = await axiosForBackend.post('/api/admin/room-maintenance/batch-toggle', body);
  return res.data as BatchToggleMaintenanceResponse;
}

/** 某日生效中的维保块（登录用户，供预约页/日历展示） */
export async function getMaintenanceBlocks(
  date: string,
): Promise<MaintenanceBlocksResponse> {
  const res = await axiosForBackend.get('/api/room-maintenance/blocks', {
    params: { date },
  });
  return res.data as MaintenanceBlocksResponse;
}

export type { RoomMaintenanceItem };
