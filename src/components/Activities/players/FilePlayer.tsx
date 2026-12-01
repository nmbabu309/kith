import { useEffect, useRef } from "react";
import type { PlayerHandle } from "@/services/watch/syncEngine";

/**
 * Native <video> wrapper implementing PlayerHandle.
 * Native elements support fine playbackRate nudging (0.95–1.05),
 * which the sync engine uses for imperceptible drift correction.
 */

interface FilePlayerProps {
  url: string;
  onHandle?: (h: PlayerHandle | null) => void;
  onReady?: () => void;
  onEnded?: () => void;
}

export default function FilePlayer({ url, onHandle, onReady, onEnded }: FilePlayerProps) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const endedRef = useRef(onEnded);
  endedRef.current = onEnded;

  useEffect(() => {
    const el = videoRef.current;
    if (!el || !url) {
      onHandle?.(null);
      return;
    }

    el.src = url;
    el.load();

    let ready = false;
    const markReady = () => {
      if (!ready) {
        ready = true;
        onReady?.();
      }
    };
    el.addEventListener("canplay", markReady, { once: true });

    const handle: PlayerHandle = {
      getTime: () => el.currentTime,
      getDuration: () => (isFinite(el.duration) ? el.duration : 0),
      seek: (t) => {
        el.currentTime = Math.max(0, t);
      },
      setPlaying: (p) => {
        if (p) el.play().catch(() => { /* autoplay gate — overlay handles */ });
        else el.pause();
      },
      supportsFineRate: true,
      setRate: (r) => {
        try {
          el.playbackRate = r;
        } catch { /* noop */ }
      },
      isBuffering: () => el.readyState < 3 && !el.paused,
    };

    // Fire immediately — the element exists; ready fires via canplay above.
    onHandle?.(handle);

    return () => {
      el.removeEventListener("canplay", markReady);
      el.removeAttribute("src");
      el.load();
      onHandle?.(null);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url]);

  return (
    <video
      ref={videoRef}
      autoPlay={false}
      playsInline
      style={{ width: "100%", height: "100%", backgroundColor: "#000" }}
      onEnded={() => endedRef.current?.()}
    />
  );
}
