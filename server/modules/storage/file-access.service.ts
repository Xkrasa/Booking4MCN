import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  type NestInterceptor,
} from '@nestjs/common';
import { finalize, type Observable } from 'rxjs';
import { sql } from 'drizzle-orm';
import { Cron, CronExpression } from '@nestjs/schedule';
import { Logger } from '@nestjs/common';
import { unlink } from 'node:fs/promises';
import { resolve, sep } from 'node:path';
import type { Request } from 'express';
import { DRIZZLE_DATABASE, type PostgresJsDatabase } from '@server/platform';
import { localFile } from '@server/database/schema';
import { isAdminUserId } from '@server/common/admin-ids';
import { resolveUserRoles } from '@server/common/roles';
import { resolveStaffByUserId } from '@server/common/staff-registry';
import { isOwnArtistSlot } from '@server/common/artist-slot';
import { isResponsibleBookingOwner } from '@server/common/responsible-operator';

const LOCAL_FILE_URL = '/api/files/';
const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
const DAILY_QUOTA_BYTES = 500 * 1024 * 1024;
const UPLOAD_RESERVATION = Symbol('uploadReservation');

interface FileOwner { ownerUserId: string }
interface DebugReference {
  domain: 'debug';
  bookedBy: string | null;
  createdBy: string | null;
  operatorName: string | null;
  sphId: string | null;
  technicianId: string | null;
}
interface MakeupReference {
  domain: 'makeup';
  bookedBy: string | null;
  createdBy: string | null;
  operatorName: string | null;
  sphId: string | null;
  artistName: string | null;
}
type FileReference = DebugReference | MakeupReference | { domain: 'waiver' };
type UploadRequest = Request & {
  [UPLOAD_RESERVATION]?: { userKey: string; bytes: number };
};

/** 本地文件元数据与业务对象授权；未绑定预览图只归上传者和管理员。 */
@Injectable()
export class FileAccessService {
  constructor(@Inject(DRIZZLE_DATABASE) private readonly db: PostgresJsDatabase) {}

  async recordUpload(name: string, ownerUserId: string, bytes: number): Promise<void> {
    await this.db.insert(localFile).values({ name, ownerUserId, bytes });
  }

  /** 仅清理上传后仍未绑定任何业务对象且超过保留期的临时文件元数据。 */
  async deleteAbandonedUploads(olderThan: Date): Promise<string[]> {
    const rows = await this.db.execute(sql`
      DELETE FROM local_file f
      WHERE f.created_at < ${olderThan.toISOString()}::timestamptz
        AND NOT EXISTS (
          SELECT 1 FROM debug_booking b
          WHERE b.before_image IN (f.name, ${LOCAL_FILE_URL} || f.name)
             OR b.onsite_image IN (f.name, ${LOCAL_FILE_URL} || f.name)
             OR b.feedback_image IN (f.name, ${LOCAL_FILE_URL} || f.name)
        )
        AND NOT EXISTS (
          SELECT 1 FROM makeup_booking b
          WHERE b.makeup_effect_image IN (f.name, ${LOCAL_FILE_URL} || f.name)
             OR b.onscreen_image IN (f.name, ${LOCAL_FILE_URL} || f.name)
        )
        AND NOT EXISTS (
          SELECT 1 FROM attendance_log a
          WHERE a.waive_image_url IN (f.name, ${LOCAL_FILE_URL} || f.name)
        )
        AND NOT EXISTS (
          SELECT 1 FROM makeup_attendance a
          WHERE a.waive_image_url IN (f.name, ${LOCAL_FILE_URL} || f.name)
        )
      RETURNING f.name
    `) as unknown as Array<{ name: string }>;
    return rows.map((row) => row.name);
  }

  async bytesUploadedSince(userId: string, since: Date): Promise<number> {
    const rows = await this.db.execute(sql`
      SELECT COALESCE(sum(bytes), 0)::int AS bytes
      FROM local_file WHERE owner_user_id = ${userId} AND created_at >= ${since.toISOString()}::timestamptz
    `) as unknown as Array<{ bytes: number }>;
    return rows[0]?.bytes ?? 0;
  }

  async assertCanRead(name: string, req: Request): Promise<void> {
    const userId = req.userContext?.userId ?? '';
    const userName = req.userContext?.userName ?? '';
    if (isAdminUserId(userId)) return;

    const files = await this.db.execute(sql`
      SELECT owner_user_id AS "ownerUserId" FROM local_file WHERE name = ${name} LIMIT 1
    `) as unknown as FileOwner[];
    const file = files[0];
    if (!file) throw new ForbiddenException('无权访问该图片');
    if (file.ownerUserId === userId) return;

    const reference = await this.findReference(name);
    if (!reference) throw new ForbiddenException('图片尚未绑定可读取的业务对象');
    if (reference.domain === 'waiver') throw new ForbiddenException('无权访问该图片');

    const roles = resolveUserRoles(userId);
    if (roles.some((role) => role === 'branch_viewer' || role === 'team_leader')) return;
    if (reference.bookedBy === userId || reference.createdBy === userId) return;
    if (await isResponsibleBookingOwner(this.db, {
      bookedBy: reference.bookedBy,
      operatorName: reference.operatorName,
      sphId: reference.sphId,
      userId,
      userName,
    })) return;

    if (reference.domain === 'debug') {
      if (reference.technicianId === userId || roles.includes('debug_leader')) return;
    } else if (isOwnArtistSlot(resolveStaffByUserId(userId), reference.artistName ?? '')) {
      return;
    }
    throw new ForbiddenException('无权访问该图片');
  }

