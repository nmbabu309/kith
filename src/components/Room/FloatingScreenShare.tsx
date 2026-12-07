import { useState, useEffect, useRef } from "react";
import { Rnd } from "react-rnd";
import { Maximize2, Minimize2, Volume2, VolumeX } from "lucide-react";

export interface ScreenShareStream {
  id: string;
  name: string;
  stream: MediaStream;
}

interface FloatingScreenShareProps {
  shares: ScreenShareStream[];
}

export default function FloatingScreenShare({ shares }: FloatingScreenShareProps) {
  const [isMinimized, setIsMinimized] = useState(true);
  const [pinnedId, setPinnedId] = useState<string | null>(null);
  const [isAudioMuted, setIsAudioMuted] = useState(false);
  const [streamStats, setStreamStats] = useState<string>("");
  const [size, setSize] = useState({ width: 360, height: 260 });
  const [position, setPosition] = useState({ x: 20, y: 20 });
  const initialized = useRef(false);

  // Auto-pin the first share if none is pinned or the pinned one is gone
  useEffect(() => {
    if (shares.length > 0) {
      if (!pinnedId || !shares.find((s) => s.id === pinnedId)) {
        setPinnedId(shares[0].id);
      }
    } else {
      setPinnedId(null);
    }
  }, [shares, pinnedId]);

  // Position it at the top right by default when first mounted
  useEffect(() => {
    if (!initialized.current && typeof window !== "undefined") {
      setPosition({
        x: Math.max(20, window.innerWidth - 400),
        y: 80,
      });
      initialized.current = true;
    }
  }, []);

  const pinnedShare = shares.find((s) => s.id === pinnedId) || shares[0];
  const hasAudio = (pinnedShare?.stream.getAudioTracks().length ?? 0) > 0;

  if (shares.length === 0 || !pinnedShare) return null;

  const toggleMaximize = () => {
    if (isMinimized) {
      setSize({ width: 880, height: 560 });
      setPosition({
        x: Math.max(0, (window.innerWidth - 880) / 2),
        y: Math.max(0, (window.innerHeight - 560) / 2),
      });
      setIsMinimized(false);
    } else {
      setSize({ width: 360, height: 260 });
      setIsMinimized(true);
    }
  };

  return (
    <Rnd
      size={{ width: size.width, height: size.height }}
      position={{ x: position.x, y: position.y }}
      onDragStop={(_e, d) => setPosition({ x: d.x, y: d.y })}
      onResizeStop={(_e, _direction, ref, _delta, pos) => {
        const w = parseInt(ref.style.width, 10);
        const h = parseInt(ref.style.height, 10);
        setSize({ width: w, height: h });
        setPosition(pos);
        setIsMinimized(w <= 420);
      }}
      minWidth={240}
      minHeight={170}
      bounds=".room"
      className="floating-screen-share"
      dragHandleClassName="floating-header"
      style={{
        zIndex: 1000,
        backgroundColor: "var(--bg-secondary)",
        borderRadius: "8px",
        overflow: "hidden",
        border: "1px solid var(--border)",
        boxShadow: "0 10px 30px rgba(0,0,0,0.5)",
        display: "flex",
        flexDirection: "column",
      }}
    >
      <div
        className="floating-header"
        style={{
          padding: "8px 12px",
          backgroundColor: "var(--bg-tertiary)",
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          gap: "8px",
          cursor: "grab",
          userSelect: "none",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: "8px", minWidth: 0 }}>
          <span
            style={{
              fontSize: "13px",
              fontWeight: 600,
              color: "var(--text-primary)",
              whiteSpace: "nowrap",
              overflow: "hidden",
              textOverflow: "ellipsis",
            }}
          >
            {pinnedShare.name}&apos;s Screen
          </span>
          {streamStats && (
            <span className="screen-stats-pill">{streamStats}</span>
          )}
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: "4px" }}>
          {hasAudio && (
            <button
              onClick={() => setIsAudioMuted((m) => !m)}
              title={isAudioMuted ? "Unmute stream audio" : "Mute stream audio"}
              style={{
                background: "none",
                border: "none",
                color: isAudioMuted ? "var(--danger)" : "var(--text-secondary)",
                cursor: "pointer",
                display: "flex",
              }}
            >
              {isAudioMuted ? <VolumeX size={14} /> : <Volume2 size={14} />}
            </button>
          )}
          <button
            onClick={toggleMaximize}
            title={isMinimized ? "Expand" : "Minimize"}
            style={{
              background: "none",
              border: "none",
              color: "var(--text-secondary)",
              cursor: "pointer",
              display: "flex",
            }}
          >
            {isMinimized ? <Maximize2 size={14} /> : <Minimize2 size={14} />}
          </button>
        </div>
      </div>

      <div
        className="floating-content"
        style={{ display: "flex", flexDirection: "column", flex: 1, overflow: "hidden" }}
      >
        <div
          className="floating-main-video"
          style={{ flex: 1, backgroundColor: "#000", position: "relative" }}
        >
          <VideoPlayer
            stream={pinnedShare.stream}
            muted={!hasAudio || isAudioMuted}
            onStatsChange={setStreamStats}
            onAutoplayMuted={() => setIsAudioMuted(true)}
          />
        </div>

        {shares.length > 1 && (
          <div
            className="floating-thumbnails"
            style={{
              display: "flex",
              gap: "8px",
              padding: "8px",
              backgroundColor: "var(--bg-tertiary)",
              overflowX: "auto",
              minHeight: "80px",
            }}
          >
            {shares.map((share) => (
              <div
                key={share.id}
                className={`thumbnail ${pinnedId === share.id ? "active" : ""}`}
                style={{
                  width: "80px",
                  height: "60px",
                  cursor: "pointer",
                  border:
                    pinnedId === share.id
                      ? "2px solid var(--accent)"
                      : "2px solid transparent",
                  borderRadius: "4px",
                  flexShrink: 0,
                  position: "relative",
                  overflow: "hidden",
                  backgroundColor: "#000",
                }}
                onClick={() => setPinnedId(share.id)}
              >
                <VideoPlayer stream={share.stream} muted />
                <div
                  style={{
                    position: "absolute",
                    bottom: 0,
                    left: 0,
                    right: 0,
                    fontSize: "10px",
                    background: "rgba(0,0,0,0.6)",
                    padding: "2px 4px",
                    color: "#fff",
                    whiteSpace: "nowrap",
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    textAlign: "center",
                  }}
                >
                  {share.name}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </Rnd>
  );
}

function VideoPlayer({
  stream,
  muted = true,
  onStatsChange,
  onAutoplayMuted,
}: {
  stream: MediaStream;
  muted?: boolean;
  onStatsChange?: (label: string) => void;
  onAutoplayMuted?: () => void;
}) {
  const videoRef = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    const video = videoRef.current;
    if (!video || !stream) return;
    video.srcObject = stream;
    video.muted = muted;

    video.play().catch(() => {
      // If unmuted autoplay is blocked, start muted and let user unmute.
      if (!muted) {
        video.muted = true;
        onAutoplayMuted?.();
        video.play().catch(() => {});
      }
    });
  }, [stream, muted]);

  useEffect(() => {
    if (!onStatsChange) return;
    const video = videoRef.current;
    if (!video) return;

    const updateStats = () => {
      const w = video.videoWidth;
      const h = video.videoHeight;
      if (!w || !h) return;
      const track = stream.getVideoTracks()[0];
      const fps = Math.round(track?.getSettings?.().frameRate || 0);
      onStatsChange(fps > 0 ? `${w}×${h} • ${fps}fps` : `${w}×${h}`);
    };

    video.addEventListener("loadedmetadata", updateStats);
    video.addEventListener("resize", updateStats);
    updateStats();
    return () => {
      video.removeEventListener("loadedmetadata", updateStats);
      video.removeEventListener("resize", updateStats);
    };
  }, [stream, onStatsChange]);

  return (
    <video
      ref={videoRef}
      autoPlay
      playsInline
      muted={muted}
      style={{ width: "100%", height: "100%", objectFit: "contain" }}
    />
  );
}
