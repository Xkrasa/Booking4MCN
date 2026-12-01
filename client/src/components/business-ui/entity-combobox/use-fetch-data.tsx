'use client';

import { logger } from '@/lib/logger';
import { useCallback, useEffect, useRef, useState } from 'react';

export type UseFetchDataOptions<T> = {
  fetchFn: (search: string) => Promise<{ items: T[] }>;
  enabled: boolean;
  search: string;
  onSearch?: (search: string) => void;
};

export type UseFetchDataResult<T> = {
  data: T[] | undefined;
  isFetching: boolean;
  isError: boolean;
  isSuccess: boolean;
  fetchStatus: 'fetching' | 'idle';
  refetch: () => Promise<void>;
};

export function useFetchData<T>({
  fetchFn,
  enabled,
  search,
  onSearch,
}: UseFetchDataOptions<T>): UseFetchDataResult<T> {
  const [data, setData] = useState<T[] | undefined>();
  const [isFetching, setIsFetching] = useState(false);
  const [isError, setIsError] = useState(false);
  const [isSuccess, setIsSuccess] = useState(false);

  // 固化 fetchFn 引用，避免消费方传内联函数时 fetchData 每次渲染重建
  const fetchFnRef = useRef(fetchFn);
  fetchFnRef.current = fetchFn;

  // 请求序号守卫：响应落地前比对是否仍是最新一次请求，过期即丢弃
  const requestIdRef = useRef(0);

  const fetchData = useCallback(async () => {
    const requestId = (requestIdRef.current += 1);

    if (!enabled || search.trim() === '') {
      setData([]);
      setIsSuccess(true);
      return;
    }

    try {
      setIsFetching(true);
      setIsError(false);

      const result = await fetchFnRef.current(search);

      if (requestId !== requestIdRef.current) {
        return;
      }

      setData(result?.items || []);
      setIsSuccess(true);
      setIsError(false);
    } catch (error) {
      if (requestId !== requestIdRef.current) {
        return;
      }
      logger.error('Failed to fetch data:', error);
      setIsError(true);
      setIsSuccess(false);
      setData([]);
    } finally {
      if (requestId === requestIdRef.current) {
        setIsFetching(false);
      }
    }
  }, [enabled, search]);

  useEffect(() => {
    if (enabled && search.trim() !== '') {
      fetchData();
    } else {
      setData(undefined);
      setIsSuccess(true);
    }
  }, [search, enabled, fetchData]);

  // 单独处理 onSearch 回调
  useEffect(() => {
    onSearch?.(search);
  }, [search, onSearch]);

  return {
    data,
    isFetching,
    isError,
    isSuccess,
    fetchStatus: isFetching ? 'fetching' : 'idle',
    refetch: fetchData,
  };
}
