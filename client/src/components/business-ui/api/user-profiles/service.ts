import type { AccountType } from '../users/service';

export type UserProfileData =
  | {
      useLarkCard: false;
      userProfileInfo: {
        name?: string;
        avatar?: string;
        email?: string;
        userStatus: 0 | 1 | 2 | 3 | 4 | 5 | 6;
        userType: '_employee' | '_externalUser';
      };
    }
  | {
      useLarkCard: true;
      larkCardParam: {
        needRedirect?: boolean;
        redirectURL?: string;
        larkAppID: string;
        jsAPITicket: string;
        larkOpenID: string;
        targetLarkOpenID: string;
      };
    };

export function getAssetsUrl(path: string): string {
  return path.startsWith('/') ? path : `/${path}`;
}

export async function fetchUserProfile(
  userId: string,
  _accountType: AccountType = 'local',
  _signal?: AbortSignal,
): Promise<UserProfileData> {
  return {
    useLarkCard: false,
    userProfileInfo: {
      name: userId,
      userStatus: 2,
      userType: '_employee',
    },
  };
}

export type { AccountType };
