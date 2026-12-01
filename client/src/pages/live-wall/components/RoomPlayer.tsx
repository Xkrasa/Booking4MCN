import { useCallback, useEffect, useRef, useState } from 'react';
import { Loader2, VideoOff, Volume2, VolumeX } from 'lucide-react';
import { cn } from '@/lib/utils';
import { relayHlsUrl } from '@shared/live-wall-relay';
import { RELAY_BASE } from '@/lib/live-wall-relay';
import { logger } from '@/lib/logger';
import { Image } from '@client/src/components/ui/image';
import { useRelayCover } from '../hooks/useRelayCover';

/**
 * 抽屉里的实时画面：只播**这一路**。
 *
 * 四级阶梯（见 ADR-0020）：
 * 1. `hls.js` 播本机中继切出来的 HLS（正常路径）；
 * 2. 浏览器原生支持 HLS（Safari）→ 直接 `<video src>`；
 * 3. 本机没有中继 / HLS 反复失败 → 退回封面图并说明原因；
 * 4. 连封面都没有 → 占位。
 *
 * 画面容器为竖屏友好的固定高度监看框（280px），并常驻右上角静音/开声切换控件，
 * 既避免 16:9 盒子把竖屏直播挤成细条，也让值班人能随时一键静音。
 */

type PlayerState = 'connecting' | 'playing' | 'unavailable' | 'failed';

const MAX_ATTEMPTS = 2;

/** 开场音量：够听清楚，又不至于在监控室吓人一跳 */
const DEFAULT_VOLUME = 0.6;

interface RoomPlayerProps {
  sphId: string;
  coverSrc: string | null;
  relayAvailable: boolean;
  /** 中继层给出的具体原因（会话失效/心跳过期等），黑屏时直接告诉人为什么 */
  sourceMessage?: string | null;
}

