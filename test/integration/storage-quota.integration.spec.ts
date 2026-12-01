import { FileAccessService } from '@server/modules/storage/file-access.service';
import type { PostgresJsDatabase } from '@server/platform';
import { createDb } from './support/test-db';
import {
  createSql,
  describeIntegration,
  requireIntegrationUrl,
  setupTestDatabase,
  truncateTables,
  type IntegrationSql,
} from './support/test-db';

/** 原生 SQL 的 Date 参数必须真实经过 postgres.js；mock 无法覆盖驱动参数序列化。 */
describeIntegration('storage quota — real PostgreSQL parameters', () => {
  let client: IntegrationSql;

  beforeAll(async () => {
    client = createSql(requireIntegrationUrl());
    await setupTestDatabase(client);
  });

  beforeEach(async () => {
    await truncateTables(client, ['local_file']);
  });

  afterAll(async () => {
    if (client) await client.end({ timeout: 5 });
  });

  it('24 小时配额与过期临时图片查询可执行并返回正确边界', async () => {
    const files = new FileAccessService(
      createDb(client) as unknown as PostgresJsDatabase,
    );
    const now = Date.now();
    await client`
      INSERT INTO local_file (name, owner_user_id, bytes, created_at)
      VALUES
        ('11111111-1111-4111-8111-111111111111.webp', 'quota-owner', 40, now()),
        ('22222222-2222-4222-8222-222222222222.webp', 'quota-owner', 60, now() - interval '2 days')
    `;

    await expect(
      files.bytesUploadedSince('quota-owner', new Date(now - 86_400_000)),
    ).resolves.toBe(40);
    await expect(
      files.deleteAbandonedUploads(new Date(now - 86_400_000)),
    ).resolves.toEqual(['22222222-2222-4222-8222-222222222222.webp']);
    expect(
      (await client`SELECT count(*)::int AS count FROM local_file`)[0].count,
    ).toBe(1);
  });
});
