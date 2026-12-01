import { apiClient as axiosForBackend } from '@/lib/api-client';

import type {
  DeleteResourceBody,
  ReorderResourcesBody,
  ResourceListResponse,
  ResourceMutationResponse,
  RoomGroupOptionsResponse,
  SetResourceActiveBody,
  SetRoomGroupsBody,
  UpsertResourceBody,
} from '@shared/resource';
import type {
  SetStaffRoleBody,
  SetStaffStatusBody,
  StaffListResponse,
  StaffMutationResponse,
  UpdateStaffBody,
} from '@shared/staff';

/** 人员名册（含已停用的人与角色；管理员） */
export async function listStaff(): Promise<StaffListResponse> {
  const res = await axiosForBackend.get('/api/admin/staff');
  return res.data as StaffListResponse;
}

export async function setStaffStatus(
  id: string,
  body: SetStaffStatusBody,
): Promise<StaffMutationResponse> {
  const res = await axiosForBackend.patch(`/api/admin/staff/${id}/status`, body);
  return res.data as StaffMutationResponse;
}

export async function setStaffRole(
  id: string,
  body: SetStaffRoleBody,
): Promise<StaffMutationResponse> {
  const res = await axiosForBackend.put(`/api/admin/staff/${id}/roles`, body);
  return res.data as StaffMutationResponse;
}

export async function updateStaff(
  id: string,
  body: UpdateStaffBody,
): Promise<StaffMutationResponse> {
  const res = await axiosForBackend.patch(`/api/admin/staff/${id}`, body);
  return res.data as StaffMutationResponse;
}

/** 确认已处理：把这个人从「待分配」移出 */
export async function reviewStaff(id: string): Promise<StaffMutationResponse> {
  const res = await axiosForBackend.post(`/api/admin/staff/${id}/review`);
  return res.data as StaffMutationResponse;
}

/** 排班资源（直播间 / 化妆间，含已停用；管理员） */
export async function listResources(): Promise<ResourceListResponse> {
  const res = await axiosForBackend.get('/api/admin/resources');
  return res.data as ResourceListResponse;
}

export async function upsertResource(
  body: UpsertResourceBody,
): Promise<ResourceMutationResponse> {
  const res = await axiosForBackend.post('/api/admin/resources', body);
  return res.data as ResourceMutationResponse;
}

export async function setResourceActive(
  body: SetResourceActiveBody,
): Promise<ResourceMutationResponse> {
  const res = await axiosForBackend.patch('/api/admin/resources/active', body);
  return res.data as ResourceMutationResponse;
}

/** 硬删房间（仅零预约引用；有历史预约服务端返回 400 并提示改用停用） */
export async function deleteResource(
  body: DeleteResourceBody,
): Promise<ResourceMutationResponse> {
  const res = await axiosForBackend.post('/api/admin/resources/delete', body);
  return res.data as ResourceMutationResponse;
}

export async function reorderResources(
  body: ReorderResourcesBody,
): Promise<ResourceMutationResponse> {
  const res = await axiosForBackend.put('/api/admin/resources/order', body);
  return res.data as ResourceMutationResponse;
}

/** 组选项：数仓组名去重集合（available=false = 数仓不可用，不可配置） */
export async function getRoomGroupOptions(): Promise<RoomGroupOptionsResponse> {
  const res = await axiosForBackend.get('/api/admin/resources/group-options');
  return res.data as RoomGroupOptionsResponse;
}

/** 可预约范围：整存整取提交直播间绑定的完整组集合（空数组 = 不限制） */
export async function setRoomGroups(
  body: SetRoomGroupsBody,
): Promise<ResourceMutationResponse> {
  const res = await axiosForBackend.put('/api/admin/resources/groups', body);
  return res.data as ResourceMutationResponse;
}
