/**
 * 名册快照的测试装配器。
 *
 * 角色与在岗推导现在都读 `@server/common/staff-registry` 的**进程内快照**，因此用例不再
 * 通过环境变量（`MAKEUP_ARTIST_NAMES` / `DEBUG_TECHNICIAN_NAMES`）伪造角色，
 * 而是直接装配一份名册。这也是有意的：环境变量伪造的正是这一轮拆掉的那条「按姓名匹配」的路。
 *
 * ⚠️ 快照是**模块级单例**，会被同一测试文件内的所有用例共享。用例应当在 `beforeEach` 里
 * 重新 `seedStaffRoster(...)`（或调用 `resetStaffSnapshotForTests()`），否则会相互污染。
 */

import {
  buildStaffRecords,
  replaceStaffSnapshot,
  type StaffRoleRowInput,
  type StaffRowInput,
} from '@server/common/staff-registry';

export interface SeedRole {
  role: string;
  /** 默认 true */
  active?: boolean;
  domainCode?: string | null;
  weekendRotation?: boolean;
}

export interface SeedMember {
  userId: string;
  name: string;
  /** 默认 'active' */
  status?: 'active' | 'disabled';
  roles?: SeedRole[];
  /** 负责的妆造工位名，逗号分隔；默认 null */
  artistSlots?: string | null;
}

/** 用给定成员整体替换名册快照 */
export function seedStaffRoster(members: readonly SeedMember[]): void {
  const staffRows: StaffRowInput[] = [];
  const roleRows: StaffRoleRowInput[] = [];

  members.forEach((member, index) => {
    const staffId = `staff-${index + 1}`;
    staffRows.push({
      id: staffId,
      userId: member.userId,
      name: member.name,
      openId: null,
      artistSlots: member.artistSlots ?? null,
      status: member.status ?? 'active',
    });
    for (const role of member.roles ?? []) {
      roleRows.push({
        staffId,
        role: role.role,
        active: role.active ?? true,
        domainCode: role.domainCode ?? null,
        weekendRotation: role.weekendRotation ?? false,
      });
    }
  });

  replaceStaffSnapshot(buildStaffRecords(staffRows, roleRows));
}

/**
 * 最常用的名册：两位调试师（大小周轮值组，锚点周由 debug_a 值班）+ 一位妆造师 + 一位组长。
 *
 * 调试师的域内标识刻意沿用历史值 `debug_a` / `debug_b`，好让「导出/在岗/轮值」的既有断言
 * 继续成立——它们守的是行为，不是实现。
 */
export function seedDefaultStaffRoster(): void {
  seedStaffRoster([
    {
      userId: 'u-tech-a',
      name: '调试师甲',
      roles: [
        {
          role: 'debug_technician',
          domainCode: 'debug_a',
          weekendRotation: true,
        },
      ],
    },
    {
      userId: 'u-tech-b',
      name: '调试师乙',
      roles: [
        {
          role: 'debug_technician',
          domainCode: 'debug_b',
          weekendRotation: true,
        },
      ],
    },
    {
      userId: 'u-operator',
      name: '赵一',
      roles: [{ role: 'operator' }],
    },
  ]);
}
