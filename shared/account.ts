import type { AssignableRoleEnum, StaffStatus } from './staff';
import type { UserRole } from './user-profile';

export type AccountStatus = 'active' | 'disabled';

export interface InitialAccountRoleInput {
  role: AssignableRoleEnum;
  domainCode?: string;
}

export interface AccountRoleSummary {
  role: UserRole;
  active: boolean;
  domainCode: string | null;
}

export interface AccountListItem {
  userId: string;
  username: string;
  email: string | null;
  displayName: string;
  status: AccountStatus;
  staffId?: string | null;
  staffStatus?: StaffStatus | null;
  roles?: AccountRoleSummary[];
  createdAt: string;
  updatedAt: string;
}

export interface CreateAccountBody {
  username: string;
  email?: string;
  displayName: string;
  password: string;
  initialRoles?: InitialAccountRoleInput[];
}

export interface UpdateAccountStatusBody {
  status: AccountStatus;
  disableStaff?: boolean;
}

export interface UpdateAccountStatusResult {
  userId: string;
  status: AccountStatus;
  staffDisabled?: boolean;
  releasedBookingCount?: number;
}
