import { useEffect, useRef } from "react";
import type { PlayerHandle } from "@/services/watch/syncEngine";

/**
 * Thin wrapper around YouTube's official IFrame Player API.
 * react-player v3 proved unreliable; the official API gives us precise
 * state events (buffering, ended), currentTime polling, and seeking.
 *
 * Note: YouTube's iframe only supports discrete playback rates
 * (0.75 / 1 / 1.25 ...), so fine rate-nudging is unavailable here —
 * the sync engine falls back to throttled micro-seeks instead.
 */

let ytApiPromise: Promise<void> | null = null;

function loadYouTubeApi(): Promise<void> {
  if (ytApiPromise) return ytApiPromise;
  ytApiPromise = new Promise<void>((resolve) => {
    if ((window as any).YT && (window as any).YT.Player) {
      resolve();
      return;
    }
    const prev = (window as any).onYouTubeIframeAPIReady;
    (window as any).onYouTubeIframeAPIReady = () => {
      prev?.();
      resolve();
    };
    const tag = document.createElement("script");
    tag.src = "https://www.youtube.com/iframe_api";
    document.head.appendChild(tag);
  });
  return ytApiPromise;
}

export function getYouTubeId(url: string): string | null {
  const m = url.match(/(?:youtube\.com\/(?:watch\?v=|embed\/|shorts\/)|youtu\.be\/)([a-zA-Z0-9_-]{11})/);
  return m ? m[1] : null;
}

interface YouTubePlayerProps {
  url: string;
  /** Render off-screen at 1x1 (used by the music player for audio-only). */
  hidden?: boolean;
  /** Fired once the underlying player can accept commands. */
  onHandle?: (h: PlayerHandle | null) => void;
  onReady?: () => void;
  onEnded?: () => void;
}

export default function YouTubePlayer({ url, hidden, onHandle, onReady, onEnded }: YouTubePlayerProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const playerRef = useRef<any>(null);
  const onEndedRef = useRef(onEnded);
  onEndedRef.current = onEnded;

  const videoId = getYouTubeId(url);

  useEffect(() => {
    let disposed = false;
    const el = containerRef.current;
    if (!videoId || !el) {
      // No valid video — tear down any existing player.
      if (playerRef.current) {
        try { playerRef.current.destroy(); } catch { /* noop */ }
        playerRef.current = null;
        onHandle?.(null);
      }
      return;
    }

    loadYouTubeApi().then(() => {
      if (disposed || !containerRef.current) return;
      // Replace container contents with a fresh div for YT to hijack.
      const mount = document.createElement("div");
      containerRef.current.innerHTML = "";
      containerRef.current.appendChild(mount);

      playerRef.current = new (window as any).YT.Player(mount, {
        videoId,
        playerVars: {
          playsinline: 1,
          rel: 0,
          modestbranding: 1,
        },
        events: {
          onReady: () => {
            if (disposed) return;
            onReady?.();
          },
          onStateChange: (e: any) => {
            if (e.data === (window as any).YT.PlayerState.ENDED) onEndedRef.current?.();
          },
        },
      });

      const handle: PlayerHandle = {
        getTime: () => playerRef.current?.getCurrentTime?.() ?? 0,
        getDuration: () => playerRef.current?.getDuration?.() ?? 0,
        seek: (t) => playerRef.current?.seekTo?.(t, true),
        setPlaying: (p) => {
          try {
            if (p) playerRef.current?.playVideo?.();
            else playerRef.current?.pauseVideo?.();
          } catch { /* not ready yet */ }
        },
        supportsFineRate: false,
        setRate: (r) => {
          try {
            // Snap to nearest supported discrete rate.
            const allowed = playerRef.current?.getAvailablePlaybackRates?.() ?? [1];
            const nearest = allowed.reduce((best: number, v: number) =>
              Math.abs(v - r) < Math.abs(best - r) ? v : best, allowed[0]);
            playerRef.current?.setPlaybackRate?.(nearest);
          } catch { /* noop */ }
        },
        isBuffering: () => {
          try {
            const s = playerRef.current?.getPlayerState?.();
            return s === 3 || s === -1; // BUFFERING or UNSTARTED
          } catch {
            return false;
          }
        },
      };
      onHandle?.(handle);
    });

    return () => {
      disposed = true;
      if (playerRef.current) {
        try { playerRef.current.destroy(); } catch { /* noop */ }
        playerRef.current = null;
        onHandle?.(null);
      }
    };
    // Recreate when the video changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [videoId]);

  return (
    <div
      ref={containerRef}
      style={
        hidden
          ? { position: "fixed", width: 1, height: 1, opacity: 0, pointerEvents: "none", left: -10, bottom: -10 }
          : { width: "100%", height: "100%" }
      }
    />
  );
}
