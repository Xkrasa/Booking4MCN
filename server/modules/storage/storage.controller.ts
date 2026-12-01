import {
  BadRequestException, Controller, Get, NotFoundException, Param, Post, Req, Res,
  UploadedFile, UseGuards, UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { diskStorage } from 'multer';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync } from 'node:fs';
import { unlink, readFile } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import type { Request, Response } from 'express';
import {
  FileAccessService,
  UploadRateLimitGuard,
  UploadReservationInterceptor,
} from './file-access.service';
import sharp from 'sharp';
import { NeedLogin, parseRuntimeConfig } from '@server/platform';

const ALLOWED_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif']);
const MIME_BY_EXTENSION: Record<string, string> = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif',
};

function getUploadDir(): string {
  const dir = resolve(process.cwd(), parseRuntimeConfig().uploadDir);
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  return dir;
}

@Controller('api/files')
@NeedLogin()
export class StorageController {
  constructor(private readonly fileAccess: FileAccessService, private readonly uploadLimit: UploadRateLimitGuard) {}

  @Post('upload')
  @UseGuards(UploadRateLimitGuard)
  @UseInterceptors(
    UploadReservationInterceptor,
    FileInterceptor('file', {
    storage: diskStorage({
      destination: (_req, _file, cb) => cb(null, getUploadDir()),
      filename: (_req, file, cb) => cb(null, `${randomUUID()}${extname(file.originalname || '').toLowerCase()}`),
    }),
    limits: { fileSize: 10 * 1024 * 1024, files: 1 },
    fileFilter: (_req, file, cb) => {
      const ext = extname(file.originalname || '').toLowerCase();
      if (!ALLOWED_EXTENSIONS.has(ext) || file.mimetype !== MIME_BY_EXTENSION[ext]) {
        cb(new BadRequestException('仅支持上传 png/jpg/jpeg/webp/gif 格式的图片'), false);
        return;
      }
      cb(null, true);
    },
    }),
  )
  async upload(@Req() req: Request, @UploadedFile() file?: Express.Multer.File) {
    if (!file) throw new BadRequestException('请选择要上传的图片文件');
    const ext = extname(file.filename).toLowerCase();
    let safeName: string | undefined;
    try {
      // 解码实际内容并重新编码，移除元数据与伪装文件；动图保留首帧并输出 WebP。
      const image = sharp(file.path, { failOn: 'error', limitInputPixels: 40_000_000 });
      const metadata = await image.metadata();
      const expected = MIME_BY_EXTENSION[ext];
      const detectedMime = metadata.format === 'jpeg' ? 'image/jpeg' : `image/${metadata.format}`;
      if (!metadata.format || detectedMime !== expected) {
        throw new BadRequestException('文件内容与图片格式不一致');
      }
      safeName = `${randomUUID()}.webp`;
      await sharp(file.path, { failOn: 'error', limitInputPixels: 40_000_000 })
        .rotate().webp({ quality: 85 }).toFile(resolve(getUploadDir(), safeName));
      const outputPath = resolve(getUploadDir(), safeName);
      const output = await readFile(outputPath);
      await this.fileAccess.recordUpload(safeName, req.userContext!.userId, output.byteLength);
      await unlink(file.path);
      this.uploadLimit.commit(req);
      return { id: safeName, filePath: safeName, bucketId: 'local', url: `/api/files/${safeName}` };
    } catch (error) {
      await unlink(file.path).catch(() => undefined);
      if (safeName) await unlink(resolve(getUploadDir(), safeName)).catch(() => undefined);
      this.uploadLimit.release(req);
      if (error instanceof BadRequestException) throw error;
      throw new BadRequestException('图片内容无效或无法解码');
    }
  }

  @Get(':name')
  async download(@Param('name') name: string, @Req() req: Request, @Res() res: Response) {
    if (!/^[a-f0-9-]{36}\.(?:png|jpe?g|webp|gif)$/i.test(name)) throw new NotFoundException('文件不存在');
    const root = getUploadDir();
    const path = resolve(root, name);
    if (!path.startsWith(root + sep) || !existsSync(path)) throw new NotFoundException('文件不存在');
    await this.fileAccess.assertCanRead(name, req);
    const data = await readFile(path);
    const detected = await sharp(data, { failOn: 'error' }).metadata().catch(() => null);
    if (!detected?.format) throw new NotFoundException('文件不存在');
    res.type(`image/${detected.format}`);
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Disposition', 'inline');
    res.send(data);
  }
}
