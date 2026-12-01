import { ForbiddenException, type INestApplication } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import type { AddressInfo } from 'node:net';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import helmet from 'helmet';
import {
  JwtAuthGuard,
  UserContextMiddleware,
  signJwt,
} from '@server/platform';
import { StorageController } from '@server/modules/storage/storage.controller';
import {
  FileAccessService,
  UploadRateLimitGuard,
  UploadReservationInterceptor,
} from '@server/modules/storage/file-access.service';

const OWNER_ID = 'u-owner';
const STRANGER_ID = 'u-stranger';
const ADMIN_ID = '1000000000000001';
const DOWNLOAD_ID = '22222222-2222-4222-8222-222222222222.webp';

function identityHeaders(userId: string, userName = userId): Record<string, string> {
  return { authorization: `Bearer ${signJwt({ sub: userId, name: userName })}` };
}

describe('StorageController — 图片上传与鉴权下载 HTTP', () => {
  jest.setTimeout(30_000);

  let app: INestApplication;
  let baseUrl: string;
  let uploadDir: string;
  let png: Buffer;
  let jpeg: Buffer;
  const files = {
    recordUpload: jest.fn().mockResolvedValue(undefined),
    bytesUploadedSince: jest.fn().mockResolvedValue(0),
    assertCanRead: jest.fn().mockResolvedValue(undefined),
  };

  beforeAll(async () => {
    uploadDir = await mkdtemp(join(tmpdir(), 'mcn-storage-http-'));
    process.env.UPLOAD_DIR = uploadDir;
    png = await sharp({
      create: { width: 12, height: 8, channels: 3, background: '#2878b0' },
    }).png().withMetadata({ orientation: 6 }).toBuffer();
    jpeg = await sharp({
      create: { width: 3, height: 2, channels: 3, background: '#dddd22' },
    }).jpeg().toBuffer();

    const moduleRef = await Test.createTestingModule({
      controllers: [StorageController],
      providers: [
        { provide: FileAccessService, useValue: files },
        UploadRateLimitGuard,
        UploadReservationInterceptor,
        { provide: APP_GUARD, useClass: JwtAuthGuard },
      ],
    }).compile();
    app = moduleRef.createNestApplication();
    app.use(helmet({
      contentSecurityPolicy: false,
      crossOriginResourcePolicy: { policy: 'same-origin' },
    }));
    const userContext = new UserContextMiddleware();
    app.use(userContext.use.bind(userContext));
    await app.init();
    await app.listen(0, '127.0.0.1');
    const address = app.getHttpServer().address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${address.port}`;
  });

  afterAll(async () => {
    if (app) await app.close();
    delete process.env.UPLOAD_DIR;
    if (uploadDir) await rm(uploadDir, { recursive: true, force: true });
  });

  beforeEach(() => {
    jest.clearAllMocks();
    files.recordUpload.mockResolvedValue(undefined);
    files.bytesUploadedSince.mockResolvedValue(0);
    files.assertCanRead.mockResolvedValue(undefined);
  });

  async function upload(
    body: Buffer,
    filename: string,
    contentType: string,
    userId = OWNER_ID,
  ): Promise<Response> {
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(body)], { type: contentType }), filename);
    return fetch(`${baseUrl}/api/files/upload`, {
      method: 'POST',
      headers: { connection: 'close', ...identityHeaders(userId) },
      body: form,
    });
  }

  async function download(headers: Record<string, string> = {}): Promise<Response> {
    return fetch(`${baseUrl}/api/files/${DOWNLOAD_ID}`, {
      headers: { connection: 'close', ...headers },
    });
  }

  it('合法 PNG 解码后统一重编码为 WebP，并记录实际输出字节', async () => {
    const response = await upload(png, 'photo.png', 'image/png');

    expect(response.status).toBe(201);
    const body = await response.json();
    expect(body).toMatchObject({ bucketId: 'local', filePath: body.id });
    expect(body.id).toMatch(/^[a-f0-9-]{36}\.webp$/);
    expect(body.url).toBe(`/api/files/${body.id}`);

    const output = await readFile(join(uploadDir, body.id));
    const metadata = await sharp(output).metadata();
    expect(metadata.format).toBe('webp');
    expect(metadata.orientation).toBeUndefined();
    expect(files.recordUpload).toHaveBeenCalledWith(body.id, OWNER_ID, output.byteLength);
    expect((await readdir(uploadDir)).filter((name) => name.endsWith('.png'))).toEqual([]);
  });

  it('合法 JPEG 同样可上传并输出 WebP', async () => {
    const response = await upload(jpeg, 'photo.jpg', 'image/jpeg');

    expect(response.status).toBe(201);
    const body = await response.json();
    const metadata = await sharp(await readFile(join(uploadDir, body.id))).metadata();
    expect(metadata.format).toBe('webp');
  });

  it.each([
    ['文本伪装 PNG', Buffer.from('not an image'), 'fake.png', 'image/png'],
    ['PNG 内容伪装 JPEG', png, 'wrong.jpg', 'image/jpeg'],
    ['JPEG 内容伪装 PNG', jpeg, 'wrong.png', 'image/png'],
  ])('%s → 400，且不留下磁盘文件', async (_label, body, filename, contentType) => {
    const before = await readdir(uploadDir);

    const response = await upload(body, filename, contentType);

    expect(response.status).toBe(400);
    expect(await readdir(uploadDir)).toEqual(before);
    expect(files.recordUpload).not.toHaveBeenCalled();
  });

  it('不支持的扩展名在 Multer 边界返回 400，不进入重编码', async () => {
    const before = await readdir(uploadDir);

    const response = await upload(png, 'vector.svg', 'image/svg+xml');

    expect(response.status).toBe(400);
    expect(await readdir(uploadDir)).toEqual(before);
    expect(files.recordUpload).not.toHaveBeenCalled();
  });

  it('匿名上传与匿名下载均返回 401', async () => {
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(png)], { type: 'image/png' }), 'photo.png');
    const uploadResponse = await fetch(`${baseUrl}/api/files/upload`, {
      method: 'POST',
      headers: { connection: 'close' },
      body: form,
    });

    expect(uploadResponse.status).toBe(401);
    expect((await download()).status).toBe(401);
    expect(files.assertCanRead).not.toHaveBeenCalled();
  });

  it('已登录但无对象权限返回 403，不读取或泄露图片内容', async () => {
    const response = await upload(png, 'private.png', 'image/png');
    expect(response.status).toBe(201);
    const { id } = await response.json();
    files.assertCanRead.mockRejectedValueOnce(new ForbiddenException('无权访问该图片'));

    const denied = await fetch(`${baseUrl}/api/files/${id}`, {
      headers: { connection: 'close', ...identityHeaders(STRANGER_ID) },
    });

    expect(denied.status).toBe(403);
    expect(files.assertCanRead).toHaveBeenCalledWith(id, expect.objectContaining({
      userContext: expect.objectContaining({ userId: STRANGER_ID }),
    }));
  });

  it('授权下载按真实内容返回 image/webp、私有缓存与 inline', async () => {
    const uploadResponse = await upload(png, 'download.png', 'image/png');
    expect(uploadResponse.status).toBe(201);
    const { id } = await uploadResponse.json();

    const response = await fetch(`${baseUrl}/api/files/${id}`, {
      headers: { connection: 'close', ...identityHeaders(OWNER_ID) },
    });

    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('image/webp');
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(response.headers.get('content-disposition')).toBe('inline');
    expect(response.headers.get('x-content-type-options')).toBe('nosniff');
    const data = Buffer.from(await response.arrayBuffer());
    expect((await sharp(data).metadata()).format).toBe('webp');
    expect(files.assertCanRead).toHaveBeenCalledWith(id, expect.objectContaining({
      userContext: expect.objectContaining({ userId: OWNER_ID }),
    }));
  });

  it('路径遍历形状与不存在的 UUID 均返回 404，且不做对象授权查询', async () => {
    const missing = await download(identityHeaders(ADMIN_ID));
    expect(missing.status).toBe(404);

    const traversal = await fetch(`${baseUrl}/api/files/%2e%2e%2fsecret.png`, {
      headers: { connection: 'close', ...identityHeaders(ADMIN_ID) },
    });
    expect(traversal.status).toBe(404);
    expect(files.assertCanRead).not.toHaveBeenCalled();
  });

  it('落盘内容损坏时下载返回 404，不当作图片泄漏', async () => {
    await writeFile(join(uploadDir, DOWNLOAD_ID), 'corrupt image');

    const response = await download(identityHeaders(OWNER_ID));

    expect(response.status).toBe(404);
    expect(files.assertCanRead).toHaveBeenCalledTimes(1);
  });
});
