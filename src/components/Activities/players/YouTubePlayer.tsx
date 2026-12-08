import { useEffect, useRef } from "react";
import type { PlayerHandle } from "@/services/watch/syncEngine";

/**
 * Thin wrapper around YouTube's official IFrame Player API.
 * Attaches the PlayerHandle only once YT's `onReady` fires so play/seek
 * commands never fire into an uninitialized iframe, and surfaces embed errors cleanly.
 */

let ytApiPromise: Promise<void> | null = null;

function loadYouTubeApi(): Promise<void> {
  if (ytApiPromise) return ytApiPromise;
  ytApiPromise = new Promise<void>((resolve, reject) => {
    const win = window as any;
    const done = () => {
      if (win.YT?.ready) {
        win.YT.ready(() => resolve());
      } else if (win.YT?.Player) {
        resolve();
      }
    };

    if (win.YT?.Player) {
      done();
      return;
    }

    const prev = win.onYouTubeIframeAPIReady;
    win.onYouTubeIframeAPIReady = () => {
      prev?.();
      done();
    };

    const existing = document.querySelector('script[src*="youtube.com/iframe_api"]');
    if (!existing) {
      const tag = document.createElement("script");
      tag.src = "https://www.youtube.com/iframe_api";
      tag.onerror = () => {
        ytApiPromise = null;
        reject(new Error("Could not load YouTube Player API. Check network/ad-blocker."));
      };
      document.head.appendChild(tag);
    }
  });
  return ytApiPromise;
}

export function getYouTubeId(url: string): string | null {
  const m = url.match(
    /(?:(?:www\.|m\.|music\.)?youtube\.com\/(?:watch\?(?:.*&)?v=|embed\/|shorts\/|live\/)|youtu\.be\/)([a-zA-Z0-9_-]{11})/
  );
  return m ? m[1] : null;
}

function describeYtError(code: number): string {
  switch (code) {
    case 2:
      return "Invalid YouTube video ID.";
    case 5:
      return "YouTube HTML5 player error — try reloading the video.";
    case 100:
      return "This YouTube video was removed or marked private.";
    case 101:
    case 150:
    case 153:
      return "This YouTube video has embedding disabled by its uploader.";
    default:
      return `YouTube playback error (code ${code}).`;
  }
}

interface YouTubePlayerProps {
  url: string;
  /** Render off-screen at 1x1 (used by the music player for audio-only). */
  hidden?: boolean;
  /** Fired once the underlying player can accept commands. */
  onHandle?: (h: PlayerHandle | null) => void;
  onReady?: () => void;
  onEnded?: () => void;
  onError?: (message: string) => void;
}

export default function YouTubePlayer({
  url,
  hidden,
  onHandle,
  onReady,
  onEnded,
  onError,
}: YouTubePlayerProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const playerRef = useRef<any>(null);
  const onEndedRef = useRef(onEnded);
  const onReadyRef = useRef(onReady);
  const onErrorRef = useRef(onError);
  const onHandleRef = useRef(onHandle);
  onEndedRef.current = onEnded;
  onReadyRef.current = onReady;
  onErrorRef.current = onError;
  onHandleRef.current = onHandle;

  const videoId = getYouTubeId(url);

  useEffect(() => {
    let disposed = false;
    const el = containerRef.current;
    if (!videoId || !el) {
      if (playerRef.current) {
        try { playerRef.current.destroy(); } catch { /* noop */ }
        playerRef.current = null;
      }
      onHandleRef.current?.(null);
      return;
    }

    onHandleRef.current?.(null);

    loadYouTubeApi()
      .then(() => {
        if (disposed || !containerRef.current) return;
        const mount = document.createElement("div");
        mount.style.width = "100%";
        mount.style.height = "100%";
        containerRef.current.innerHTML = "";
        containerRef.current.appendChild(mount);

        const origin =
          typeof window !== "undefined" &&
          (window.location.protocol === "http:" || window.location.protocol === "https:")
            ? window.location.origin
            : undefined;

        playerRef.current = new (window as any).YT.Player(mount, {
          width: "100%",
          height: "100%",
          videoId,
          playerVars: {
            playsinline: 1,
            rel: 0,
            modestbranding: 1,
            enablejsapi: 1,
            ...(origin ? { origin } : {}),
          },
          events: {
            onReady: () => {
              if (disposed) return;
              const handle: PlayerHandle = {
                getTime: () => playerRef.current?.getCurrentTime?.() ?? 0,
                getDuration: () => playerRef.current?.getDuration?.() ?? 0,
                seek: (t) => playerRef.current?.seekTo?.(t, true),
                setPlaying: (p) => {
                  try {
                    if (p) playerRef.current?.playVideo?.();
                    else playerRef.current?.pauseVideo?.();
                  } catch { /* ignore transient iframe state */ }
                },
                setVolume: (v) => {
                  try {
                    playerRef.current?.setVolume?.(Math.max(0, Math.min(100, v)));
                  } catch { /* noop */ }
                },
                setMuted: (m) => {
                  try {
                    if (m) playerRef.current?.mute?.();
                    else playerRef.current?.unMute?.();
                  } catch { /* noop */ }
                },
                supportsFineRate: false,
                setRate: (r) => {
                  try {
                    const allowed = playerRef.current?.getAvailablePlaybackRates?.() ?? [1];
                    const nearest = allowed.reduce(
                      (best: number, v: number) =>
                        Math.abs(v - r) < Math.abs(best - r) ? v : best,
                      allowed[0]
                    );
                    playerRef.current?.setPlaybackRate?.(nearest);
                  } catch { /* noop */ }
                },
                isBuffering: () => {
                  try {
                    const s = playerRef.current?.getPlayerState?.();
                    return s === 3 || s === -1;
                  } catch {
                    return false;
                  }
                },
              };
              onHandleRef.current?.(handle);
              onReadyRef.current?.();
            },
            onStateChange: (e: any) => {
              if (e.data === (window as any).YT?.PlayerState?.ENDED) {
                onEndedRef.current?.();
              }
            },
            onError: (e: any) => {
              if (!disposed) {
                onErrorRef.current?.(describeYtError(Number(e?.data ?? 0)));
              }
            },
          },
        });
      })
      .catch((err: unknown) => {
        if (!disposed) {
          onErrorRef.current?.(
            err instanceof Error ? err.message : "Failed to initialize YouTube player"
          );
        }
      });

    return () => {
      disposed = true;
      onHandleRef.current?.(null);
      if (playerRef.current) {
        try { playerRef.current.destroy(); } catch { /* noop */ }
        playerRef.current = null;
      }
    };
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
