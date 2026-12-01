import { HttpException, HttpStatus, Injectable } from '@nestjs/common';

interface Entry { failures: number[]; blockedUntil: number }

/** 有界、进程内登录限流；多实例部署应在外层网关使用共享限流。 */
@Injectable()
export class LoginThrottleService {
  private readonly entries = new Map<string, Entry>();
  private readonly windowMs = 10 * 60_000;
  private readonly blockMs = 15 * 60_000;

  assertAllowed(ip: string, username: string): void {
    this.prune();
    const now = Date.now();
    for (const key of [`ip:${ip}`, `account:${username.toLowerCase()}`, `pair:${ip}:${username.toLowerCase()}`]) {
      const entry = this.entries.get(key);
      if (entry && entry.blockedUntil > now) {
        throw new HttpException('登录尝试过于频繁，请稍后重试', HttpStatus.TOO_MANY_REQUESTS);
      }
    }
  }

  failed(ip: string, username: string): void {
    this.prune();
    const now = Date.now();
    for (const [key, max] of [[`ip:${ip}`, 30], [`account:${username.toLowerCase()}`, 10], [`pair:${ip}:${username.toLowerCase()}`, 5]] as const) {
      let entry = this.entries.get(key);
      if (!entry && this.entries.size >= 5000) {
        // 容量耗尽时对新增键失败关闭；绝不淘汰仍处于阻断期的既有条目。
        throw new HttpException('登录尝试过于频繁，请稍后重试', HttpStatus.TOO_MANY_REQUESTS);
      }
      entry ??= { failures: [], blockedUntil: 0 };
      entry.failures = entry.failures.filter((at) => now - at < this.windowMs);
      entry.failures.push(now);
      if (entry.failures.length >= max) entry.blockedUntil = now + this.blockMs;
      this.entries.set(key, entry);
    }
  }

  succeeded(ip: string, username: string): void {
    this.entries.delete(`account:${username.toLowerCase()}`);
    this.entries.delete(`pair:${ip}:${username.toLowerCase()}`);
  }

  private prune(): void {
    if (this.entries.size < 5000) return;
    const now = Date.now();
    for (const [key, entry] of this.entries) {
      if (entry.blockedUntil <= now && !entry.failures.some((at) => now - at < this.windowMs)) this.entries.delete(key);
    }
    if (this.entries.size >= 5000) {
      // 仅淘汰不再处于阻断、且窗口内没有失败记录的旧项；活跃阻断永不清除。
      const removable = [...this.entries.entries()]
        .filter(([, entry]) => entry.blockedUntil <= now && !entry.failures.some((at) => now - at < this.windowMs))
        .slice(0, 1000);
      removable.forEach(([key]) => this.entries.delete(key));
    }
  }
}
