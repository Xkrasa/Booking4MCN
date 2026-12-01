/**
 * 图片上传的异步协调器（框架无关，可单测）。
 *
 * 存在理由：上传是"后台完成、回调写状态"的异步动作，而它要写的那块界面随时可能已经
 * 换成了**另一个目标**（另一条预约 / 另一份草稿 / 另一条豁免记录）。此前的写法是
 * 「上传完成 → 无条件写当前目标」，于是 A 的上传会在用户已切到 B 之后落进 B。
 *
 * 三条不变量（按重要性）：
 * 1. **目标变了就作废**：`setTarget` 递增 generation，旧任务的结果一律丢弃；
 * 2. **后选的赢**：同一目标上并发多次选择时，只接受操作序号更大的结果，
 *    避免先发后到覆盖后发先到；
 * 3. **在途计数只减不重**：`pendingCount` 是"还有几个上传没结束"的唯一判据，
 *    保存门禁读它，而不是读某个布尔值（布尔会被较早结束的任务提前清成 false）。
 *
 * 它不负责提示文案、也不认识 React：错误描述与成功/失败回调都由调用方注入。
 */

export type UploadStatus = 'idle' | 'uploading' | 'failed';

export interface UploadSessionState {
  /** 当前目标已采用的图片地址；空串表示没有 */
  url: string;
  status: UploadStatus;
  /** 在途上传数量；保存前必须归零 */
  pendingCount: number;
  /** 最近一次失败的可读文案（成功或换目标后清空） */
  error: string | null;
}

export interface UploadSessionDeps {
  /** 真正把文件送出去并换回可访问地址 */
  upload: (file: File) => Promise<string>;
  /** 把异常翻译成给人看的文案 */
  describeError: (error: unknown) => string;
  /** 结果被采用时回调（用于成功提示）；被丢弃的结果不触发 */
  onUploaded?: (url: string) => void;
  /** 失败且属于当前目标时回调 */
  onError?: (message: string, error: unknown) => void;
}

const EMPTY_STATE: UploadSessionState = {
  url: '',
  status: 'idle',
  pendingCount: 0,
  error: null,
};

export class UploadSession {
  private state: UploadSessionState = EMPTY_STATE;
  private readonly listeners = new Set<() => void>();

  /** 当前目标标识；null 表示"还没有目标"（例如弹窗关闭态） */
  private targetId: string | null = null;
  /** 目标版本：每次实质换目标递增，旧任务的 settle 据此丢弃 */
  private generation = 0;
  /** 操作序号：单调递增，用于"后选的赢" */
  private seq = 0;
  /** 已被采用的最高操作序号 */
  private appliedOp = 0;
  /** 在途任务的操作序号集合 */
  private readonly inFlight = new Set<number>();

  constructor(private readonly deps: UploadSessionDeps) {}

  getState = (): UploadSessionState => this.state;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  /**
   * 切换目标。目标真的变了才重置：清空在途、丢弃旧结果、载入新目标的既有图片。
   *
   * `seedUrl` 只在**换目标的那一刻**读取——同一个目标的图片由本会话自己维护，
   * 不跟随外部状态回灌（否则上传完成后外部传回的旧值会把新图顶掉）。
   */
  setTarget(targetId: string | null, seedUrl = ''): void {
    if (this.targetId === targetId) return;
    this.targetId = targetId;
    this.generation += 1;
    this.inFlight.clear();
    this.appliedOp = 0;
    this.emit({ ...EMPTY_STATE, url: seedUrl ?? '' });
  }

  /** 外部直接设定图片（提交后清空、后端回填等）；不改变在途任务 */
  setUrl(url: string): void {
    if (this.state.url === url) return;
    this.emit({ ...this.state, url });
  }

  /** 选择文件并开始上传；未选文件（取消选择框）直接返回 */
  pick(file: File | undefined): void {
    if (!file) return;

    const generation = this.generation;
    const opId = ++this.seq;
    this.inFlight.add(opId);
    this.emit({
      ...this.state,
      status: 'uploading',
      pendingCount: this.inFlight.size,
      error: null,
    });

    void this.deps.upload(file).then(
      (url) => this.settleSuccess(generation, opId, url),
      (error: unknown) => this.settleFailure(generation, opId, error),
    );
  }

  private settleSuccess(generation: number, opId: number, url: string): void {
    // 目标已切换：整批在途已被清空，这里不能再动计数与状态
    if (generation !== this.generation) return;

    this.inFlight.delete(opId);
    const pendingCount = this.inFlight.size;

    // 先发后到：比已采用的结果旧，丢弃（但计数照减）
    if (opId <= this.appliedOp) {
      this.emit({
        ...this.state,
        status:
          pendingCount > 0 ? 'uploading' : this.appliedOp > 0 ? 'idle' : this.state.status,
        pendingCount,
      });
      return;
    }

    this.appliedOp = opId;
    this.emit({
      url,
      status: pendingCount > 0 ? 'uploading' : 'idle',
      pendingCount,
      error: null,
    });
    this.deps.onUploaded?.(url);
  }

  private settleFailure(generation: number, opId: number, error: unknown): void {
    if (generation !== this.generation) return;

    this.inFlight.delete(opId);
    const pendingCount = this.inFlight.size;
    // 已经有更新的选择在路上时，不把界面提前推进失败态
    const superseded = this.inFlight.size > 0;
    const message = this.deps.describeError(error);

    this.emit({
      ...this.state,
      status: superseded ? 'uploading' : 'failed',
      pendingCount,
      error: superseded ? this.state.error : message,
    });

    if (!superseded) this.deps.onError?.(message, error);
  }

  private emit(next: UploadSessionState): void {
    this.state = next;
    for (const listener of this.listeners) listener();
  }
}
