import { apiClient } from '@/lib/api-client';
import {
  getSimulatedRole,
  isSimulationAllowed,
  SimulationWriteBlockedError,
} from '@/lib/role-simulation';

export interface UploadFileData {
  id: string;
  filePath: string;
  bucketId: string;
  url: string;
}

/** 上传图片文件到本地存储接口 `/api/files/upload` */
export async function uploadFile(file: File): Promise<UploadFileData> {
  if (isSimulationAllowed() && getSimulatedRole()) {
    throw new SimulationWriteBlockedError();
  }
  const formData = new FormData();
  formData.append('file', file);

  const response = await apiClient.post('/api/files/upload', formData, {
    headers: { 'Content-Type': 'multipart/form-data' },
  });
  return response.data as UploadFileData;
}
