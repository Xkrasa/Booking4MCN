import { ForbiddenException, HttpException, HttpStatus, type ExecutionContext } from '@nestjs/common';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Request } from 'express';
import { UserContextMiddleware } from '@server/platform';
import {
  AbandonedUploadCleanupService,
  FileAccessService,
  UploadRateLimitGuard,
} from '@server/modules/storage/file-access.service';
import { resetStaffSnapshotForTests } from '@server/common/staff-registry';
import { fake } from '../helpers/test-doubles';
import { seedStaffRoster } from './support/staff-roster';

type RequestWithUser = Parameters<UserContextMiddleware['use']>[0];

const FILE_NAME = '11111111-1111-4111-8111-111111111111.webp';
const ADMIN_USER_ID = '1000000000000001';

type QueryResult =
  | 'debug'
  | 'makeup'
  | 'waiver'
  | 'unbound'
  | 'missing';

function request(userId: string, userName = userId): RequestWithUser {
  return fake<RequestWithUser>({ userContext: { userId, userName } });
}

describe('FileAccessService — 对象级图片授权', () => {
  let db: {
    execute: jest.Mock;
    select: jest.Mock;
    from: jest.Mock;
    where: jest.Mock;
    limit: jest.Mock;
  };
  let service: FileAccessService;
  let result: QueryResult;
  let warehouseOperator: string;
  let queryCount: number;
  let referenceQueries: Array<unknown[]>;

  function resetReferenceQueries(): void {
    if (result === 'debug') {
      referenceQueries = [[{
        domain: 'debug',
        bookedBy: 'u-booker',
        createdBy: 'u-creator',
        operatorName: '快照运营',
        sphId: 'sph-1',
        technicianId: 'u-technician',
      }]];
    } else if (result === 'makeup') {
      referenceQueries = [[], [{
        domain: 'makeup',
        bookedBy: 'u-booker',
        createdBy: 'u-creator',
        operatorName: '快照运营',
        sphId: 'sph-1',
        artistName: '妆造师A',
      }]];
    } else {
      referenceQueries = [[], [], result === 'waiver' ? [{ exists: 1 }] : []];
    }
  }

  beforeEach(() => {
    result = 'debug';
    warehouseOperator = '';
    queryCount = 0;
    process.env.ADMIN_USER_IDS = ADMIN_USER_ID;
    db = {
      execute: jest.fn(),
      select: jest.fn().mockReturnThis(),
      from: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      limit: jest.fn().mockResolvedValue([]),
    };
    db.execute.mockImplementation(() => {
      queryCount += 1;
      if (queryCount === 1) {
        return Promise.resolve(result === 'missing' ? [] : [{ ownerUserId: 'u-owner' }]);
      }
      return Promise.resolve(referenceQueries.shift() ?? []);
    });
    db.limit.mockImplementation(() => Promise.resolve(
      warehouseOperator ? [{ operator: warehouseOperator }] : [],
    ));
    seedStaffRoster([
      { userId: 'u-booker', name: '预约人', roles: [{ role: 'operator' }] },
      { userId: 'u-creator', name: '创建人', roles: [{ role: 'operator' }] },
      { userId: 'u-operator', name: '快照运营', roles: [{ role: 'operator' }] },
      { userId: 'u-current-operator', name: '现任运营', roles: [{ role: 'operator' }] },
      { userId: 'u-technician', name: '调试师', roles: [{ role: 'debug_technician' }] },
      { userId: 'u-debug-leader', name: '调试组长', roles: [{ role: 'debug_leader' }] },
      { userId: 'u-artist', name: '许诺', artistSlots: '妆造师A', roles: [{ role: 'makeup_artist' }] },
      { userId: 'u-other-artist', name: '旁人', artistSlots: '妆造师B', roles: [{ role: 'makeup_artist' }] },
      { userId: 'u-branch', name: '分部', roles: [{ role: 'branch_viewer' }] },
      { userId: 'u-leader', name: '组长', roles: [{ role: 'team_leader' }] },
      { userId: 'u-stranger', name: '无关用户', roles: [{ role: 'operator' }] },
    ]);
    service = new FileAccessService(fake(db));
  });

  async function canRead(userId: string, userName = userId): Promise<void> {
    queryCount = 0;
    resetReferenceQueries();
    await service.assertCanRead(FILE_NAME, request(userId, userName));
  }

  afterEach(() => {
    resetStaffSnapshotForTests();
    delete process.env.ADMIN_USER_IDS;
  });

  it.each([
    ['owner', 'u-owner', 200],
    ['admin', ADMIN_USER_ID, 200],
    ['bookedBy', 'u-booker', 200],
    ['createdBy', 'u-creator', 200],
    ['预约时责任运营', 'u-operator', 200],
    ['branch_viewer', 'u-branch', 200],
    ['team_leader', 'u-leader', 200],
    ['调试师', 'u-technician', 200],
    ['debug_leader', 'u-debug-leader', 200],
    ['无关角色', 'u-stranger', 403],
  ] as const)('调试图：%s 的访问结果符合对象权限', async (_label, userId, expected) => {
    const operation = canRead(userId, userId === 'u-operator' ? '快照运营' : userId);
    if (expected === 200) await expect(operation).resolves.toBeUndefined();
    else await expect(operation).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('数仓现任责任运营可读，且不依赖 bookedBy 或预约时快照匹配', async () => {
    warehouseOperator = '现任运营';

    await expect(
      canRead('u-current-operator', '现任运营'),
    ).resolves.toBeUndefined();
    expect(db.limit).toHaveBeenCalledTimes(1);
  });

  it('妆造图：负责该工位的妆造师可读，其他工位妆造师被拒绝', async () => {
    result = 'makeup';

    await expect(canRead('u-artist')).resolves.toBeUndefined();
    await expect(canRead('u-other-artist')).rejects.toThrow(
      '无权访问该图片',
    );
  });

  it('考勤豁免证明图拒绝无归属角色、查看者与工位人员', async () => {
    result = 'waiver';

    await expect(canRead('u-owner')).resolves.toBeUndefined();
    await expect(canRead(ADMIN_USER_ID)).resolves.toBeUndefined();
    for (const userId of ['u-branch', 'u-artist', 'u-stranger']) {
      await expect(canRead(userId)).rejects.toBeInstanceOf(
        ForbiddenException,
      );
    }
  });

  it('未绑定图片只允许 owner/admin；未知文件元数据 fail-closed', async () => {
    result = 'unbound';
    await expect(canRead('u-stranger')).rejects.toThrow(
      '图片尚未绑定可读取的业务对象',
    );
    await expect(canRead('u-owner')).resolves.toBeUndefined();

    result = 'missing';
    await expect(canRead('u-stranger')).rejects.toThrow(
      '无权访问该图片',
    );
  });

  it('管理员短路查询，不依赖业务引用或文件 owner', async () => {
    result = 'missing';

    await expect(canRead(ADMIN_USER_ID)).resolves.toBeUndefined();
    expect(db.execute).not.toHaveBeenCalled();
  });
});

describe('AbandonedUploadCleanupService — 临时图片回收', () => {
  let uploadDir: string;
  let files: { deleteAbandonedUploads: jest.Mock };

  beforeEach(async () => {
    uploadDir = await mkdtemp(join(tmpdir(), 'mcn-upload-cleanup-'));
    process.env.UPLOAD_DIR = uploadDir;
    files = { deleteAbandonedUploads: jest.fn().mockResolvedValue([]) };
  });

  afterEach(async () => {
    delete process.env.UPLOAD_DIR;
    await rm(uploadDir, { recursive: true, force: true });
  });

  it('只删除数据库确认未绑定且超过 24 小时的 UUID WebP 文件', async () => {
    await writeFile(join(uploadDir, FILE_NAME), 'stale');
    await writeFile(join(uploadDir, 'keep.webp'), 'not-selected');
    const now = 1_800_000_000_000;
    jest.spyOn(Date, 'now').mockReturnValue(now);
    files.deleteAbandonedUploads.mockResolvedValue([FILE_NAME]);

    await new AbandonedUploadCleanupService(fake<FileAccessService>(files)).cleanup();

    expect(files.deleteAbandonedUploads).toHaveBeenCalledWith(new Date(now - 24 * 3600_000));
    expect(await readdir(uploadDir)).toEqual(['keep.webp']);
  });

  it('文件已不存在保持幂等，非数据库返回项绝不碰磁盘', async () => {
    await writeFile(join(uploadDir, 'keep.webp'), 'keep');
    files.deleteAbandonedUploads.mockResolvedValue([FILE_NAME]);

    await expect(
      new AbandonedUploadCleanupService(fake<FileAccessService>(files)).cleanup(),
    ).resolves.toBeUndefined();
    expect(await readdir(uploadDir)).toEqual(['keep.webp']);
  });
});

describe('UploadRateLimitGuard — 频率与 24 小时配额', () => {
  interface UploadRequestOptions {
    userId?: string;
    ip?: string;
    contentLength?: number | string;
  }

  let files: { bytesUploadedSince: jest.Mock };
  let guard: UploadRateLimitGuard;
  let now: number;

  function makeRequest(options: UploadRequestOptions = {}): Request {
    return fake<Request>({
      userContext: { userId: options.userId ?? 'u-upload', userName: '上传者' },
      ip: options.ip ?? '127.0.0.1',
      socket: { remoteAddress: options.ip ?? '127.0.0.1' },
      headers: { 'content-length': options.contentLength ?? 1 },
    });
  }

  function context(req: Request): ExecutionContext {
    return fake<ExecutionContext>({
      switchToHttp: () => ({ getRequest: () => req }),
    });
  }

  beforeEach(() => {
    now = 1_800_000_000_000;
    jest.spyOn(Date, 'now').mockImplementation(() => now);
    files = { bytesUploadedSince: jest.fn().mockResolvedValue(0) };
    guard = new UploadRateLimitGuard(fake<FileAccessService>(files));
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('同一用户第 12 次放行，第 13 次在 60 秒窗口内返回 429', async () => {
    for (let index = 0; index < 12; index += 1) {
      await expect(guard.canActivate(context(makeRequest()))).resolves.toBe(true);
    }

    await expect(guard.canActivate(context(makeRequest()))).rejects.toMatchObject({
      status: HttpStatus.TOO_MANY_REQUESTS,
    });
  });

  it('频率窗口边界：满 60 秒的旧尝试不再占用名额', async () => {
    for (let index = 0; index < 12; index += 1) {
      await guard.canActivate(context(makeRequest({ ip: `10.0.1.${index + 1}` })));
    }
    now += 60_000;

    await expect(
      guard.canActivate(context(makeRequest({ ip: '10.0.1.99' }))),
    ).resolves.toBe(true);
  });

  it('不同用户共享 IP 时第 30 次放行，第 31 次触发 IP 限流', async () => {
    for (let index = 0; index < 30; index += 1) {
      await expect(
        guard.canActivate(context(makeRequest({ userId: `u-${index}` }))),
      ).resolves.toBe(true);
    }

    await expect(
      guard.canActivate(context(makeRequest({ userId: 'u-30' }))),
    ).rejects.toMatchObject({ status: HttpStatus.TOO_MANY_REQUESTS });
  });

  it('相同用户走不同 IP 仍共用用户频率额度', async () => {
    for (let index = 0; index < 12; index += 1) {
      await guard.canActivate(context(makeRequest({ ip: `10.0.0.${index + 1}` })));
    }

    await expect(
      guard.canActivate(context(makeRequest({ ip: '10.0.0.99' }))),
    ).rejects.toMatchObject({ status: HttpStatus.TOO_MANY_REQUESTS });
  });

  it('24 小时配额恰好用尽可放行，多出 1 字节返回 429', async () => {
    const quota = 500 * 1024 * 1024;
    const maxUpload = 10 * 1024 * 1024;
    files.bytesUploadedSince.mockResolvedValue(quota - maxUpload);

    await expect(
      guard.canActivate(context(makeRequest({ contentLength: maxUpload }))),
    ).resolves.toBe(true);

    guard.release(makeRequest()); // 另一个请求没有 reservation，不影响已占用额度
    files.bytesUploadedSince.mockResolvedValue(quota - maxUpload + 1);
    const separateGuard = new UploadRateLimitGuard(fake<FileAccessService>(files));
    await expect(
      separateGuard.canActivate(context(makeRequest({ contentLength: maxUpload }))),
    ).rejects.toMatchObject({ status: HttpStatus.TOO_MANY_REQUESTS });
  });

  it('在途 reservation 会计入同一用户的后续请求，release 后恢复配额', async () => {
    const quota = 500 * 1024 * 1024;
    const maxUpload = 10 * 1024 * 1024;
    files.bytesUploadedSince.mockResolvedValue(quota - maxUpload);
    const first = makeRequest({ contentLength: maxUpload });
    await guard.canActivate(context(first));

    await expect(
      guard.canActivate(context(makeRequest({ contentLength: 1 }))),
    ).rejects.toMatchObject({ status: HttpStatus.TOO_MANY_REQUESTS });

    guard.release(first);
    await expect(
      guard.canActivate(context(makeRequest({ contentLength: 1 }))),
    ).resolves.toBe(true);
  });

  it('commit 释放在途预留值，实际输出字节由数据库持久化统计', async () => {
    const first = makeRequest({ contentLength: 1000 });
    await guard.canActivate(context(first));
    guard.commit(first);

    files.bytesUploadedSince.mockResolvedValue(500 * 1024 * 1024 - 101);
    await expect(
      guard.canActivate(context(makeRequest({ contentLength: 1 }))),
    ).resolves.toBe(true);
  });

  it('单请求超过声明上限返回 413，且不查询持久化配额', async () => {
    await expect(
      guard.canActivate(context(makeRequest({ contentLength: 11 * 1024 * 1024 + 1 }))),
    ).rejects.toMatchObject({ status: HttpStatus.PAYLOAD_TOO_LARGE });
    expect(files.bytesUploadedSince).not.toHaveBeenCalled();
  });

  it.each(['-1', 'not-a-number', Number.POSITIVE_INFINITY])(
    '非法 Content-Length %s 返回 413',
    async (contentLength) => {
      await expect(
        guard.canActivate(context(makeRequest({ contentLength }))),
      ).rejects.toBeInstanceOf(HttpException);
    },
  );
});
