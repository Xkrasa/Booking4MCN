import { useEffect, useRef, useSyncExternalStore } from 'react';
import { toast } from 'sonner';
import { uploadFile } from '@/components/business-ui/api/files/service';
import { extractApiErrorMessage } from '@/lib/api-error';
import { UploadSession, type UploadStatus } from './image-upload-session';

export interface UseImageUploadOptions {
  /**
   * 目标标识：预约 ID、创建草稿标识、豁免记录标识均可。
   * 变化即作废在途上传并把图片重置为新目标的既有值——这正是"不串图"的来源。
   */
  targetId: string | null | undefined;
  /** 目标已有的图片（只在换目标的那一刻读取；不随外部状态回灌） */
  initialUrl?: string;
  /** 上传失败的兜底文案；服务端给出领域文案时优先用服务端那句 */
  errorMessage: string;
  /** 上传成功提示；不传则不提示 */
  successMessage?: string;
}

export interface UseImageUploadResult {
  /** 当前目标已采用的图片地址 */
  url: string;
  status: UploadStatus;
  /** 在途上传数量：保存门禁读它，>0 时必须禁止保存 */
  pendingCount: number;
  /** `pendingCount > 0` 的便捷读法 */
  uploading: boolean;
  failed: boolean;
  error: string | null;
  /** 选择文件；同一目标连续选多次时，只有最后一次的结果会被采用 */
  pick: (file: File | undefined) => void;
  /** 外部设定图片（提交后清空、后端回填）；不会取消在途任务 */
  setUrl: (url: string) => void;
}

/**
 * 图片上传（客户端直连平台存储，拿下载地址）。
 *
 * 本 hook **拥有** url / status / pendingCount：调用方不再传"上传完成后写哪个 state"
 * 的回调，改为传一个 `targetId`。目标切走之后，旧上传即便成功也不会落到新目标上；
 * 同一目标上并发多次上传时，只有最后一次选择生效。
 *
 * 异步协调逻辑在 `image-upload-session.ts`（框架无关，可用延迟适配器单测），
 * 这里只做 React 绑定。
 */
export function useImageUpload(options: UseImageUploadOptions): UseImageUploadResult {
  const { targetId, initialUrl, errorMessage, successMessage } = options;

  // 文案与回灌值需要"最新值"，但不参与会话重建
  const messagesRef = useRef({ errorMessage, successMessage });
  messagesRef.current = { errorMessage, successMessage };
  const initialUrlRef = useRef(initialUrl);
  initialUrlRef.current = initialUrl;

  const sessionRef = useRef<UploadSession | null>(null);
  if (!sessionRef.current) {
    sessionRef.current = new UploadSession({
      upload: async (file) => (await uploadFile(file)).url,
      describeError: (error) => extractApiErrorMessage(error, messagesRef.current.errorMessage),
      onUploaded: () => {
        const message = messagesRef.current.successMessage;
        if (message) toast.success(message);
      },
      onError: (message) => toast.error(message),
    });
  }
  const session = sessionRef.current;

  const state = useSyncExternalStore(session.subscribe, session.getState, session.getState);

  // 目标变化才重置：同一目标内的图片由会话自己维护
  useEffect(() => {
    session.setTarget(targetId ?? null, initialUrlRef.current ?? '');
  }, [session, targetId]);

  return {
    url: state.url,
    status: state.status,
    pendingCount: state.pendingCount,
    uploading: state.pendingCount > 0,
    failed: state.status === 'failed',
    error: state.error,
    pick: (file) => session.pick(file),
    setUrl: (url) => session.setUrl(url),
  };
}
