import 'dotenv/config';
import postgres from 'postgres';
import { drizzle } from 'drizzle-orm/postgres-js';
import { and, eq, isNull } from 'drizzle-orm';
import {
  liveRoom,
  localAccount,
  localStreamer,
  makeupRoom,
  staff,
  staffRole,
  systemSetting,
} from '../server/database/schema';
import { DEFAULT_SYSTEM_SETTINGS } from '../shared/system-settings';
import { hashPasswordAsync } from '../server/platform/jwt.util';
import { assertInitialPasswordPolicy, parseRuntimeConfig } from '../server/platform/runtime-config';

async function main() {
  const config = parseRuntimeConfig();
  const client = postgres(config.databaseUrl, { max: 1 });
  const db = drizzle(client);

  try {
    const adminUserId = '1000000000000001';
    const adminUsername = 'admin';
    const adminPassword = assertInitialPasswordPolicy();
    const adminDisplayName = '系统管理员';

    // 1. 幂等创建初始管理员本地账号
    const existingAcc = await db
      .select()
      .from(localAccount)
      .where(eq(localAccount.username, adminUsername))
      .limit(1);

    if (existingAcc.length === 0) {
      await db.insert(localAccount).values({
        userId: adminUserId,
        username: adminUsername,
        email: 'admin@example.com',
        displayName: adminDisplayName,
        passwordHash: await hashPasswordAsync(adminPassword),
        status: 'active',
      });
      console.log(`[seed] 已创建初始管理员账号: ${adminUsername}`);
    } else {
      console.log(`[seed] 管理员账号已存在: ${adminUsername}，跳过`);
    }

    // 2. 幂等写入 staff 与 admin 角色
    let staffId: string;
    const existingStaff = await db
      .select()
      .from(staff)
      .where(eq(staff.userId, adminUserId))
      .limit(1);

    if (existingStaff.length === 0) {
      const [inserted] = await db
        .insert(staff)
        .values({
          userId: adminUserId,
          name: adminDisplayName,
          status: 'active',
          reviewedAt: new Date(),
        })
        .returning({ id: staff.id });
      staffId = inserted.id;
    } else {
      staffId = existingStaff[0].id;
    }

    const existingRole = await db
      .select()
      .from(staffRole)
      .where(
        and(eq(staffRole.staffId, staffId), eq(staffRole.role, 'admin')),
      )
      .limit(1);

    if (existingRole.length === 0) {
      await db.insert(staffRole).values({
        staffId,
        role: 'admin',
        active: true,
      });
      console.log('[seed] 已分配管理员 admin 角色');
    }

    // 3. 幂等初始化 3 个示例直播间
    const defaultRooms = [
      { name: 'Room-A1', floor: 'A区', sortOrder: 1 },
      { name: 'Room-A2', floor: 'A区', sortOrder: 2 },
      { name: 'Room-B1', floor: 'B区', sortOrder: 3 },
    ];
    for (const room of defaultRooms) {
      const found = await db
        .select()
        .from(liveRoom)
        .where(and(eq(liveRoom.name, room.name), isNull(liveRoom.deletedAt)))
        .limit(1);
      if (found.length === 0) {
        await db.insert(liveRoom).values({
          name: room.name,
          floor: room.floor,
          sortOrder: room.sortOrder,
          active: true,
        });
        console.log(`[seed] 已创建示例直播间: ${room.name}`);
      }
    }

    // 4. 幂等初始化 2 个示例妆造工位
    const defaultMakeupRooms = [
      { name: '妆造师A', sortOrder: 1 },
      { name: '妆造师B', sortOrder: 2 },
    ];
    for (const slot of defaultMakeupRooms) {
      const found = await db
        .select()
        .from(makeupRoom)
        .where(and(eq(makeupRoom.name, slot.name), isNull(makeupRoom.deletedAt)))
        .limit(1);
      if (found.length === 0) {
        await db.insert(makeupRoom).values({
          name: slot.name,
          sortOrder: slot.sortOrder,
          active: true,
        });
        console.log(`[seed] 已创建示例妆造工位: ${slot.name}`);
      }
    }

    // 5. 幂等初始化默认系统设置
    const existingSetting = await db
      .select()
      .from(systemSetting)
      .where(eq(systemSetting.key, 'global'))
      .limit(1);
    if (existingSetting.length === 0) {
      await db.insert(systemSetting).values({
        key: 'global',
        value: DEFAULT_SYSTEM_SETTINGS,
        updatedBy: adminUserId,
      });
      console.log('[seed] 已初始化默认系统设置');
    }

    // 6. 幂等初始化 3 条示例本地主播档案（零外部数仓即可体验完整预约流程）
    const demoStreamers = [
      {
        sphId: 'sph_demo_001',
        nickname: '示例主播A',
        operatorName: adminDisplayName,
        groupName: '默认运营组',
        compositeScore: '85',
        grade: 'S',
        monthlyRevenue: '120000',
      },
      {
        sphId: 'sph_demo_002',
        nickname: '示例主播B',
        operatorName: adminDisplayName,
        groupName: '默认运营组',
        compositeScore: '72',
        grade: 'A',
        monthlyRevenue: '65000',
      },
      {
        sphId: 'sph_demo_003',
        nickname: '示例主播C',
        operatorName: adminDisplayName,
        groupName: '默认运营组',
        compositeScore: '60',
        grade: 'B',
        monthlyRevenue: '28000',
      },
    ];
    for (const item of demoStreamers) {
      const found = await db
        .select()
        .from(localStreamer)
        .where(eq(localStreamer.sphId, item.sphId))
        .limit(1);
      if (found.length === 0) {
        await db.insert(localStreamer).values({
          ...item,
          active: true,
        });
        console.log(`[seed] 已创建示例主播档案: ${item.nickname} (${item.sphId})`);
      }
    }

    console.log('[seed] 初始化完成');
  } finally {
    await client.end({ timeout: 5 });
  }
}

main().catch((err) => {
  console.error('[seed] 执行失败:', err);
  process.exit(1);
});
