import { UploadSession } from '@/hooks/image-upload-session';

/**
 * 上传协调器：只测外部可观察行为——三个不变量。
 *
 * 这些用例的真正价值在"异步次序"：假上传器由测试手动决定谁先完成，
 * 因此能证明"目标切走后旧结果不会落地"与"后选的赢"，而不只是复述状态机的分支。
 * reducer 级单测不足以覆盖本文件要防的回归。
 */

const file = (name: string) => ({ name } as unknown as File);

/** 手动控制完成顺序的上传器：测试决定谁先 resolve */
function makeDeferredUploader() {
  const pending: Array<{
    name: string;
    resolve: (url: string) => void;
    reject: (error: unknown) => void;
  }> = [];

  const upload = (f: File) =>
    new Promise<string>((resolve, reject) => {
      pending.push({ name: f.name, resolve, reject });
    });

  return {
    upload,
    pending,
    /** 按文件名找到尚未完成的那次上传 */
    take(name: string) {
      const index = pending.findIndex((item) => item.name === name);
      if (index < 0) throw new Error(`没有待完成的上传：${name}`);
      return pending.splice(index, 1)[0];
    },
  };
}

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

function makeSession() {
  const uploader = makeDeferredUploader();
  const uploaded: string[] = [];
  const errors: string[] = [];
  const session = new UploadSession({
    upload: uploader.upload,
    describeError: (error) => (error instanceof Error ? error.message : String(error)),
    onUploaded: (url) => uploaded.push(url),
    onError: (message) => errors.push(message),
  });
  return { session, uploader, uploaded, errors };
}

describe('UploadSession — 目标绑定', () => {
  it('目标切走后，旧上传即便成功也不落到新目标上', async () => {
    const { session, uploader, uploaded } = makeSession();

    session.setTarget('booking-A');
    session.pick(file('a.png'));

    session.setTarget('booking-B', 'https://cdn/b-existing.png');
    expect(session.getState()).toMatchObject({
      url: 'https://cdn/b-existing.png',
      pendingCount: 0,
      status: 'idle',
    });

    uploader.take('a.png').resolve('https://cdn/a.png');
    await flush();

    expect(session.getState().url).toBe('https://cdn/b-existing.png');
    expect(session.getState().pendingCount).toBe(0);
    expect(uploaded).toEqual([]); // 成功回调也不该触发
  });

  it('关闭目标（null）再重新打开同一目标时，旧上传同样作废', async () => {
    const { session, uploader } = makeSession();

    session.setTarget('booking-A');
    session.pick(file('a.png'));

    session.setTarget(null);
    session.setTarget('booking-A');

    uploader.take('a.png').resolve('https://cdn/a.png');
    await flush();

    expect(session.getState().url).toBe('');
  });

  it('换目标时载入该目标已有的图片', () => {
    const { session } = makeSession();
    session.setTarget('booking-A', 'https://cdn/existing.png');
    expect(session.getState().url).toBe('https://cdn/existing.png');
  });
});

describe('UploadSession — 后选的赢', () => {
  it('同一目标连续选两次，较早那次后到也不覆盖较晚那次', async () => {
    const { session, uploader } = makeSession();

    session.setTarget('booking-A');
    session.pick(file('first.png'));
    session.pick(file('second.png'));

    // 后选的先完成
    uploader.take('second.png').resolve('https://cdn/second.png');
    await flush();
    expect(session.getState().url).toBe('https://cdn/second.png');

    // 先选的后完成：丢弃
    uploader.take('first.png').resolve('https://cdn/first.png');
    await flush();
    expect(session.getState().url).toBe('https://cdn/second.png');
  });

  it('先完成的那次不会把保存门禁提前打开', async () => {
    const { session, uploader } = makeSession();

    session.setTarget('booking-A');
    session.pick(file('first.png'));
    session.pick(file('second.png'));
    expect(session.getState().pendingCount).toBe(2);

    uploader.take('first.png').resolve('https://cdn/first.png');
    await flush();
    expect(session.getState().pendingCount).toBe(1);

    uploader.take('second.png').resolve('https://cdn/second.png');
    await flush();
    expect(session.getState().pendingCount).toBe(0);
    expect(session.getState().status).toBe('idle');
  });
});

describe('UploadSession — 失败语义', () => {
  it('失败进入 failed 并给出文案；再次选择时清空错误', async () => {
    const { session, uploader, errors } = makeSession();

    session.setTarget('booking-A');
    session.pick(file('bad.png'));
    uploader.take('bad.png').reject(new Error('网络中断'));
    await flush();

    expect(session.getState()).toMatchObject({
      status: 'failed',
      pendingCount: 0,
      error: '网络中断',
    });
    expect(errors).toEqual(['网络中断']);

    session.pick(file('retry.png'));
    expect(session.getState()).toMatchObject({ status: 'uploading', error: null });
  });

  it('仍有更新的上传在途时不提前落失败态，也不弹错', async () => {
    const { session, uploader, errors } = makeSession();

    session.setTarget('booking-A');
    session.pick(file('first.png'));
    session.pick(file('second.png'));

    uploader.take('first.png').reject(new Error('超时'));
    await flush();

    expect(session.getState().status).toBe('uploading');
    expect(errors).toEqual([]);

    uploader.take('second.png').resolve('https://cdn/second.png');
    await flush();
    expect(session.getState()).toMatchObject({
      url: 'https://cdn/second.png',
      status: 'idle',
      error: null,
    });
  });

  it('外部 setUrl 可清空图片（提交后复用同一实例）', () => {
    const { session } = makeSession();
    session.setTarget('draft-1', 'https://cdn/x.png');
    session.setUrl('');
    expect(session.getState().url).toBe('');
  });
});
