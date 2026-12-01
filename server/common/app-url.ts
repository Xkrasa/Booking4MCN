/** 获取系统对外访问基址（用于通知中的跳转链接，去掉末尾斜杠） */
export function getAppPublicUrl(): string {
  return (process.env.APP_PUBLIC_URL || 'http://localhost:3000').replace(/\/+$/, '');
}
