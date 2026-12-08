import { useState, useRef, useEffect, useCallback } from "react";
import {
  Play,
  Pause,
  SkipBack,
  SkipForward,
  Link,
  X,
  ListPlus,
  ListVideo,
  Trash2,
  Magnet,
  Volume2,
  VolumeX,
  Maximize2,
  Minimize2,
  AlertCircle,
} from "lucide-react";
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
  isActive?: boolean;
}

interface WatchQueueItem {
  id: string;
  url: string;
  label: string;
  addedBy: string;
}

interface WatchReactionBubble {
  id: string;
  emoji: string;
  sender: string;
  leftPct: number;
}

const WATCH_REACTIONS = ["🔥", "😂", "😮", "👏", "❤️"];

function isMagnetUrl(url: string): boolean {
  return url.trim().toLowerCase().startsWith("magnet:");
}

function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

function formatQueueLabel(url: string): string {
  if (isMagnetUrl(url)) {
    const dn = new URLSearchParams(url.split("?")[1] || "").get("dn");
    return dn ? `🧲 ${dn}` : "🧲 Magnet Video";
  }
  const yt = getYouTubeId(url);
  if (yt) return `YouTube (${yt})`;
  try {
    const u = new URL(url);
    const seg = u.pathname.split("/").filter(Boolean).pop();
    return seg || u.hostname;
  } catch {
    return url.slice(0, 42);
  }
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

export default function WatchActivity({ activitySync, isActive = true }: WatchActivityProps) {
  const { room, participant } = useRoomStore();
  const myId = participant?.id ?? "";

  const [ui, setUi] = useState<EngineUIState>(INITIAL_UI);
  const [inputUrl, setInputUrl] = useState("");
  const [queue, setQueue] = useState<WatchQueueItem[]>([]);
  const [showQueue, setShowQueue] = useState(false);
  const [watchReactions, setWatchReactions] = useState<WatchReactionBubble[]>([]);
  const [playerError, setPlayerError] = useState<string | null>(null);
  const [volume, setVolume] = useState(85);
  const [isMuted, setIsMuted] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const watchPlayerElRef = useRef<HTMLDivElement | null>(null);
  const [magnetState, setMagnetState] = useState<{
    magnet: string | null;
    streamUrl: string | null;
    fileName: string | null;
    torrentId: number | null;
    loading: boolean;
    error: string | null;
  }>({
    magnet: null,
    streamUrl: null,
    fileName: null,
    torrentId: null,
    loading: false,
    error: null,
  });
  const [, forceTick] = useState(0);
  const engineRef = useRef<WatchSyncEngine | null>(null);
  const playerHandleRef = useRef<PlayerHandle | null>(null);
  const activeTorrentIdRef = useRef<number | null>(null);
  const queueRef = useRef<WatchQueueItem[]>([]);
  queueRef.current = queue;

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

  // ---- Subscribe to synced Up Next Queue + Watch Reactions ----
  useEffect(() => {
    if (!activitySync) return;
    const unsubQ = activitySync.on("watch_queue", ({ action, data }) => {
      if (action === "sync" && Array.isArray(data?.queue)) {
        setQueue(data.queue as WatchQueueItem[]);
      }
    });
    const unsubR = activitySync.on("watch_reaction", ({ action, data }) => {
      if (action === "burst" && data?.emoji) {
        const id = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
        setWatchReactions((prev) => [
          ...prev.slice(-12),
          {
            id,
            emoji: String(data.emoji),
            sender: String(data.sender || "Someone"),
            leftPct: 16 + Math.random() * 68,
          },
        ]);
        setTimeout(() => {
          setWatchReactions((prev) => prev.filter((r) => r.id !== id));
        }, 2000);
      }
    });
    return () => {
      unsubQ();
      unsubR();
    };
  }, [activitySync]);

  // ---- Resolve Magnet links natively inside Tauri .exe ----
  useEffect(() => {
    const rawUrl = ui.url?.trim() || "";
    if (!rawUrl || !isMagnetUrl(rawUrl)) {
      if (activeTorrentIdRef.current !== null && isTauriRuntime()) {
        const oldId = activeTorrentIdRef.current;
        activeTorrentIdRef.current = null;
        import("@tauri-apps/api/core").then(({ invoke }) =>
          invoke("stop_magnet_stream", { torrentId: oldId }).catch(() => {})
        );
      }
      setMagnetState({
        magnet: null,
        streamUrl: null,
        fileName: null,
        torrentId: null,
        loading: false,
        error: null,
      });
      return;
    }

    if (!isTauriRuntime()) {
      engineRef.current?.clearWaitingReady();
      setMagnetState({
        magnet: rawUrl,
        streamUrl: null,
        fileName: null,
        torrentId: null,
        loading: false,
        error:
          "Magnet streaming runs natively in Kith Desktop (.exe) & Android builds — browsers block TCP/UDP torrent sockets. Use YouTube, a direct MP4 link, or open Kith Desktop.",
      });
      return;
    }

    let cancelled = false;
    setMagnetState({
      magnet: rawUrl,
      streamUrl: null,
      fileName: null,
      torrentId: null,
      loading: true,
      error: null,
    });

    (async () => {
      try {
        const { invoke } = await import("@tauri-apps/api/core");
        if (activeTorrentIdRef.current !== null) {
          await invoke("stop_magnet_stream", {
            torrentId: activeTorrentIdRef.current,
          }).catch(() => {});
          activeTorrentIdRef.current = null;
        }
        const res = await invoke<{
          streamUrl: string;
          fileName: string;
          torrentId: number;
        }>("start_magnet_stream", { magnet: rawUrl });

        if (cancelled) {
          invoke("stop_magnet_stream", { torrentId: res.torrentId }).catch(() => {});
          return;
        }
        activeTorrentIdRef.current = res.torrentId;
        setMagnetState({
          magnet: rawUrl,
          streamUrl: res.streamUrl,
          fileName: res.fileName,
          torrentId: res.torrentId,
          loading: false,
          error: null,
        });
      } catch (err: unknown) {
        if (cancelled) return;
        const msg = err instanceof Error ? err.message : String(err);
        engineRef.current?.clearWaitingReady();
        setMagnetState({
          magnet: rawUrl,
          streamUrl: null,
          fileName: null,
          torrentId: null,
          loading: false,
          error: msg || "Failed to connect to magnet swarm",
        });
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [ui.url]);

  useEffect(() => {
    return () => {
      if (activeTorrentIdRef.current !== null && isTauriRuntime()) {
        const oldId = activeTorrentIdRef.current;
        activeTorrentIdRef.current = null;
        import("@tauri-apps/api/core").then(({ invoke }) =>
          invoke("stop_magnet_stream", { torrentId: oldId }).catch(() => {})
        );
      }
    };
  }, []);

  // ---- Reset player error when URL changes ----
  useEffect(() => {
    setPlayerError(null);
  }, [ui.url, ui.epoch]);

  // ---- Pause Watch audio when switching away to Whiteboard / Stage / Code ----
  const wasActiveRef = useRef(isActive);
  useEffect(() => {
    const prevActive = wasActiveRef.current;
    wasActiveRef.current = isActive;
    if (prevActive && !isActive && ui.playing) {
      const others = (room?.participants.length ?? 1) > 1;
      if (!others && engineRef.current?.canControl()) {
        engineRef.current.commandPause();
      } else {
        playerHandleRef.current?.setPlaying(false);
      }
    } else if (!prevActive && isActive && ui.playing) {
      playerHandleRef.current?.setPlaying(true);
    }
  }, [isActive, ui.playing, room?.participants.length]);

  // ---- Sync Fullscreen state ----
  useEffect(() => {
    const onFs = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener("fullscreenchange", onFs);
    return () => document.removeEventListener("fullscreenchange", onFs);
  }, []);

  // ---- Progress ticker for the seek bar ----
  useEffect(() => {
    if (!ui.url) return;
    const t = setInterval(() => forceTick((n) => n + 1), 500);
    return () => clearInterval(t);
  }, [ui.url]);

  const attachPlayer = useCallback(
    (h: PlayerHandle | null) => {
      playerHandleRef.current = h;
      engineRef.current?.setPlayer(h);
      if (h) {
        h.setVolume?.(volume);
        h.setMuted?.(isMuted);
      }
    },
    [volume, isMuted]
  );

  const handlePlayerError = useCallback((msg: string) => {
    setPlayerError(msg);
    engineRef.current?.clearWaitingReady();
  }, []);

  const handleVolumeChange = (nextVol: number) => {
    const clamped = Math.max(0, Math.min(100, nextVol));
    setVolume(clamped);
    const shouldMute = clamped === 0;
    setIsMuted(shouldMute);
    playerHandleRef.current?.setVolume?.(clamped);
    playerHandleRef.current?.setMuted?.(shouldMute);
  };

  const handleToggleMute = () => {
    const nextMuted = !isMuted;
    setIsMuted(nextMuted);
    playerHandleRef.current?.setMuted?.(nextMuted);
    if (!nextMuted && volume === 0) {
      setVolume(60);
      playerHandleRef.current?.setVolume?.(60);
    }
  };

  const handleToggleFullscreen = () => {
    const el = watchPlayerElRef.current;
    if (!el) return;
    if (!document.fullscreenElement) {
      void el.requestFullscreen?.().catch(() => {});
    } else {
      void document.exitFullscreen?.().catch(() => {});
    }
  };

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

  const broadcastQueue = (next: WatchQueueItem[]) => {
    setQueue(next);
    activitySync?.broadcast("watch_queue", "sync", { queue: next });
  };

  const handleAddToQueue = (overrideUrl?: string) => {
    const url = (overrideUrl ?? inputUrl).trim();
    if (!url) return;
    const item: WatchQueueItem = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      url,
      label: formatQueueLabel(url),
      addedBy: participant?.displayName || "Someone",
    };
    broadcastQueue([...queueRef.current, item]);
    if (!overrideUrl) setInputUrl("");
    setShowQueue(true);
  };

  const handlePlayQueueItem = (item: WatchQueueItem) => {
    if (!canControl || !engineRef.current) return;
    broadcastQueue(queueRef.current.filter((q) => q.id !== item.id));
    engineRef.current.commandLoad(item.url);
  };

  const handleVideoEnded = useCallback(() => {
    if (!engineRef.current?.canControl()) return;
    const next = queueRef.current[0];
    if (!next) return;
    const rest = queueRef.current.slice(1);
    setQueue(rest);
    activitySync?.broadcast("watch_queue", "sync", { queue: rest });
    engineRef.current.commandLoad(next.url);
  }, [activitySync]);

  const sendWatchReaction = (emoji: string) => {
    const sender = participant?.displayName || "You";
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    setWatchReactions((prev) => [
      ...prev.slice(-12),
      { id, emoji, sender, leftPct: 16 + Math.random() * 68 },
    ]);
    setTimeout(() => {
      setWatchReactions((prev) => prev.filter((r) => r.id !== id));
    }, 2000);
    activitySync?.broadcast("watch_reaction", "burst", { emoji, sender });
  };

  const handleSeekBarClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!canControl || !duration || playerError || !engineRef.current) return;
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
                placeholder="Paste video URL (.mp4, YouTube, or magnet:? in .exe)…"
                value={inputUrl}
                disabled={!canControl && !queue}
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
            <button
              type="button"
              className="watch-queue-add-btn"
              onClick={() => handleAddToQueue()}
              disabled={!inputUrl.trim()}
              title="Add to Up Next queue"
            >
              <ListPlus size={16} />
              <span>Queue</span>
            </button>
          </div>
          <p className="watch-magnet-hint">
            <Magnet size={13} />
            <span>
              {isTauriRuntime()
                ? "Desktop mode active: magnet:? links stream directly via P2P swarm!"
                : "Tip: Direct MP4/YouTube links work in browser; magnet:? links stream natively in Kith Desktop (.exe)."}
            </span>
          </p>
          {queue.length > 0 && (
            <div className="watch-queue-preview">
              <div className="watch-queue-preview-head">Up Next ({queue.length})</div>
              {queue.map((item) => (
                <div key={item.id} className="watch-queue-item">
                  <span className="watch-queue-title">{item.label}</span>
                  <span className="watch-queue-by">by {item.addedBy}</span>
                  {canControl && (
                    <button type="button" onClick={() => handlePlayQueueItem(item)}>
                      Play
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => broadcastQueue(queue.filter((q) => q.id !== item.id))}
                  >
                    <Trash2 size={12} />
                  </button>
                </div>
              ))}
            </div>
          )}
          {!canControl && (
            <p style={{ color: "var(--text-tertiary)", fontSize: 12 }}>
              Only the DJ ({djName}) can load videos right now.
            </p>
          )}
        </div>
      ) : (
        <div className="watch-player" ref={watchPlayerElRef}>
          <div className="watch-video-container">
            {isMagnetUrl(ui.url) ? (
              magnetState.streamUrl ? (
                <FilePlayer
                  url={magnetState.streamUrl}
                  onHandle={attachPlayer}
                  onReady={() => engineRef.current?.markLocalReady()}
                  onEnded={handleVideoEnded}
                  onError={handlePlayerError}
                />
              ) : (
                <div className="watch-magnet-status">
                  <Magnet size={28} />
                  <strong>
                    {magnetState.loading
                      ? "Connecting to BitTorrent swarm…"
                      : "Magnet Playback Notice"}
                  </strong>
                  <p>
                    {magnetState.error ||
                      "Resolving torrent metadata and sequentially buffering video pieces…"}
                  </p>
                  {magnetState.error && canControl && (
                    <button
                      type="button"
                      className="watch-load-btn"
                      onClick={() => engineRef.current?.commandClose()}
                    >
                      Try Another Link
                    </button>
                  )}
                </div>
              )
            ) : getYouTubeId(ui.url) ? (
              <YouTubePlayer
                url={ui.url}
                onHandle={attachPlayer}
                onReady={() => engineRef.current?.markLocalReady()}
                onEnded={handleVideoEnded}
                onError={handlePlayerError}
              />
            ) : (
              <FilePlayer
                url={ui.url}
                onHandle={attachPlayer}
                onReady={() => engineRef.current?.markLocalReady()}
                onEnded={handleVideoEnded}
                onError={handlePlayerError}
              />
            )}

            {playerError && (
              <div className="watch-error-overlay" role="alert">
                <AlertCircle size={26} />
                <strong>Unable to play video</strong>
                <p>{playerError}</p>
                {canControl && (
                  <button
                    type="button"
                    className="watch-load-btn"
                    onClick={() => engineRef.current?.commandClose()}
                  >
                    Try Another Link
                  </button>
                )}
              </div>
            )}

            {watchReactions.length > 0 && (
              <div className="watch-reactions-overlay" aria-hidden="true">
                {watchReactions.map((r) => (
                  <span
                    key={r.id}
                    className="watch-reaction-bubble"
                    style={{ left: `${r.leftPct}%` }}
                  >
                    {r.emoji}
                  </span>
                ))}
              </div>
            )}

            {/* Ready-up gate overlay (Teams Live Share wait-point pattern) */}
            {ui.waitingReady &&
              !playerError &&
              !magnetState.error &&
              !magnetState.loading && (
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
            <div
              className={`watch-progress-bar ${!duration || playerError ? "disabled" : ""}`}
              onClick={handleSeekBarClick}
            >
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
                  type="button"
                  disabled={!canControl || !duration || Boolean(playerError)}
                  style={{ opacity: canControl && duration && !playerError ? 1 : 0.4 }}
                  onClick={() => engineRef.current?.commandSeek(Math.max(0, shownTime - 10))}
                  title="Rewind 10s"
                  aria-label="Rewind 10 seconds"
                >
                  <SkipBack size={20} fill="currentColor" />
                </button>
                <button
                  type="button"
                  className="watch-play-btn"
                  disabled={!canControl || Boolean(playerError)}
                  style={{ opacity: canControl && !playerError ? 1 : 0.4 }}
                  onClick={() =>
                    ui.playing
                      ? engineRef.current?.commandPause()
                      : engineRef.current?.commandPlay()
                  }
                  title={ui.playing ? "Pause" : "Play"}
                  aria-label={ui.playing ? "Pause video" : "Play video"}
                >
                  {ui.playing ? (
                    <Pause size={24} fill="currentColor" />
                  ) : (
                    <Play size={24} fill="currentColor" />
                  )}
                </button>
                <button
                  type="button"
                  disabled={!canControl || !duration || Boolean(playerError)}
                  style={{ opacity: canControl && duration && !playerError ? 1 : 0.4 }}
                  onClick={() =>
                    engineRef.current?.commandSeek(Math.min(duration, shownTime + 10))
                  }
                  title="Forward 10s"
                  aria-label="Forward 10 seconds"
                >
                  <SkipForward size={20} fill="currentColor" />
                </button>
                <span className="watch-time">
                  {formatTime(shownTime)} / {formatTime(duration)}
                </span>
                <div className="watch-volume-wrap">
                  <button
                    type="button"
                    className="watch-icon-btn"
                    onClick={handleToggleMute}
                    title={isMuted || volume === 0 ? "Unmute" : "Mute"}
                    aria-label={isMuted || volume === 0 ? "Unmute video" : "Mute video"}
                  >
                    {isMuted || volume === 0 ? <VolumeX size={16} /> : <Volume2 size={16} />}
                  </button>
                  <input
                    type="range"
                    min={0}
                    max={100}
                    value={isMuted ? 0 : volume}
                    onChange={(e) => handleVolumeChange(Number(e.target.value))}
                    className="watch-volume-slider"
                    aria-label="Video volume"
                    title={`Volume: ${isMuted ? 0 : volume}%`}
                  />
                </div>
                {magnetState.fileName && (
                  <span className="watch-magnet-file" title={magnetState.fileName}>
                    🧲 {magnetState.fileName}
                  </span>
                )}
              </div>

              <div className="watch-controls-right">
                <div className="watch-reaction-bar">
                  {WATCH_REACTIONS.map((emoji) => (
                    <button
                      key={emoji}
                      type="button"
                      className="watch-react-btn"
                      onClick={() => sendWatchReaction(emoji)}
                      title={`React ${emoji}`}
                    >
                      {emoji}
                    </button>
                  ))}
                </div>

                <button
                  type="button"
                  className={`watch-queue-toggle ${showQueue ? "active" : ""}`}
                  onClick={() => setShowQueue((s) => !s)}
                  title="Up Next Queue"
                >
                  <ListVideo size={15} />
                  <span>{queue.length}</span>
                </button>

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
                            color: "var(--text-primary)", border: "1px solid var(--border)",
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

                  <button
                    type="button"
                    className="watch-queue-toggle"
                    onClick={handleToggleFullscreen}
                    title={isFullscreen ? "Exit Fullscreen" : "Fullscreen"}
                    aria-label={isFullscreen ? "Exit Fullscreen" : "Fullscreen"}
                  >
                    {isFullscreen ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
                  </button>

                  {canControl && (
                    <button
                      type="button"
                      className="watch-close-btn"
                      onClick={() => engineRef.current?.commandClose()}
                      title="Close video"
                      aria-label="Close video"
                    >
                      <X size={20} />
                    </button>
                  )}
                </div>
              </div>
            </div>

            {showQueue && (
              <div className="watch-queue-drawer">
                <div className="watch-queue-add-row">
                  <input
                    type="text"
                    placeholder="Add YouTube, .mp4, or magnet:? link to queue…"
                    value={inputUrl}
                    onChange={(e) => setInputUrl(e.target.value)}
                    onKeyDown={(e) => e.key === "Enter" && handleAddToQueue()}
                  />
                  <button
                    type="button"
                    onClick={() => handleAddToQueue()}
                    disabled={!inputUrl.trim()}
                  >
                    <ListPlus size={14} />
                    <span>Add</span>
                  </button>
                </div>
                {queue.length === 0 ? (
                  <p className="watch-queue-empty">Queue is empty.</p>
                ) : (
                  <div className="watch-queue-list">
                    {queue.map((item, idx) => (
                      <div key={item.id} className="watch-queue-item">
                        <span className="watch-queue-idx">{idx + 1}.</span>
                        <span className="watch-queue-title">{item.label}</span>
                        <span className="watch-queue-by">by {item.addedBy}</span>
                        {canControl && (
                          <button type="button" onClick={() => handlePlayQueueItem(item)}>
                            Play
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => broadcastQueue(queue.filter((q) => q.id !== item.id))}
                        >
                          <Trash2 size={12} />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
