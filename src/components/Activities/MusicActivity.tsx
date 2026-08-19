import { useState, useRef, useEffect, useCallback } from "react";
import { Play, Pause, SkipBack, SkipForward, Music, Link, X, RefreshCw } from "lucide-react";
import type { ActivitySyncService } from "@/services/activities/ActivitySyncService";
import { useRoomStore } from "@/stores/roomStore";

interface MusicActivityProps {
  activitySync: ActivitySyncService | null;
  onStartLocalStream?: (stream: MediaStream) => void;
  onStopLocalStream?: () => void;
}

export default function MusicActivity({ activitySync, onStartLocalStream, onStopLocalStream }: MusicActivityProps) {
  const [trackUrl, setTrackUrl] = useState("");
  const [inputUrl, setInputUrl] = useState("");
  const [isLocalFile, setIsLocalFile] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [progress, setProgress] = useState(0);
  const [duration, setDuration] = useState(0);
  const [currentTime, setCurrentTime] = useState(0);
  const [error, setError] = useState("");
  const [hostId, setHostId] = useState<string | null>(null);
  const [hostTime, setHostTime] = useState<number>(0);
  const [hostPlaying, setHostPlaying] = useState(false);
  const [lastSyncDrift, setLastSyncDrift] = useState<number>(0);

  const audioRef = useRef<HTMLAudioElement>(null);
  const ignoreSyncRef = useRef(false);
  const syncIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const { participant, room } = useRoomStore();
  const isHost = hostId === participant?.id;

  // Detect YouTube links
  const getYouTubeId = (url: string): string | null => {
    const match = url.match(
      /(?:youtube\.com\/(?:watch\?v=|embed\/)|youtu\.be\/)([a-zA-Z0-9_-]{11})/
    );
    return match ? match[1] : null;
  };

  const youtubeId = trackUrl ? getYouTubeId(trackUrl) : null;
  const isDirectAudio = trackUrl && !youtubeId;

  // ---- Host: broadcast position every 3 seconds ----
  useEffect(() => {
    if (!isHost || !activitySync || !trackUrl) return;

    syncIntervalRef.current = setInterval(() => {
      const audio = audioRef.current;
      if (!audio) return; // Only doing accurate sync for direct audio right now

      activitySync.broadcast("music", "sync_state", {
        url: trackUrl,
        time: audio.currentTime,
        playing: !audio.paused,
        duration: audio.duration || 0,
        hostId: participant?.id,
        isLocalFile,
      });
    }, 3000);

    return () => {
      if (syncIntervalRef.current) {
        clearInterval(syncIntervalRef.current);
        syncIntervalRef.current = null;
      }
    };
  }, [isHost, activitySync, trackUrl, participant?.id]);

  // ---- Capture Stream for Local Files ----
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio || !isHost || !trackUrl.startsWith("blob:")) return;

    let stream: MediaStream | null = null;

    const startCapture = () => {
      if (stream) return;
      try {
        const captureFn = (audio as any).captureStream || (audio as any).mozCaptureStream;
        if (captureFn) {
          stream = captureFn.call(audio);
          if (stream && onStartLocalStream) {
            onStartLocalStream(stream);
          }
        }
      } catch (err) {
        console.error("Failed to capture audio stream:", err);
      }
    };

    audio.addEventListener("play", startCapture);
    
    // Fallback: if already playing
    if (!audio.paused) startCapture();

    return () => {
      audio.removeEventListener("play", startCapture);
      if (onStopLocalStream) onStopLocalStream();
    };
  }, [trackUrl, isHost, onStartLocalStream, onStopLocalStream]);

  // ---- Listen for sync events from others ----
  useEffect(() => {
    if (!activitySync) return;

    const unsub = activitySync.on("music", (event) => {
      switch (event.action) {
        case "load": {
          setTrackUrl(event.data.url || "");
          setIsLocalFile(event.data.isLocalFile || false);
          setHostId(event.fromId || null);
          setPlaying(false);
          setProgress(0);
          setCurrentTime(0);
          setError("");
          break;
        }

        case "play": {
          ignoreSyncRef.current = true;
          if (audioRef.current) {
            if (event.data.time !== undefined) {
              audioRef.current.currentTime = event.data.time;
            }
            audioRef.current.play().catch(() => {});
          }
          setPlaying(true);
          setTimeout(() => { ignoreSyncRef.current = false; }, 300);
          break;
        }

        case "pause": {
          ignoreSyncRef.current = true;
          if (audioRef.current) {
            audioRef.current.pause();
            if (event.data.time !== undefined) {
              audioRef.current.currentTime = event.data.time;
            }
          }
          setPlaying(false);
          setTimeout(() => { ignoreSyncRef.current = false; }, 300);
          break;
        }

        case "seek": {
          ignoreSyncRef.current = true;
          if (audioRef.current && event.data.time !== undefined) {
            audioRef.current.currentTime = event.data.time;
          }
          setTimeout(() => { ignoreSyncRef.current = false; }, 300);
          break;
        }

        case "sync_state": {
          setHostTime(event.data.time || 0);
          setHostPlaying(event.data.playing ?? false);
          setHostId(event.data.hostId || event.fromId || null);

          if (!isHost) {
            if (event.data.isLocalFile) {
              // Remote peer listening to local file via WebRTC
              setCurrentTime(event.data.time || 0);
              setDuration(event.data.duration || 0);
              if (event.data.duration) {
                setProgress(((event.data.time || 0) / event.data.duration) * 100);
              }
              setPlaying(event.data.playing || false);
            } else if (audioRef.current && event.data.time !== undefined) {
              const drift = Math.abs(audioRef.current.currentTime - event.data.time);
              setLastSyncDrift(drift);

              if (drift > 2) {
                audioRef.current.currentTime = event.data.time;
              }

              if (event.data.playing && audioRef.current.paused) {
                audioRef.current.play().catch(() => {});
                setPlaying(true);
              } else if (!event.data.playing && !audioRef.current.paused) {
                audioRef.current.pause();
                setPlaying(false);
              }
            }
          }
          break;
        }

        case "close": {
          if (trackUrl.startsWith("blob:")) URL.revokeObjectURL(trackUrl);
          setTrackUrl("");
          setInputUrl("");
          setIsLocalFile(false);
          setPlaying(false);
          setProgress(0);
          setCurrentTime(0);
          setHostId(null);
          onStopLocalStream?.();
          break;
        }

        case "request_sync": {
          if (isHost && audioRef.current) {
            activitySync.broadcast("music", "sync_state", {
              url: trackUrl,
              time: audioRef.current.currentTime,
              playing: !audioRef.current.paused,
              duration: audioRef.current.duration || 0,
              hostId: participant?.id,
              isLocalFile,
            });
          }
          break;
        }
      }
    });

    return unsub;
  }, [activitySync, isHost, trackUrl, participant?.id]);

  // ---- Local actions ----

  const handleLoadTrack = () => {
    const url = inputUrl.trim();
    if (!url) return;
    setError("");
    setTrackUrl(url);
    setIsLocalFile(false);
    setHostId(participant?.id || null);
    setPlaying(false);
    setProgress(0);
    setCurrentTime(0);
    setDuration(0);
    activitySync?.broadcast("music", "load", { url, isLocalFile: false });
  };

  const handleClearTrack = () => {
    if (trackUrl.startsWith("blob:")) URL.revokeObjectURL(trackUrl);
    setTrackUrl("");
    setInputUrl("");
    setIsLocalFile(false);
    setPlaying(false);
    setProgress(0);
    setCurrentTime(0);
    setDuration(0);
    setError("");
    setHostId(null);
    onStopLocalStream?.();
    activitySync?.broadcast("music", "close", {});
  };

  const handleFileSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    if (trackUrl.startsWith("blob:")) URL.revokeObjectURL(trackUrl);
    onStopLocalStream?.();

    const url = URL.createObjectURL(file);
    setError("");
    setTrackUrl(url); // We play the blob locally
    setIsLocalFile(true);
    setHostId(participant?.id || null);
    setPlaying(false);
    setProgress(0);
    setCurrentTime(0);
    setDuration(0);
    
    // Broadcast the filename so others see the name, they won't play the blob
    activitySync?.broadcast("music", "load", { url: file.name, isLocalFile: true });
  };

  const togglePlay = useCallback(() => {
    if (playing) {
      if (audioRef.current) audioRef.current.pause();
      setPlaying(false);
      activitySync?.broadcast("music", "pause", { time: audioRef.current?.currentTime ?? currentTime });
    } else {
      if (audioRef.current) audioRef.current.play().catch(() => {});
      setPlaying(true);
      activitySync?.broadcast("music", "play", { time: audioRef.current?.currentTime ?? currentTime });
    }
  }, [playing, activitySync, currentTime]);

  const seek = useCallback(
    (seconds: number) => {
      let newTime = 0;
      if (audioRef.current) {
        newTime = Math.max(0, Math.min(audioRef.current.duration || 0, audioRef.current.currentTime + seconds));
        audioRef.current.currentTime = newTime;
      } else {
        newTime = Math.max(0, Math.min(duration, currentTime + seconds));
      }
      activitySync?.broadcast("music", "seek", { time: newTime });
    },
    [activitySync, currentTime, duration]
  );

  const handleProgressClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!duration) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const pct = (e.clientX - rect.left) / rect.width;
    const newTime = pct * duration;
    if (audioRef.current) {
      audioRef.current.currentTime = newTime;
    }
    activitySync?.broadcast("music", "seek", { time: newTime });
  };

  const handleSyncToHost = () => {
    if (audioRef.current && hostTime !== undefined) {
      audioRef.current.currentTime = hostTime;
      if (hostPlaying && audioRef.current.paused) {
        audioRef.current.play().catch(() => {});
        setPlaying(true);
      } else if (!hostPlaying && !audioRef.current.paused) {
        audioRef.current.pause();
        setPlaying(false);
      }
    }
    activitySync?.broadcast("music", "request_sync", {});
  };

  // ---- Audio element events ----
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;

    const onTimeUpdate = () => {
      setCurrentTime(audio.currentTime);
      if (audio.duration) {
        setProgress((audio.currentTime / audio.duration) * 100);
      }
    };
    const onDuration = () => setDuration(audio.duration);
    const onEnded = () => {
      setPlaying(false);
      if (isHost) {
        activitySync?.broadcast("music", "pause", { time: audio.currentTime });
      }
    };
    const onError = () => setError("Failed to load audio. Check the URL format.");

    audio.addEventListener("timeupdate", onTimeUpdate);
    audio.addEventListener("loadedmetadata", onDuration);
    audio.addEventListener("ended", onEnded);
    audio.addEventListener("error", onError);

    return () => {
      audio.removeEventListener("timeupdate", onTimeUpdate);
      audio.removeEventListener("loadedmetadata", onDuration);
      audio.removeEventListener("ended", onEnded);
      audio.removeEventListener("error", onError);
    };
  }, [trackUrl, activitySync, isHost]);

  const formatTime = (s: number) => {
    if (!s || isNaN(s)) return "0:00";
    const mins = Math.floor(s / 60);
    const secs = Math.floor(s % 60);
    return `${mins}:${secs.toString().padStart(2, "0")}`;
  };

  const hostName = room?.participants.find((p) => p.id === hostId)?.displayName;

  return (
    <div className="music-activity">
      {!trackUrl ? (
        <div className="music-placeholder">
          <div className="music-icon">🎵</div>
          <h3>Listen Together</h3>
          <p>Paste a music URL to listen in sync with everyone in the room.</p>
          <div className="music-url-input">
            <div className="url-input-wrapper">
              <Link size={16} />
              <input
                type="text"
                placeholder="Paste audio URL (.mp3, YouTube...)"
                value={inputUrl}
                onChange={(e) => setInputUrl(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && handleLoadTrack()}
              />
            </div>
            <button
              className="music-load-btn"
              onClick={handleLoadTrack}
              disabled={!inputUrl.trim()}
            >
              Load Track
            </button>
          </div>
          <div className="music-file-upload">
            <span style={{ fontSize: 13, color: "var(--text-secondary)", marginBottom: 8, display: "block" }}>
              OR
            </span>
            <input
              type="file"
              accept="audio/*"
              id="local-audio-upload"
              style={{ display: "none" }}
              onChange={handleFileSelect}
            />
            <label htmlFor="local-audio-upload" className="music-upload-btn">
              Select Local File
            </label>
            <p style={{ fontSize: 11, color: "var(--text-tertiary)", marginTop: 6 }}>
              Streams directly from your computer (P2P). No upload required.
            </p>
          </div>
          <div className="music-formats" style={{ marginTop: 16 }}>
            <span>Supported:</span>
            <code>.mp3</code>
            <code>.wav</code>
            <code>YouTube</code>
          </div>
        </div>
      ) : (
        <div className="music-player-container">
          <div className="music-player">
            <div className="music-artwork">
              {youtubeId ? (
                <div className="music-youtube-artwork">
                  {/* The actual iframe goes here and acts as the "album art" since it's a music video */}
                  <iframe
                    src={`https://www.youtube.com/embed/${youtubeId}?autoplay=0&enablejsapi=1`}
                    title="YouTube Audio"
                    className="music-iframe"
                    allowFullScreen
                    allow="autoplay; encrypted-media"
                  />
                </div>
              ) : (
                <div className="music-default-artwork">
                  <Music size={48} />
                </div>
              )}
            </div>

            <div className="music-details">
              {error && <p className="music-error">{error}</p>}
              
              <div className="music-track-info">
                <div className="music-title">
                  {youtubeId ? "YouTube Audio" : trackUrl.split('/').pop() || "Audio Track"}
                </div>
                <div className="music-artist">Synchronized Listening</div>
              </div>

              {isDirectAudio && (
                <>
                  {!(isLocalFile && !isHost) && (
                    <audio
                      ref={audioRef}
                      src={trackUrl}
                      className="music-hidden-audio"
                      style={{ display: "none" }}
                    />
                  )}

                  <div className="music-progress-container" onClick={handleProgressClick}>
                    <div
                      className="music-progress-fill"
                      style={{ width: `${progress}%` }}
                    />
                  </div>

                  <div className="music-time-row">
                    <span>{formatTime(currentTime)}</span>
                    <span>{formatTime(duration)}</span>
                  </div>

                  <div className="music-controls-row">
                    <button className="music-seek-btn" onClick={() => seek(-10)}>
                      <SkipBack size={20} />
                    </button>
                    <button
                      className="music-play-btn"
                      onClick={togglePlay}
                    >
                      {playing ? <Pause size={24} /> : <Play size={24} />}
                    </button>
                    <button className="music-seek-btn" onClick={() => seek(10)}>
                      <SkipForward size={20} />
                    </button>
                  </div>
                </>
              )}

              {youtubeId && (
                <div className="music-youtube-notice">
                  <p>YouTube video loaded. Use the player controls in the artwork above.</p>
                </div>
              )}

              <div className="music-sync-footer">
                {hostName && (
                  <span className="music-dj-badge">
                    🎧 {isHost ? "You are the DJ" : `DJ: ${hostName}`}
                  </span>
                )}
                {!isHost && isDirectAudio && (
                  <button
                    className="music-sync-btn"
                    onClick={handleSyncToHost}
                    title="Jump to DJ's current position"
                  >
                    <RefreshCw size={14} />
                    <span>Sync to DJ</span>
                  </button>
                )}
                {!isHost && isDirectAudio && lastSyncDrift > 1 && (
                  <span className="music-drift-badge">
                    {lastSyncDrift.toFixed(1)}s behind
                  </span>
                )}
              </div>
            </div>

            <button className="music-close-btn" onClick={handleClearTrack}>
              <X size={18} />
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