  private async findReference(name: string): Promise<FileReference | null> {
    const url = `${LOCAL_FILE_URL}${name}`;
    const debugRows = await this.db.execute(sql`
      SELECT 'debug' AS domain, booked_by AS "bookedBy", _created_by AS "createdBy",
             operator_name AS "operatorName", streamer_sph_id AS "sphId", technician_id AS "technicianId"
      FROM debug_booking
      WHERE before_image IN (${name}, ${url}) OR onsite_image IN (${name}, ${url})
         OR feedback_image IN (${name}, ${url}) LIMIT 1
    `) as unknown as DebugReference[];
    if (debugRows[0]) return debugRows[0];

    const makeupRows = await this.db.execute(sql`
      SELECT 'makeup' AS domain, booked_by AS "bookedBy", _created_by AS "createdBy",
             operator_name AS "operatorName", associated_sph_id AS "sphId", artist_name AS "artistName"
      FROM makeup_booking
      WHERE makeup_effect_image IN (${name}, ${url}) OR onscreen_image IN (${name}, ${url}) LIMIT 1
    `) as unknown as MakeupReference[];
    if (makeupRows[0]) return makeupRows[0];

    const waivers = await this.db.execute(sql`
      SELECT 1 FROM attendance_log WHERE waive_image_url IN (${name}, ${url})
      UNION ALL SELECT 1 FROM makeup_attendance WHERE waive_image_url IN (${name}, ${url}) LIMIT 1
    `) as unknown as unknown[];
    return waivers.length > 0 ? { domain: 'waiver' } : null;
  }
}

/** 有界进程内上传频率 + 数据库持久化的 24 小时用户配额；多实例仍需网关共享限流。 */
@Injectable()
export class UploadRateLimitGuard implements CanActivate {
  private readonly attempts = new Map<string, number[]>();
  private readonly pendingBytes = new Map<string, number>();

  constructor(private readonly files: FileAccessService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<UploadRequest>();
    const now = Date.now();
    const userKey = `user:${req.userContext?.userId ?? ''}`;
    const ipKey = `ip:${req.ip || req.socket.remoteAddress || 'unknown'}`;
    this.assertFrequency(userKey, 12, now);
    this.assertFrequency(ipKey, 30, now);

    const contentLength = Number(req.headers['content-length'] ?? 0);
    if (!Number.isFinite(contentLength) || contentLength < 0 || contentLength > MAX_UPLOAD_BYTES + 1024 * 1024) {
      throw new HttpException('图片大小不得超过 10 MB', HttpStatus.PAYLOAD_TOO_LARGE);
    }
    const reservation = Math.min(Math.max(contentLength, 0), MAX_UPLOAD_BYTES);
    const persisted = await this.files.bytesUploadedSince(
      req.userContext?.userId ?? '',
      new Date(now - 24 * 3600_000),
    );
    const pending = this.pendingBytes.get(userKey) ?? 0;
    if (persisted + pending + reservation > DAILY_QUOTA_BYTES) {
      throw new HttpException('24 小时上传配额已用尽', HttpStatus.TOO_MANY_REQUESTS);
    }
    this.pendingBytes.set(userKey, pending + reservation);
    req[UPLOAD_RESERVATION] = { userKey, bytes: reservation };
    return true;
  }

  commit(req: Request): void {
    this.release(req);
  }

  release(req: Request): void {
    const reservation = (req as UploadRequest)[UPLOAD_RESERVATION];
    if (!reservation) return;
    const remaining = (this.pendingBytes.get(reservation.userKey) ?? 0) - reservation.bytes;
    if (remaining > 0) this.pendingBytes.set(reservation.userKey, remaining);
    else this.pendingBytes.delete(reservation.userKey);
    delete (req as UploadRequest)[UPLOAD_RESERVATION];
  }

  private assertFrequency(key: string, maximum: number, now: number): void {
    const recent = (this.attempts.get(key) ?? []).filter((at) => now - at < 60_000);
    if (recent.length >= maximum) {
      throw new HttpException('上传过于频繁，请稍后重试', HttpStatus.TOO_MANY_REQUESTS);
    }
    recent.push(now);
    this.attempts.set(key, recent);
    if (this.attempts.size > 5000) {
      for (const [entryKey, values] of this.attempts) {
        if (!values.some((at) => now - at < 60_000)) this.attempts.delete(entryKey);
      }
      if (this.attempts.size >= 5000) {
        throw new HttpException('上传服务繁忙，请稍后重试', HttpStatus.TOO_MANY_REQUESTS);
      }
    }
  }
}

/** Multer 在 guard 之后运行；无论成功、解码失败还是业务落库失败都释放预留配额。 */
@Injectable()
export class UploadReservationInterceptor implements NestInterceptor {
  constructor(private readonly uploadLimit: UploadRateLimitGuard) {}

  intercept(context: ExecutionContext, next: { handle(): Observable<unknown> }): Observable<unknown> {
    const req = context.switchToHttp().getRequest<Request>();
    return next.handle().pipe(finalize(() => this.uploadLimit.release(req)));
  }
}

/** 每日回收未绑定业务对象且超过 24 小时的临时图片，避免失败/放弃上传无限占盘。 */
@Injectable()
export class AbandonedUploadCleanupService {
  private readonly logger = new Logger(AbandonedUploadCleanupService.name);

  constructor(private readonly files: FileAccessService) {}

  @Cron(CronExpression.EVERY_DAY_AT_3AM)
  async cleanup(): Promise<void> {
    const names = await this.files.deleteAbandonedUploads(new Date(Date.now() - 24 * 3600_000));
    const root = resolve(process.cwd(), process.env.UPLOAD_DIR || 'uploads');
    for (const name of names) {
      const path = resolve(root, name);
      if (!path.startsWith(root + sep)) continue;
      await unlink(path).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') this.logger.warn(`临时图片清理失败: ${name}`);
      });
    }
  }
}
