import type { ReactNode } from 'react';

interface AppContainerProps {
  children: ReactNode;
  defaultTheme?: 'light' | 'dark';
}

/** 开源版根应用容器（替代平台 AppContainer） */
export function AppContainer({ children }: AppContainerProps) {
  return <div className="min-h-screen bg-background text-foreground">{children}</div>;
}
