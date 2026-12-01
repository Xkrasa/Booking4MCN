import type { ChatInfo } from '@client/src/components/business-ui/chat-select/types';

export type { ChatInfo };

export interface SearchChatsParams {
  query?: string;
  pageSize?: number;
}

export interface SearchChatsResponse {
  data: {
    result: {
      chatResult: {
        items: ChatInfo[];
      };
    };
  };
}

export interface BatchGetChatsResponse {
  data: {
    chatInfoMap: Record<string, ChatInfo>;
  };
}

export async function searchChats(
  _params: SearchChatsParams,
): Promise<SearchChatsResponse> {
  return { data: { result: { chatResult: { items: [] } } } };
}

export async function listChatsByIds(
  _chatIds: string[],
): Promise<BatchGetChatsResponse> {
  return { data: { chatInfoMap: {} } };
}
