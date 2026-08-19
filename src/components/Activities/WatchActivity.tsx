import { useState, useRef, useEffect, useCallback } from "react";
import { Play, Pause, SkipBack, SkipForward, Link, X, RefreshCw } from "lucide-react";
import type { ActivitySyncService } from "@/services/activities/ActivitySyncService";
import { useRoomStore } from "@/stores/roomStore";
import ReactPlayer from "react-player";

const Player = ReactPlayer as any;

interface WatchActivityProps {
  activitySync: ActivitySyncService | null;
}

export default function WatchActivity({ activitySync }: WatchActivityProps) {
  const [videoUrl, setVideoUrl] = useState("");
  const [inputUrl, setInputUrl] = useState("");
  const [playing, setPlaying] = useState(false);
  const [progress, setProgress] = useState(0);
  const [duration, setDuration] = useState(0);
  const [currentTime, setCurrentTime] = useState(0);
  const [error, setError] = useState("");
  const [hostId, setHostId] = useState<string | null>(null);
  const [hostTime, setHostTime] = useState<number>(0);
  const [hostPlaying, setHostPlaying] = useState(false);
  const [lastSyncDrift, setLastSyncDrift] = useState<number>(0);
  const playerRef = useRef<any>(null);
  const ignoreSyncRef = useRef(false);
  const syncIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const { participant, room } = useRoomStore();
  const isHost = hostId === participant?.id;
  const isOwner = room?.ownerId === participant?.id;

  // ---- Host: broadcast position every 3 seconds ----
  useEffect(() => {
    if (!isHost || !activitySync || !videoUrl) return;

    syncIntervalRef.current = setInterval(() => {
      const player = playerRef.current;
      if (!player) return;

      activitySync.broadcast("watch", "sync_state", {
        url: videoUrl,
        time: player.getCurrentTime() || 0,
        playing,
        duration: player.getDuration() || 0,
        hostId: participant?.id,
      });
    }, 3000);

    return () => {
      if (syncIntervalRef.current) {
        clearInterval(syncIntervalRef.current);
        syncIntervalRef.current = null;
      }
    };
  }, [isHost, activitySync, videoUrl, participant?.id, playing]);

  // ---- Listen for sync events from others ----
  useEffect(() => {
    if (!activitySync) return;

    const unsub = activitySync.on("watch", (event) => {
      switch (event.action) {
        case "load": {
          setVideoUrl(event.data.url || "");
          setHostId(event.fromId || null);
          setPlaying(false);
          setProgress(0);
          setCurrentTime(0);
          setError("");
          break;
        }

        case "play": {
          ignoreSyncRef.current = true;
          if (playerRef.current && event.data.time !== undefined) {
             playerRef.current.seekTo(event.data.time, "seconds");
          }
          setPlaying(true);
          setTimeout(() => { ignoreSyncRef.current = false; }, 300);
          break;
        }

        case "pause": {
          ignoreSyncRef.current = true;
          if (playerRef.current && event.data.time !== undefined) {
             playerRef.current.seekTo(event.data.time, "seconds");
          }
          setPlaying(false);
          setTimeout(() => { ignoreSyncRef.current = false; }, 300);
          break;
        }

        case "seek": {
          ignoreSyncRef.current = true;
          if (playerRef.current && event.data.time !== undefined) {
            playerRef.current.seekTo(event.data.time, "seconds");
            setCurrentTime(event.data.time);
          }
          setTimeout(() => { ignoreSyncRef.current = false; }, 300);
          break;
        }

        case "close": {
          setVideoUrl("");
          setPlaying(false);
          setHostId(null);
          setProgress(0);
          setCurrentTime(0);
          break;
        }

        case "sync_state": {
          // Ignore our own heartbeat
          if (event.data.hostId === participant?.id) return;

          // Accept new host or new video from a heartbeat if we're out of sync
          if (!hostId || hostId !== event.data.hostId) {
            setHostId(event.data.hostId);
          }
          
          if (event.data.url && videoUrl !== event.data.url) {
            setVideoUrl(event.data.url);
          }

          setHostTime(event.data.time || 0);
          setHostPlaying(event.data.playing || false);

          const player = playerRef.current;
          if (player && !ignoreSyncRef.current) {
            const myTime = player.getCurrentTime() || 0;
            const hTime = event.data.time || 0;
            const drift = Math.abs(myTime - hTime);
            setLastSyncDrift(drift);

            // Auto-sync if drift is > 2 seconds
            if (drift > 2) {
              player.seekTo(hTime, "seconds");
              setCurrentTime(hTime);
            }
            
            // Force play state sync
            if (event.data.playing !== playing) {
              setPlaying(event.data.playing);
            }
          }
          break;
        }

        case "request_sync": {
          // Someone is asking the host for current state
          if (isHost && playerRef.current) {
            activitySync.broadcast("watch", "sync_state", {
              url: videoUrl,
              time: playerRef.current.getCurrentTime() || 0,
              playing,
              duration: playerRef.current.getDuration() || 0,
              hostId: participant?.id,
            });
          }
          break;
        }
      }
    });

    return unsub;
  }, [activitySync, isHost, videoUrl, participant?.id, playing, hostId]);

  // ---- Local actions ----

  const handleLoadVideo = () => {
    const url = inputUrl.trim();
    if (!url) return;
    setError("");
    setVideoUrl(url);
    setHostId(participant?.id || null);
    setPlaying(false);
    setProgress(0);
    setCurrentTime(0);
    setDuration(0);
    activitySync?.broadcast("watch", "load", { url });
  };

  const handleClearVideo = () => {
    setVideoUrl("");
    setInputUrl("");
    setPlaying(false);
    setProgress(0);
    setCurrentTime(0);
    setDuration(0);
    setError("");
    setHostId(null);
    activitySync?.broadcast("watch", "close", {});
  };

  const togglePlay = useCallback(() => {
    const player = playerRef.current;
    if (!player) return;
    const time = player.getCurrentTime() || 0;
    
    if (playing) {
      setPlaying(false);
      activitySync?.broadcast("watch", "pause", { time });
    } else {
      setPlaying(true);
      activitySync?.broadcast("watch", "play", { time });
    }
  }, [playing, activitySync]);

  const seek = useCallback(
    (seconds: number) => {
      const player = playerRef.current;
      if (!player) return;
      const newTime = Math.max(0, Math.min(duration || 0, (player.getCurrentTime() || 0) + seconds));
      player.seekTo(newTime, "seconds");
      setCurrentTime(newTime);
      activitySync?.broadcast("watch", "seek", { time: newTime });
    },
    [activitySync, duration]
  );

  const handleProgressClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const player = playerRef.current;
    if (!player || !duration) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const pct = (e.clientX - rect.left) / rect.width;
    const newTime = pct * duration;
    player.seekTo(newTime, "seconds");
    setCurrentTime(newTime);
    activitySync?.broadcast("watch", "seek", { time: newTime });
  };

  // "Sync to Host" — request latest state from host
  const handleSyncToHost = () => {
    if (playerRef.current && hostTime !== undefined) {
      playerRef.current.seekTo(hostTime, "seconds");
      setPlaying(hostPlaying);
    }
    // Also request fresh state from host
    activitySync?.broadcast("watch", "request_sync", {});
  };

  // ---- ReactPlayer events ----
  const onProgress = (state: any) => {
    setCurrentTime(state.playedSeconds);
    setProgress(state.played * 100);
  };
  
  const onDuration = (d: number) => setDuration(d);
  
  const onEnded = () => {
    setPlaying(false);
    if (isHost && playerRef.current) {
      activitySync?.broadcast("watch", "pause", { time: playerRef.current.getCurrentTime() || 0 });
    }
  };
  
  const onError = () => setError("Failed to load video. Check the URL format.");

  const formatTime = (s: number) => {
    if (!s || isNaN(s)) return "0:00";
    const mins = Math.floor(s / 60);
    const secs = Math.floor(s % 60);
    return `${mins}:${secs.toString().padStart(2, "0")}`;
  };

  const hostName = room?.participants.find((p) => p.id === hostId)?.displayName;

  return (
    <div className="watch-activity">
      {!videoUrl ? (
        <div className="watch-placeholder">
          <div className="watch-icon">🎬</div>
          <h3>Watch Together</h3>
          <p>
            Paste a video URL to watch together. Playback is synchronized across
            all participants in the room.
          </p>
          <div className="watch-url-input">
            <div className="url-input-wrapper">
              <Link size={16} />
              <input
                type="text"
                placeholder="Paste video URL (.mp4, YouTube, Twitch...)"
                value={inputUrl}
                onChange={(e) => setInputUrl(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && handleLoadVideo()}
              />
            </div>
            <button
              className="watch-load-btn"
              onClick={handleLoadVideo}
              disabled={!inputUrl.trim()}
            >
              Load Video
            </button>
          </div>
          <div className="watch-formats">
            <span>Supported:</span>
            <code>YouTube</code>
            <code>.mp4</code>
            <code>.webm</code>
            <code>Twitch</code>
            <code>Vimeo</code>
          </div>
        </div>
      ) : (
        <div className="watch-player">
          <div className="watch-video-container" style={{ pointerEvents: "none" }}>
             {/* We use pointerEvents: none on the player container to prevent users from interacting with the native YouTube controls (which breaks sync) */}
             <Player
               ref={playerRef}
               url={videoUrl}
               playing={playing}
               controls={false}
               width="100%"
               height="100%"
               onProgress={onProgress}
               onDuration={onDuration}
               onEnded={onEnded}
               onError={onError}
               progressInterval={500}
               style={{ position: "absolute", top: 0, left: 0 }}
             />
          </div>

          <div className="watch-controls">
            <div className="watch-timeline" onClick={handleProgressClick}>
              <div className="watch-timeline-bg" />
              <div
                className="watch-timeline-fill"
                style={{ width: `${progress}%` }}
              />
            </div>

            <div className="watch-actions">
              <div className="watch-actions-left">
                <button className="watch-btn" onClick={() => seek(-10)}>
                  <SkipBack size={20} fill="currentColor" />
                </button>
                <button className="watch-btn primary" onClick={togglePlay}>
                  {playing ? (
                    <Pause size={24} fill="currentColor" />
                  ) : (
                    <Play size={24} fill="currentColor" />
                  )}
                </button>
                <button className="watch-btn" onClick={() => seek(10)}>
                  <SkipForward size={20} fill="currentColor" />
                </button>
                <span className="watch-time">
                  {formatTime(currentTime)} / {formatTime(duration)}
                </span>
              </div>

              <div className="watch-actions-right">
                {hostName && !isHost && (
                  <div className="watch-host-info">
                    <span className="host-badge">DJ: {hostName}</span>
                    {lastSyncDrift > 1 && (
                      <button className="sync-btn" onClick={handleSyncToHost} title={`Out of sync by ${lastSyncDrift.toFixed(1)}s`}>
                        <RefreshCw size={14} /> Sync to Host
                      </button>
                    )}
                  </div>
                )}
                {(isHost || isOwner) && (
                  <button className="watch-btn danger" onClick={handleClearVideo} title="Clear Video">
                    <X size={20} />
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
