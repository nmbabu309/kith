import { useEffect, useRef } from "react";
import type { PlayerHandle } from "@/services/watch/syncEngine";

/**
 * Native <video> wrapper implementing PlayerHandle.
 * Supports fine playbackRate nudging (0.95–1.05), volume/mute control,
 * and surfaces load/decode/network errors immediately so the UI never hangs.
 */

interface FilePlayerProps {
  url: string;
  onHandle?: (h: PlayerHandle | null) => void;
  onReady?: () => void;
  onEnded?: () => void;
  onError?: (message: string) => void;
}

export default function FilePlayer({
  url,
  onHandle,
  onReady,
  onEnded,
  onError,
}: FilePlayerProps) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const endedRef = useRef(onEnded);
  const readyRef = useRef(onReady);
  const errorRef = useRef(onError);
  const handleRef = useRef(onHandle);
  endedRef.current = onEnded;
  readyRef.current = onReady;
  errorRef.current = onError;
  handleRef.current = onHandle;

  useEffect(() => {
    const el = videoRef.current;
    if (!el || !url) {
      handleRef.current?.(null);
      return;
    }

    el.src = url;
    el.load();

    let ready = false;
    const markReady = () => {
      if (!ready) {
        ready = true;
        readyRef.current?.();
      }
    };

    const handleError = () => {
      const code = el.error?.code;
      const msg =
        code === 4
          ? "Video format or URL cannot be played (blocked by CORS/hotlink or unsupported codec)."
          : code === 2
            ? "Network error while loading video stream."
            : "Failed to load this video URL. Check link permissions or try another source.";
      errorRef.current?.(msg);
    };

    el.addEventListener("canplay", markReady, { once: true });
    el.addEventListener("error", handleError);

    const handle: PlayerHandle = {
      getTime: () => el.currentTime,
      getDuration: () => (isFinite(el.duration) ? el.duration : 0),
      seek: (t) => {
        el.currentTime = Math.max(0, t);
      },
      setPlaying: (p) => {
        if (p) el.play().catch(() => { /* autoplay gate handled cleanly */ });
        else el.pause();
      },
      setVolume: (v) => {
        el.volume = Math.max(0, Math.min(1, v / 100));
      },
      setMuted: (m) => {
        el.muted = m;
      },
      supportsFineRate: true,
      setRate: (r) => {
        try {
          el.playbackRate = r;
        } catch { /* noop */ }
      },
      isBuffering: () => el.readyState < 3 && !el.paused,
    };

    handleRef.current?.(handle);

    return () => {
      el.removeEventListener("canplay", markReady);
      el.removeEventListener("error", handleError);
      el.pause();
      el.removeAttribute("src");
      el.load();
      handleRef.current?.(null);
    };
  }, [url]);

  return (
    <video
      ref={videoRef}
      autoPlay={false}
      playsInline
      preload="auto"
      style={{ width: "100%", height: "100%", backgroundColor: "#000", objectFit: "contain" }}
      onEnded={() => endedRef.current?.()}
    />
  );
}
