import { useState, useEffect, useRef, useCallback } from "react";
import { Rnd } from "react-rnd";
import {
  Maximize2,
  Minimize2,
  Volume2,
  VolumeX,
  PictureInPicture2,
  Eye,
  EyeOff,
  Square,
  Monitor,
  Shrink,
} from "lucide-react";

export interface ScreenShareStream {
  id: string;
  name: string;
  stream: MediaStream;
  isLocal?: boolean;
}

interface FloatingScreenShareProps {
  shares: ScreenShareStream[];
  dockedAllowed?: boolean;
  onStopLocalShare?: () => void;
}

export default function FloatingScreenShare({
  shares,
  dockedAllowed = true,
  onStopLocalShare,
}: FloatingScreenShareProps) {
  const [preferredMode, setPreferredMode] = useState<"docked" | "floating">("docked");
  const [pinnedId, setPinnedId] = useState<string | null>(null);
  const [isAudioMuted, setIsAudioMuted] = useState(false);
  const [volume, setVolume] = useState(1);
  const [hideLocalPreview, setHideLocalPreview] = useState(false);
  const [streamStats, setStreamStats] = useState<string>("");
  const [size, setSize] = useState({ width: 440, height: 290 });
  const [position, setPosition] = useState({ x: 24, y: 24 });
  const initialized = useRef(false);
  const stageContainerRef = useRef<HTMLDivElement>(null);
  const activeVideoRef = useRef<HTMLVideoElement | null>(null);

  useEffect(() => {
    if (shares.length > 0) {
      if (!pinnedId || !shares.find((s) => s.id === pinnedId)) {
        // Prefer remote share first if both local & remote exist
        const remoteFirst = shares.find((s) => !s.isLocal) || shares[0];
        setPinnedId(remoteFirst.id);
      }
    } else {
      setPinnedId(null);
      setHideLocalPreview(false);
    }
  }, [shares, pinnedId]);

  useEffect(() => {
    if (!initialized.current && typeof window !== "undefined") {
      setPosition({
        x: Math.max(20, window.innerWidth - 470),
        y: 76,
      });
      initialized.current = true;
    }
  }, []);

  const handleNativePopOut = useCallback(async () => {
    const video = activeVideoRef.current;
    if (!video) return;
    try {
      if (document.pictureInPictureElement === video) {
        await document.exitPictureInPicture();
      } else if (document.pictureInPictureEnabled && typeof video.requestPictureInPicture === "function") {
        await video.requestPictureInPicture();
      }
    } catch (err) {
      console.warn("[ScreenShare] Picture-in-Picture unavailable:", err);
    }
  }, []);

  const handleFullscreen = useCallback(async () => {
    const el = stageContainerRef.current;
    if (!el) return;
    try {
      if (document.fullscreenElement === el) {
        await document.exitFullscreen();
      } else {
        await el.requestFullscreen();
      }
    } catch {
      /* ignore fullscreen errors */
    }
  }, []);

  const pinnedShare = shares.find((s) => s.id === pinnedId) || shares[0];
  if (shares.length === 0 || !pinnedShare) return null;

  const isLocal = Boolean(pinnedShare.isLocal);
  const hasAudio = !isLocal && (pinnedShare.stream.getAudioTracks().length ?? 0) > 0;
  const effectiveMode = dockedAllowed ? preferredMode : "floating";

  const headerControls = (
    <div className="discord-stream-actions">
      {isLocal && (
        <button
          type="button"
          className="stream-action-btn"
          onClick={() => setHideLocalPreview((h) => !h)}
          title={hideLocalPreview ? "Show local preview" : "Hide preview (avoid screen mirror)"}
        >
          {hideLocalPreview ? <Eye size={14} /> : <EyeOff size={14} />}
          <span>{hideLocalPreview ? "Show Preview" : "Hide Preview"}</span>
        </button>
      )}

      {hasAudio && (
        <div className="stream-volume-group">
          <button
            type="button"
            className="stream-action-btn icon-only"
            onClick={() => setIsAudioMuted((m) => !m)}
            title={isAudioMuted ? "Unmute stream audio" : "Mute stream audio"}
          >
            {isAudioMuted || volume === 0 ? <VolumeX size={14} /> : <Volume2 size={14} />}
          </button>
          <input
            type="range"
            min={0}
            max={1}
            step={0.05}
            value={isAudioMuted ? 0 : volume}
            onChange={(e) => {
              const next = parseFloat(e.target.value);
              setVolume(next);
              setIsAudioMuted(next === 0);
            }}
            className="stream-volume-slider"
            title={`Stream volume: ${Math.round((isAudioMuted ? 0 : volume) * 100)}%`}
          />
        </div>
      )}

      <button
        type="button"
        className="stream-action-btn icon-only"
        onClick={handleNativePopOut}
        title="Pop Out Separate OS Window (Picture-in-Picture)"
      >
        <PictureInPicture2 size={14} />
      </button>

      {dockedAllowed && (
        <button
          type="button"
          className="stream-action-btn icon-only"
          onClick={() =>
            setPreferredMode((m) => (m === "docked" ? "floating" : "docked"))
          }
          title={
            effectiveMode === "docked"
              ? "Detach to floating mini-window"
              : "Dock back to Stage"
          }
        >
          {effectiveMode === "docked" ? <Shrink size={14} /> : <Monitor size={14} />}
        </button>
      )}

      <button
        type="button"
        className="stream-action-btn icon-only"
        onClick={handleFullscreen}
        title="Fullscreen stream"
      >
        {effectiveMode === "docked" ? <Maximize2 size={14} /> : <Minimize2 size={14} />}
      </button>

      {isLocal && onStopLocalShare && (
        <button
          type="button"
          className="stream-action-btn stop-stream-btn"
          onClick={onStopLocalShare}
          title="Stop Sharing Screen"
        >
          <Square size={12} fill="currentColor" />
          <span>Stop</span>
        </button>
      )}
    </div>
  );

  const switcherBar = shares.length > 1 && (
    <div className="discord-stream-switcher">
      {shares.map((share) => (
        <button
          key={share.id}
          type="button"
          className={`stream-thumb-btn ${pinnedShare.id === share.id ? "active" : ""}`}
          onClick={() => setPinnedId(share.id)}
        >
          <span className="live-dot-tiny" />
          <span>{share.isLocal ? "Your Screen" : share.name}</span>
        </button>
      ))}
    </div>
  );

  const stageVideoBody = (
    <div className="discord-stream-viewport">
      {isLocal && hideLocalPreview ? (
        <div className="stream-hidden-preview">
          <Monitor size={32} />
          <strong>You are streaming your screen live</strong>
          <span>Preview paused to prevent mirror feedback</span>
          <button
            type="button"
            className="stream-action-btn"
            onClick={() => setHideLocalPreview(false)}
          >
            <Eye size={14} />
            <span>Show Preview</span>
          </button>
        </div>
      ) : (
        <VideoPlayer
          stream={pinnedShare.stream}
          muted={isLocal || !hasAudio || isAudioMuted}
          volume={volume}
          videoRefOut={activeVideoRef}
          onStatsChange={setStreamStats}
          onAutoplayMuted={() => setIsAudioMuted(true)}
        />
      )}
    </div>
  );

  if (effectiveMode === "docked") {
    return (
      <section
        ref={stageContainerRef}
        className="discord-stream-stage"
        aria-label="Active screen share"
      >
        <div className="discord-stream-header">
          <div className="discord-stream-title">
            <span className="live-pill">LIVE</span>
            <strong>
              {isLocal ? "You are streaming" : `${pinnedShare.name}'s Screen`}
            </strong>
            {streamStats && <span className="screen-stats-pill">{streamStats}</span>}
          </div>
          {headerControls}
        </div>
        {stageVideoBody}
        {switcherBar}
      </section>
    );
  }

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
      }}
      minWidth={280}
      minHeight={190}
      bounds=".room"
      className="floating-screen-share"
      dragHandleClassName="floating-header"
      style={{
        zIndex: 1000,
        backgroundColor: "var(--bg-secondary)",
        borderRadius: "10px",
        overflow: "hidden",
        border: "1px solid var(--border-strong)",
        boxShadow: "0 16px 40px rgba(0,0,0,0.65)",
        display: "flex",
        flexDirection: "column",
      }}
    >
      <div className="floating-header discord-stream-header floating">
        <div className="discord-stream-title">
          <span className="live-pill">LIVE</span>
          <strong>
            {isLocal ? "Your Stream" : `${pinnedShare.name}'s Screen`}
          </strong>
          {streamStats && <span className="screen-stats-pill">{streamStats}</span>}
        </div>
        {headerControls}
      </div>

      <div
        ref={stageContainerRef}
        className="floating-content"
        style={{ display: "flex", flexDirection: "column", flex: 1, minHeight: 0, overflow: "hidden" }}
      >
        {stageVideoBody}
        {switcherBar}
      </div>
    </Rnd>
  );
}

function VideoPlayer({
  stream,
  muted = true,
  volume = 1,
  videoRefOut,
  onStatsChange,
  onAutoplayMuted,
}: {
  stream: MediaStream;
  muted?: boolean;
  volume?: number;
  videoRefOut?: React.MutableRefObject<HTMLVideoElement | null>;
  onStatsChange?: (label: string) => void;
  onAutoplayMuted?: () => void;
}) {
  const videoRef = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    const video = videoRef.current;
    if (videoRefOut) videoRefOut.current = video;
    if (!video || !stream) return;
    video.srcObject = stream;
    video.muted = muted;
    video.volume = volume;

    video.play().catch(() => {
      if (!muted) {
        video.muted = true;
        onAutoplayMuted?.();
        video.play().catch(() => {});
      }
    });
  }, [stream, muted, volume, videoRefOut, onAutoplayMuted]);

  useEffect(() => {
    const video = videoRef.current;
    if (video) {
      video.volume = volume;
      video.muted = muted;
    }
  }, [volume, muted]);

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
      style={{ width: "100%", height: "100%", objectFit: "contain", display: "block" }}
    />
  );
}
