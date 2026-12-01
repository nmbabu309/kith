import { useState, useCallback, useEffect } from "react";
import { Play, Pause, SkipBack, SkipForward, Music, Link, X, RefreshCw, Download } from "lucide-react";
import type { ActivitySyncService } from "@/services/activities/ActivitySyncService";
import { useRoomStore } from "@/stores/roomStore";

interface MusicActivityProps {
  activitySync: ActivitySyncService | null;
  onStartLocalStream?: (stream: MediaStream) => void;
  onStopLocalStream?: () => void;
}

export default function MusicActivity({ activitySync, onStopLocalStream }: MusicActivityProps) {
  const { participant, room, musicState, setMusicState } = useRoomStore();
  const [inputUrl, setInputUrl] = useState("");
  const [localFileObj, setLocalFileObj] = useState<File | null>(null);

  const isHost = musicState.hostId === participant?.id;

  const getYouTubeId = (url: string): string | null => {
    const match = url.match(/(?:youtube\.com\/(?:watch\?v=|embed\/)|youtu\.be\/)([a-zA-Z0-9_-]{11})/);
    return match ? match[1] : null;
  };

  const youtubeId = musicState.url ? getYouTubeId(musicState.url) : null;
  const isDirectAudio = musicState.url && !youtubeId;

  // ---- Handle request_download ----
  useEffect(() => {
    if (!activitySync || !localFileObj) return;
    const unsub = activitySync.on("music", (event) => {
      if (event.action === "request_download" && isHost) {
        window.dispatchEvent(new CustomEvent("send_file_p2p", { detail: { file: localFileObj } }));
      }
    });
    return unsub;
  }, [activitySync, localFileObj, isHost]);

  // ---- Local actions ----

  const handleLoadTrack = () => {
    const url = inputUrl.trim();
    if (!url) return;
    
    setMusicState({
      url,
      isLocalFile: false,
      hostId: participant?.id || null,
      playing: false,
      time: 0,
      duration: 0
    });
    
    activitySync?.broadcast("music", "load", { url, isLocalFile: false });
  };

  const handleClearTrack = () => {
    if (musicState.url.startsWith("blob:")) URL.revokeObjectURL(musicState.url);
    
    setMusicState({
      url: "",
      isLocalFile: false,
      playing: false,
      time: 0,
      duration: 0,
      hostId: null
    });
    setInputUrl("");
    setLocalFileObj(null);
    onStopLocalStream?.();
    activitySync?.broadcast("music", "close", {});
  };

  const handleFileSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    if (musicState.url.startsWith("blob:")) URL.revokeObjectURL(musicState.url);
    onStopLocalStream?.();

    const url = URL.createObjectURL(file);
    setLocalFileObj(file);
    
    setMusicState({
      url,
      isLocalFile: true,
      hostId: participant?.id || null,
      playing: false,
      time: 0,
      duration: 0
    });
    
    activitySync?.broadcast("music", "load", { url: file.name, isLocalFile: true });
  };

  const togglePlay = useCallback(() => {
    const newPlaying = !musicState.playing;
    setMusicState({ playing: newPlaying });
    activitySync?.broadcast("music", newPlaying ? "play" : "pause", { time: musicState.time });
  }, [musicState.playing, musicState.time, activitySync, setMusicState]);

  const seek = useCallback(
    (seconds: number) => {
      const newTime = Math.max(0, Math.min(musicState.duration, musicState.time + seconds));
      setMusicState({ time: newTime, seekTo: newTime });
      activitySync?.broadcast("music", "seek", { time: newTime });
    },
    [activitySync, musicState.time, musicState.duration, setMusicState]
  );

  const handleProgressClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!musicState.duration) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const pct = (e.clientX - rect.left) / rect.width;
    const newTime = pct * musicState.duration;
    setMusicState({ time: newTime, seekTo: newTime });
    activitySync?.broadcast("music", "seek", { time: newTime });
  };

  const handleSyncToHost = () => {
    activitySync?.broadcast("music", "request_sync", {});
  };

  const formatTime = (s: number) => {
    if (!s || isNaN(s)) return "0:00";
    const mins = Math.floor(s / 60);
    const secs = Math.floor(s % 60);
    return `${mins}:${secs.toString().padStart(2, "0")}`;
  };

  const hostName = room?.participants.find((p) => p.id === musicState.hostId)?.displayName;

  return (
    <div className="music-activity">
      {!musicState.url ? (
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
              <div className="music-default-artwork">
                <Music size={48} />
              </div>
            </div>

            <div className="music-details">
              <div className="music-track-info">
                <div className="music-title">
                  {youtubeId ? "YouTube Audio" : musicState.url.split('/').pop() || "Audio Track"}
                </div>
                <div className="music-artist">Synchronized Listening</div>
              </div>

              {isDirectAudio && (
                <>
                  <div className="music-progress-container" onClick={handleProgressClick}>
                    <div
                      className="music-progress-fill"
                      style={{ width: `${musicState.duration > 0 ? (musicState.time / musicState.duration) * 100 : 0}%` }}
                    />
                  </div>

                  <div className="music-time-row">
                    <span>{formatTime(musicState.time)}</span>
                    <span>{formatTime(musicState.duration)}</span>
                  </div>
                  
                  {musicState.isLocalFile && !isHost && (
                    <div style={{ display: "flex", justifyContent: "center", marginBottom: "16px" }}>
                      <button 
                        className="icon-btn" 
                        title="Request download from host"
                        onClick={() => activitySync?.broadcast("music", "request_download", {})}
                        style={{
                          backgroundColor: "var(--bg-tertiary)",
                          padding: "8px 16px",
                          borderRadius: "20px",
                          fontSize: "13px",
                          fontWeight: 600,
                          width: "auto",
                          display: "flex",
                          alignItems: "center"
                        }}
                      >
                        <Download size={16} style={{ marginRight: "6px" }} /> Download File
                      </button>
                    </div>
                  )}

                  <div className="music-controls">
                    <button className="music-seek-btn" onClick={() => seek(-10)}>
                      <SkipBack size={20} />
                    </button>
                    <button
                      className="music-play-btn"
                      onClick={togglePlay}
                    >
                      {musicState.playing ? <Pause size={24} /> : <Play size={24} />}
                    </button>
                    <button className="music-seek-btn" onClick={() => seek(10)}>
                      <SkipForward size={20} />
                    </button>
                  </div>
                </>
              )}

              {youtubeId && (
                <div className="music-youtube-notice">
                  <p>YouTube video loaded. Use the global mini-player to control it.</p>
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