export function RoomPlayer({ sphId, coverSrc, relayAvailable, sourceMessage }: RoomPlayerProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const hlsRef = useRef<{ destroy: () => void } | null>(null);
  const retryRef = useRef<number | null>(null);
  const [state, setState] = useState<PlayerState>('connecting');
  /** 浏览器拒了「有声自动播放」时置 true，降级为静音播放并露出明确解锁提示 */
  const [needsTapForSound, setNeedsTapForSound] = useState(false);
  const [isMuted, setIsMuted] = useState(false);
  const readyCover = useRelayCover(coverSrc);

  /**
   * 起播：先试**有声**，被拒再静音重试。
   * 顺序不能反——先静音播、再偷偷取消静音，Chrome 会在取消静音那一刻把画面停掉。
   */
  const startPlayback = useCallback(async (video: HTMLVideoElement) => {
    try {
      video.volume = DEFAULT_VOLUME;
      video.muted = false;
      await video.play();
      setNeedsTapForSound(false);
      setIsMuted(false);
    } catch {
      video.muted = true;
      setNeedsTapForSound(true);
      setIsMuted(true);
      try {
        await video.play();
      } catch {
        // 真播不了的情况交给看门狗（8s 后判 failed）
      }
    }
  }, []);

  /** 点一下切换静音 / 解锁声音：点击是合法手势，一定能出声 */
  const toggleSound = useCallback(() => {
    const video = videoRef.current;
    if (!video) return;
    if (video.muted || needsTapForSound) {
      video.muted = false;
      video.volume = DEFAULT_VOLUME;
      void video.play().catch(() => undefined);
      setNeedsTapForSound(false);
      setIsMuted(false);
    } else {
      video.muted = true;
      setIsMuted(true);
    }
  }, [needsTapForSound]);

  // 看门狗：起播 8s 后画面仍没推进（currentTime 一直是 0）就判失败、退回封面
  useEffect(() => {
    if (state !== 'connecting') return;
    const timer = window.setTimeout(() => {
      const video = videoRef.current;
      if (!video || video.currentTime > 0.1) return;
      setState('failed');
    }, 8000);
    return () => window.clearTimeout(timer);
  }, [state]);

  const teardown = useCallback(() => {
    hlsRef.current?.destroy();
    hlsRef.current = null;
    if (retryRef.current !== null) window.clearTimeout(retryRef.current);
    retryRef.current = null;
  }, []);

  // 「真正在播」只认 video 自己的事件：manifest 解析 ≠ 有画面
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    const onPlaying = () => setState('playing');
    const onWaiting = () => setState((prev) => (prev === 'playing' ? 'connecting' : prev));
    video.addEventListener('playing', onPlaying);
    video.addEventListener('waiting', onWaiting);
    return () => {
      video.removeEventListener('playing', onPlaying);
      video.removeEventListener('waiting', onWaiting);
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    setState(relayAvailable ? 'connecting' : 'unavailable');
    if (!relayAvailable) return;

    const start = async () => {
      const video = videoRef.current;
      if (!video) return;
      const url = relayHlsUrl(RELAY_BASE, sphId);

      // hls.js 优先（仅大屏页懒加载，不进主包）。
      // 原生 HLS 只在 `Hls.isSupported()` 为假时兜底（Safari / iOS）。
      const { default: Hls } = await import('hls.js');
      if (cancelled) return;
      if (!Hls.isSupported()) {
        if (video.canPlayType('application/vnd.apple.mpegurl')) {
          video.src = url;
          void startPlayback(video);
          return;
        }
        setState('failed');
        return;
      }

      let attempt = 0;
      const attach = () => {
        const hls = new Hls({ lowLatencyMode: false, maxBufferLength: 10 });
        hlsRef.current = hls;
        hls.on(Hls.Events.MANIFEST_PARSED, () => {
          void startPlayback(video);
        });
        hls.on(Hls.Events.ERROR, (_event, data) => {
          if (!data.fatal) return;
          logger.warn(`[RoomPlayer] 播放失败 ${data.type}/${data.details}`);
          attempt += 1;
          hls.destroy();
          hlsRef.current = null;
          if (cancelled) return;
          if (attempt >= MAX_ATTEMPTS) {
            setState('failed');
            return;
          }
          retryRef.current = window.setTimeout(() => {
            retryRef.current = null;
            if (!cancelled) attach();
          }, 1500 * attempt);
        });
        hls.loadSource(url);
        hls.attachMedia(video);
      };
      attach();
    };

    void start();
    return () => {
      cancelled = true;
      teardown();
    };
  }, [sphId, relayAvailable, teardown, startPlayback]);

  const showVideo = state === 'playing';
  const showCover = !showVideo && Boolean(readyCover);

  return (
    <div className="relative h-[260px] w-full overflow-hidden bg-tone-neutral-950 sm:h-[290px]">
      <video
        ref={videoRef}
        playsInline
        className={cn('size-full object-contain', showVideo ? 'opacity-100' : 'opacity-0')}
      />
      {showCover && (
        <Image
          src={readyCover ?? undefined}
          alt=""
          className="absolute inset-0 size-full object-contain"
        />
      )}

      {/* 播放中 HUD：左上实时标识 + 右上随时可控的静音/开声按钮 */}
      {showVideo && (
        <>
          <div className="pointer-events-none absolute left-2.5 top-2.5 inline-flex items-center gap-1.5 rounded bg-foreground/80 px-2 py-0.5 font-mono text-xs font-bold tracking-wider text-background">
            <span className="size-1.5 rounded-full bg-tone-ok-500" aria-hidden="true" />
            LIVE
          </div>
          <button
            type="button"
            onClick={toggleSound}
            aria-label={isMuted || needsTapForSound ? '开启声音' : '静音'}
            className="absolute right-2.5 top-2.5 inline-flex items-center gap-1 rounded-md border border-border/30 bg-foreground/80 px-2.5 py-1 text-xs font-medium text-background transition-colors hover:bg-foreground"
          >
            {isMuted || needsTapForSound ? (
              <>
                <VolumeX className="size-3.5" />
                <span>{needsTapForSound ? '点击开启声音' : '已静音'}</span>
              </>
            ) : (
              <>
                <Volume2 className="size-3.5" />
                <span>声音开</span>
              </>
            )}
          </button>
        </>
      )}

      {!showVideo && (
        <div className="absolute inset-0 flex items-center justify-center p-4">
          <div className="flex max-w-full flex-col items-center gap-1 rounded-md border border-background/15 bg-foreground/85 px-3.5 py-2.5 text-center text-background">
            <span className="flex items-center gap-1.5 text-xs font-medium">
              {state === 'connecting' && (
                <>
                  <Loader2 className="size-3.5 animate-spin" />
                  连接实时画面…
                </>
              )}
              {state === 'unavailable' && (
                <>
                  <VideoOff className="size-3.5" />
                  本机无画面源（中继未运行）
                </>
              )}
              {state === 'failed' && (
                <>
                  <VideoOff className="size-3.5" />
                  实时画面暂不可用，已退回封面
                </>
              )}
            </span>
            {(state === 'unavailable' || state === 'failed') && sourceMessage && (
              <span className="text-xs text-background/80">{sourceMessage}</span>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
