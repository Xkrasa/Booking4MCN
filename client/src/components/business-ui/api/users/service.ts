import type { I18nText } from '@client/src/components/business-ui/types/user';

export type AccountType = 'local' | 'lark';

export interface UserInfo {
  userID?: string;
  larkUserID?: string;
  name: I18nText;
  userType?: '_employee' | '_externalUser';
  department?: {
    departmentID?: string;
    name?: I18nText;
  };
  tenantName?: string;
}

export interface SearchUsersParams {
  query?: string;
  pageSize?: number;
  searchExternalContact?: boolean;
}

export interface SearchUsersResponse {
  data: {
    userList: Array<UserInfo & { avatar?: string; tenantName?: string }>;
  };
}

export interface BatchGetUsersResponse {
  data: {
    userInfoMap: Record<string, UserInfo & { avatar: { image: { large: string } } }>;
  };
}

export interface ConvertExternalContactResponse {
  data: {
    userInfo: {
      userID: string;
    };
  };
}

export async function searchUsers(
  _params: SearchUsersParams,
): Promise<SearchUsersResponse> {
  return { data: { userList: [] } };
}

export async function listUsersByIds(
  _userIds: string[],
): Promise<BatchGetUsersResponse> {
  return { data: { userInfoMap: {} } };
}

export async function convertExternalContact(
  larkUserID: string,
): Promise<ConvertExternalContactResponse> {
  return { data: { userInfo: { userID: larkUserID } } };
}
