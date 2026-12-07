import { useState, useRef, useEffect } from "react";
import { MonitorUp, MonitorOff, ChevronUp } from "lucide-react";
import type {
  ScreenShareOptions,
  ScreenShareQuality,
  ScreenShareFps,
  ScreenShareContentMode,
} from "@/types";
import { SCREEN_QUALITY_PRESETS } from "@/services/webrtc/screenShareConfig";

interface ScreenShareControlsProps {
  isScreenSharing: boolean;
  options: ScreenShareOptions;
  onOptionsChange: (next: ScreenShareOptions) => void;
  onToggleShare: () => void;
}

const QUALITIES: ScreenShareQuality[] = ["720p", "1080p", "original"];
const FPS_OPTIONS: ScreenShareFps[] = [30, 60];
const CONTENT_MODES: { value: ScreenShareContentMode; label: string }[] = [
  { value: "detail", label: "Sharp Text" },
  { value: "motion", label: "Smooth Video" },
];

export default function ScreenShareControls({
  isScreenSharing,
  options,
  onOptionsChange,
  onToggleShare,
}: ScreenShareControlsProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const wrapperRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onOutsideClick = (e: MouseEvent) => {
      if (wrapperRef.current && !wrapperRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", onOutsideClick);
    return () => document.removeEventListener("mousedown", onOutsideClick);
  }, []);

  const badgeText = `${SCREEN_QUALITY_PRESETS[options.quality].shortLabel} ${options.fps}`;

  return (
    <div className="screen-share-control-group" ref={wrapperRef}>
      {menuOpen && (
        <div className="screen-quality-popover">
          <div className="screen-quality-header">
            <span>Screen Share Quality</span>
            <span className="screen-quality-badge">{badgeText}</span>
          </div>

          <div className="screen-quality-section">
            <label className="screen-quality-label">Resolution</label>
            <div className="screen-quality-pills">
              {QUALITIES.map((q) => (
                <button
                  key={q}
                  type="button"
                  className={`sq-pill ${options.quality === q ? "active" : ""}`}
                  onClick={() => onOptionsChange({ ...options, quality: q })}
                >
                  {q === "original" ? "Original" : q}
                </button>
              ))}
            </div>
          </div>

          <div className="screen-quality-section">
            <label className="screen-quality-label">Frame Rate</label>
            <div className="screen-quality-pills">
              {FPS_OPTIONS.map((fps) => (
                <button
                  key={fps}
                  type="button"
                  className={`sq-pill ${options.fps === fps ? "active" : ""}`}
                  onClick={() => onOptionsChange({ ...options, fps })}
                >
                  {fps} FPS
                </button>
              ))}
            </div>
          </div>

          <div className="screen-quality-section">
            <label className="screen-quality-label">Optimize For</label>
            <div className="screen-quality-pills">
              {CONTENT_MODES.map((m) => (
                <button
                  key={m.value}
                  type="button"
                  className={`sq-pill ${options.contentMode === m.value ? "active" : ""}`}
                  onClick={() => onOptionsChange({ ...options, contentMode: m.value })}
                >
                  {m.label}
                </button>
              ))}
            </div>
          </div>

          <label className="screen-quality-toggle">
            <span>Share System / Tab Audio</span>
            <input
              type="checkbox"
              checked={options.audio}
              disabled={isScreenSharing}
              onChange={(e) => onOptionsChange({ ...options, audio: e.target.checked })}
            />
          </label>
          {isScreenSharing && (
            <p className="screen-quality-hint">
              Quality & FPS update live. Stop and re-share to change audio.
            </p>
          )}
        </div>
      )}

      <div className="screen-share-split">
        <button
          type="button"
          className={`control-btn screen-share-main-btn ${isScreenSharing ? "active" : ""}`}
          onClick={onToggleShare}
        >
          {isScreenSharing ? <MonitorOff size={20} /> : <MonitorUp size={20} />}
          <span>{isScreenSharing ? "Stop Share" : "Share Screen"}</span>
        </button>
        <button
          type="button"
          className={`control-btn screen-share-caret-btn ${menuOpen ? "open" : ""}`}
          onClick={() => setMenuOpen((prev) => !prev)}
          title={`Screen quality: ${badgeText}`}
        >
          <ChevronUp size={14} />
          <span className="screen-share-caret-badge">{badgeText}</span>
        </button>
      </div>
    </div>
  );
}
