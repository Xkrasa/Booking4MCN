import { Link } from 'react-router-dom';
import { FileQuestion } from 'lucide-react';
import { Button } from '@/components/ui/button';

const NotFound = () => {
  return (
    <div className="flex min-h-screen min-h-dvh flex-col items-center justify-center gap-4 bg-background p-8 text-center">
      <div className="flex size-11 items-center justify-center rounded-lg border border-border bg-card">
        <FileQuestion className="size-5 text-muted-foreground" aria-hidden="true" />
      </div>
      <div>
        <h1 className="text-lg font-bold tracking-tight text-foreground">
          页面不存在（404）
        </h1>
        <p className="mt-1 text-xs text-muted-foreground">
          访问的链接已失效或地址有误，请返回首页继续操作。
        </p>
      </div>
      <div className="flex items-center gap-2">
        <Button asChild size="sm" className="rounded-md">
          <Link to="/streamer-booking">返回直播间预约</Link>
        </Button>
        <Button asChild variant="outline" size="sm" className="rounded-md">
          <Link to="/admin/schedule">前往排班总览</Link>
        </Button>
      </div>
    </div>
  );
};

export default NotFound;
