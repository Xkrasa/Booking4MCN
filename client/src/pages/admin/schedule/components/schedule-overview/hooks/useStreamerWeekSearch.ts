import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { getStreamerSearch } from '@/api/admin-schedule';

/** 输入停顿多久才发请求（快速连续输入只打最后一次） */
const SEARCH_DEBOUNCE_MS = 300;

/**
 * 主播预约搜索数据层：当前周全房间直播预约检索（关键词为空不请求）。
 *
 * 关键词先过一道防抖再进 queryKey：此前每个按键都是一个新 key，等于按字发请求，
 * 快速输入会打出一串没人读的响应（还可能撞平台限流）。
 */
export function useStreamerWeekSearch(weekStartKey: string, keyword: string) {
  const trimmed = keyword.trim();
  const [debounced, setDebounced] = useState(trimmed);

  useEffect(() => {
    if (trimmed === debounced) return;
    const timer = setTimeout(() => setDebounced(trimmed), SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [trimmed, debounced]);

  return useQuery({
    queryKey: ['streamer-search', weekStartKey, debounced],
    queryFn: () => getStreamerSearch(weekStartKey, debounced),
    enabled: debounced.length > 0,
    staleTime: 30 * 1000,
    retry: 1,
  });
}
