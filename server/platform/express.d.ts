export interface RequestUserContext {
  userId: string;
  userName?: string;
  email?: string;
  roles?: string[];
  tenantId?: string;
}

declare global {
  namespace Express {
    interface Request {
      userContext?: RequestUserContext;
      __platform_data__?: Record<string, unknown>;
    }
  }
}
