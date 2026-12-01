type LogArgs = unknown[];

const isDev =
  typeof process !== 'undefined' && process.env?.NODE_ENV !== 'production';

/** 开源版轻量前端日志封装 */
export const logger = {
  debug: (...args: LogArgs) => {
    if (isDev) {
      console.debug('[app]', ...args);
    }
  },
  info: (...args: LogArgs) => {
    console.info('[app]', ...args);
  },
  warn: (...args: LogArgs) => {
    console.warn('[app]', ...args);
  },
  error: (...args: LogArgs) => {
    console.error('[app]', ...args);
  },
};
