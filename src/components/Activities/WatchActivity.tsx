import { useState, useRef, useEffect, useCallback } from "react";
import { Play, Pause, SkipBack, SkipForward, Link, X } from "lucide-react";
import { useRoomStore } from "@/stores/roomStore";
import {
  WatchSyncEngine,
  type EngineUIState,
  type PlayerHandle,
} from "@/services/watch/syncEngine";
import YouTubePlayer, { getYouTubeId } from "./players/YouTubePlayer";
import FilePlayer from "./players/FilePlayer";

interface WatchActivityProps {
  activitySync: import("@/services/activities/ActivitySyncService").ActivitySyncService | null;
}

const INITIAL_UI: EngineUIState = {
  url: "",
  pos: 0,
  anchorAt: Date.now(),
  playing: false,
  epoch: 0,
  djId: null,
  controlMode: "dj",
  isDj: false,
  waitingReady: false,
  readyCount: 0,
  peerCount: 1,
  lastDrift: 0,
};

export default function WatchActivity({ activitySync }: WatchActivityProps) {
  const { room, participant } = useRoomStore();
  const myId = participant?.id ?? "";

  const [ui, setUi] = useState<EngineUIState>(INITIAL_UI);
  const [inputUrl, setInputUrl] = useState("");
  const [, forceTick] = useState(0);
  const engineRef = useRef<WatchSyncEngine | null>(null);
  const playerHandleRef = useRef<PlayerHandle | null>(null);

  // ---- Create / destroy engine with the session ----
  useEffect(() => {
    if (!activitySync || !myId) return;

    const engine = new WatchSyncEngine({
      myId,
      ownerId: room?.ownerId ?? null,
      getParticipants: () =>
        useRoomStore.getState().room?.participants.map((p) => p.id) ?? [],
    });
    engineRef.current = engine;
    const unsub = engine.subscribe(setUi);
    engine.start(activitySync);

    return () => {
      unsub();
      engine.destroy();
      engineRef.current = null;
    };
    // Room identity changes should rebuild the session.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activitySync, myId]);

  // ---- Re-resolve DJ when participants join/leave ----
  const participantKey = room?.participants.map((p) => p.id).join(",");
  useEffect(() => {
    engineRef.current?.refresh();
  }, [participantKey]);

  // ---- Progress ticker for the seek bar ----
  useEffect(() => {
    if (!ui.url) return;
    const t = setInterval(() => forceTick((n) => n + 1), 500);
    return () => clearInterval(t);
  }, [ui.url]);

  const attachPlayer = useCallback((h: PlayerHandle | null) => {
    playerHandleRef.current = h;
    engineRef.current?.setPlayer(h);
  }, []);

  const isDj = ui.isDj;
  const canControl = ui.controlMode === "shared" || isDj;
  const djName =
    room?.participants.find((p) => p.id === ui.djId)?.displayName ?? "—";

  // ---- Derived playback numbers (live, not React state) ----
  const handle = playerHandleRef.current;
  const liveTime = handle ? handle.getTime() : 0;
  const duration = handle ? handle.getDuration() : 0;
  const shownTime = ui.playing || !handle ? Math.max(liveTime, 0) : liveTime;

  const handleLoadVideo = () => {
    const url = inputUrl.trim();
    if (!url || !engineRef.current?.canControl()) return;
    engineRef.current.commandLoad(url);
    setInputUrl("");
  };

  const handleSeekBarClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!canControl || !duration || !engineRef.current) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const pct = (e.clientX - rect.left) / rect.width;
    engineRef.current.commandSeek(pct * duration);
  };

  const formatTime = (s: number) => {
    if (!s || isNaN(s)) return "0:00";
    const mins = Math.floor(s / 60);
    const secs = Math.floor(s % 60);
    return `${mins}:${secs.toString().padStart(2, "0")}`;
  };

  const otherParticipants =
    room?.participants.filter((p) => p.id !== myId) ?? [];

  return (
    <div className="watch-activity">
      {!ui.url ? (
        <div className="watch-placeholder">
          <div className="watch-icon">🎬</div>
          <h3>Watch Together</h3>
          <p>
            Paste a video URL. Playback starts once everyone has loaded it —
            perfectly synchronized, no counting down.
          </p>
          <div className="watch-url-input">
            <div className="url-input-wrapper">
              <Link size={16} />
              <input
                type="text"
                placeholder="Paste video URL (.mp4, YouTube...)"
                value={inputUrl}
                disabled={!canControl}
                onChange={(e) => setInputUrl(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && handleLoadVideo()}
              />
            </div>
            <button
              className="watch-load-btn"
              onClick={handleLoadVideo}
              disabled={!inputUrl.trim() || !canControl}
            >
              Load Video
            </button>
          </div>
          {!canControl && (
            <p style={{ color: "var(--text-tertiary)", fontSize: 12 }}>
              Only the DJ ({djName}) can load videos right now.
            </p>
          )}
        </div>
      ) : (
        <div className="watch-player">
          <div className="watch-video-container">
            {getYouTubeId(ui.url) ? (
              <YouTubePlayer
                url={ui.url}
                onHandle={attachPlayer}
                onReady={() => engineRef.current?.markLocalReady()}
              />
            ) : (
              <FilePlayer
                url={ui.url}
                onHandle={attachPlayer}
                onReady={() => engineRef.current?.markLocalReady()}
              />
            )}

            {/* Ready-up gate overlay (Teams Live Share wait-point pattern) */}
            {ui.waitingReady && (
              <div
                style={{
                  position: "absolute",
                  inset: 0,
                  display: "flex",
                  flexDirection: "column",
                  alignItems: "center",
                  justifyContent: "center",
                  backgroundColor: "rgba(0,0,0,0.65)",
                  zIndex: 5,
                  gap: 10,
                }}
              >
                <span style={{ color: "#fff", fontWeight: 600 }}>
                  Waiting for everyone to load… ({ui.readyCount}/{ui.peerCount})
                </span>
                <div style={{ display: "flex", gap: 6 }}>
                  {Array.from({ length: Math.max(ui.peerCount, 1) }).map((_, i) => (
                    <span
                      key={i}
                      style={{
                        width: 10,
                        height: 10,
                        borderRadius: "50%",
                        backgroundColor: i < ui.readyCount ? "var(--accent)" : "#444",
                      }}
                    />
                  ))}
                </div>
              </div>
            )}
          </div>

          <div className="watch-controls-bar">
            <div className="watch-progress-bar" onClick={handleSeekBarClick}>
              <div
                className="watch-progress-fill"
                style={{
                  width: `${duration ? Math.min(100, (shownTime / duration) * 100) : 0}%`,
                }}
              />
            </div>

            <div className="watch-controls-row">
              <div className="watch-controls-left">
                <button
                  disabled={!canControl}
                  style={{ opacity: canControl ? 1 : 0.4 }}
                  onClick={() => engineRef.current?.commandSeek(Math.max(0, shownTime - 10))}
                >
                  <SkipBack size={20} fill="currentColor" />
                </button>
                <button
                  className="watch-play-btn"
                  disabled={!canControl}
                  style={{ opacity: canControl ? 1 : 0.4 }}
                  onClick={() =>
                    ui.playing
                      ? engineRef.current?.commandPause()
                      : engineRef.current?.commandPlay()
                  }
                >
                  {ui.playing ? (
                    <Pause size={24} fill="currentColor" />
                  ) : (
                    <Play size={24} fill="currentColor" />
                  )}
                </button>
                <button
                  disabled={!canControl}
                  style={{ opacity: canControl ? 1 : 0.4 }}
                  onClick={() => engineRef.current?.commandSeek(shownTime + 10)}
                >
                  <SkipForward size={20} fill="currentColor" />
                </button>
                <span className="watch-time">
                  {formatTime(shownTime)} / {formatTime(duration)}
                </span>
              </div>

              <div className="watch-controls-right">
                <div className="watch-sync-info">
                  <span className="watch-host-badge">DJ: {isDj ? "You" : djName}</span>

                  {!isDj && ui.lastDrift > 0.35 && (
                    <span className="watch-drift-badge">
                      Drift: {ui.lastDrift.toFixed(1)}s
                    </span>
                  )}

                  {/* DJ-only controls */}
                  {isDj && (
                    <>
                      <label
                        style={{
                          display: "flex", alignItems: "center", gap: 6,
                          fontSize: 12, color: "var(--text-secondary)",
                          cursor: "pointer", userSelect: "none",
                        }}
                        title="Let everyone pause/play and seek"
                      >
                        <input
                          type="checkbox"
                          checked={ui.controlMode === "shared"}
                          onChange={(e) =>
                            engineRef.current?.toggleSharedMode(e.target.checked)
                          }
                        />
                        Everyone controls
                      </label>

                      {otherParticipants.length > 0 && (
                        <select
                          value=""
                          onChange={(e) => {
                            if (e.target.value) engineRef.current?.passDj(e.target.value);
                          }}
                          style={{
                            fontSize: 12, padding: "4px 6px", borderRadius: 6,
                            background: "var(--bg-tertiary)",
                            color: "var(--text-primary)", border: "1px solid var(--border-color)",
                          }}
                        >
                          <option value="">Pass DJ to…</option>
                          {otherParticipants.map((p) => (
                            <option key={p.id} value={p.id}>
                              {p.displayName}
                            </option>
                          ))}
                        </select>
                      )}
                    </>
                  )}

                  {canControl && (
                    <button
                      className="watch-close-btn"
                      onClick={() => engineRef.current?.commandClose()}
                      title="Close video"
                    >
                      <X size={20} />
                    </button>
                  )}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
