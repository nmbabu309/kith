import { useEffect, useRef } from "react";
import { useRoomStore } from "@/stores/roomStore";
import type { ActivitySyncService } from "@/services/activities/ActivitySyncService";
import type { PlayerHandle } from "@/services/watch/syncEngine";
import YouTubePlayer, {
  getYouTubeId,
} from "@/components/Activities/players/YouTubePlayer";

interface GlobalMusicPlayerProps {
  activitySync: ActivitySyncService | null;
  onStartLocalStream?: (stream: MediaStream) => void;
  onStopLocalStream?: () => void;
}

export default function GlobalMusicPlayer({ 
  activitySync, 
  onStartLocalStream, 
  onStopLocalStream 
}: GlobalMusicPlayerProps) {
  const { participant, musicState, setMusicState } = useRoomStore();
  const isHost = musicState.hostId === participant?.id;

  const audioRef = useRef<HTMLAudioElement>(null);
  const ytHandleRef = useRef<PlayerHandle | null>(null);
  const ignoreSyncRef = useRef(false);
  const syncIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const getPlayerTime = () => {
    if (audioRef.current) return audioRef.current.currentTime;
    if (ytHandleRef.current) return ytHandleRef.current.getTime();
    return musicState.time;
  };

  const getPlayerDuration = () => {
    if (audioRef.current) return audioRef.current.duration || 0;
    if (ytHandleRef.current) return ytHandleRef.current.getDuration();
    return musicState.duration;
  };

  const seekPlayerTime = (time: number) => {
    if (audioRef.current) {
      audioRef.current.currentTime = time;
    } else if (ytHandleRef.current) {
      ytHandleRef.current.seek(time);
    }
  };

  const youtubeId = musicState.url ? getYouTubeId(musicState.url) : null;
  const isDirectAudio = musicState.url && !youtubeId;

  // ---- YouTube time/duration polling (replaces react-player callbacks) ----
  useEffect(() => {
    if (!youtubeId || !musicState.url) return;
    const t = setInterval(() => {
      const h = ytHandleRef.current;
      if (!h) return;
      const store = useRoomStore.getState().musicState;
      if (!ignoreSyncRef.current && store.playing) {
        setMusicState({ time: h.getTime() });
      }
      const d = h.getDuration();
      if (d && Math.abs(d - store.duration) > 0.1) {
        setMusicState({ duration: d });
      }
    }, 500);
    return () => clearInterval(t);
  }, [youtubeId, musicState.url]);

  // ---- Host: broadcast position every 3 seconds ----
  useEffect(() => {
    if (!isHost || !activitySync || !musicState.url) return;

    syncIntervalRef.current = setInterval(() => {
      activitySync.broadcast("music", "sync_state", {
        url: musicState.url,
        time: getPlayerTime(),
        playing: musicState.playing,
        duration: getPlayerDuration(),
        hostId: participant?.id,
        isLocalFile: musicState.isLocalFile,
      });
      // also update local state
      setMusicState({
        time: getPlayerTime(),
        duration: getPlayerDuration()
      });
    }, 3000);

    return () => {
      if (syncIntervalRef.current) {
        clearInterval(syncIntervalRef.current);
        syncIntervalRef.current = null;
      }
    };
  }, [isHost, activitySync, musicState.url, participant?.id, musicState.playing, musicState.isLocalFile, setMusicState]);

  // ---- Capture Stream for Local Files ----
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio || !isHost || !musicState.url.startsWith("blob:")) return;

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
    if (!audio.paused) startCapture();

    return () => {
      audio.removeEventListener("play", startCapture);
      if (onStopLocalStream) onStopLocalStream();
    };
  }, [musicState.url, isHost, onStartLocalStream, onStopLocalStream]);

  // ---- Listen for sync events from others ----
  useEffect(() => {
    if (!activitySync) return;

    const unsub = activitySync.on("music", (event) => {
      switch (event.action) {
        case "load": {
          setMusicState({
            url: event.data.url || "",
            isLocalFile: event.data.isLocalFile || false,
            hostId: event.fromId || null,
            playing: false,
            time: 0,
            duration: 0
          });
          break;
        }

        case "play": {
          ignoreSyncRef.current = true;
          if (event.data.time !== undefined) seekPlayerTime(event.data.time);
          if (audioRef.current) audioRef.current.play().catch(e => {
            console.warn("Autoplay blocked", e);
            window.dispatchEvent(new CustomEvent("audio_blocked"));
          });
          setMusicState({ playing: true });
          setTimeout(() => { ignoreSyncRef.current = false; }, 300);
          break;
        }

        case "pause": {
          ignoreSyncRef.current = true;
          if (audioRef.current) audioRef.current.pause();
          if (event.data.time !== undefined) seekPlayerTime(event.data.time);
          setMusicState({ playing: false });
          setTimeout(() => { ignoreSyncRef.current = false; }, 300);
          break;
        }

        case "seek": {
          ignoreSyncRef.current = true;
          if (event.data.time !== undefined) seekPlayerTime(event.data.time);
          setTimeout(() => { ignoreSyncRef.current = false; }, 300);
          break;
        }

        case "sync_state": {
          const newState: Partial<typeof musicState> = {
            hostId: event.data.hostId || event.fromId || null,
          };

          if (!isHost) {
            if (event.data.url && musicState.url !== event.data.url) {
              newState.url = event.data.url;
              newState.isLocalFile = event.data.isLocalFile || false;
            }
            
            if (event.data.isLocalFile) {
              newState.time = event.data.time || 0;
              newState.duration = event.data.duration || 0;
              newState.playing = event.data.playing || false;
            } else if (event.data.time !== undefined) {
              const myTime = getPlayerTime();
              const drift = Math.abs(myTime - event.data.time);
              if (drift > 2) seekPlayerTime(event.data.time);

              if (event.data.playing !== musicState.playing) {
                if (event.data.playing && audioRef.current) {
                  audioRef.current.play().catch(e => {
                    console.warn("Autoplay blocked", e);
                    window.dispatchEvent(new CustomEvent("audio_blocked"));
                  });
                } else if (!event.data.playing && audioRef.current) {
                  audioRef.current.pause();
                }
                newState.playing = event.data.playing;
              }
              // Also update the store's current time to keep UI in sync
              newState.time = event.data.time;
              if (event.data.duration) newState.duration = event.data.duration;
            }
          }
          setMusicState(newState);
          break;
        }

        case "close": {
          if (musicState.url.startsWith("blob:")) URL.revokeObjectURL(musicState.url);
          setMusicState({
            url: "",
            isLocalFile: false,
            playing: false,
            time: 0,
            duration: 0,
            hostId: null
          });
          onStopLocalStream?.();
          break;
        }

        case "request_sync": {
          if (isHost) {
            activitySync.broadcast("music", "sync_state", {
              url: musicState.url,
              time: getPlayerTime(),
              playing: musicState.playing,
              duration: getPlayerDuration(),
              hostId: participant?.id,
              isLocalFile: musicState.isLocalFile,
            });
          }
          break;
        }
      }
    });

    return unsub;
  }, [activitySync, isHost, musicState, participant?.id, setMusicState, onStopLocalStream]);

  // ---- Smooth time interpolation for local files on participant side ----
  useEffect(() => {
    if (isHost || !musicState.isLocalFile || !musicState.playing) return;

    const interval = setInterval(() => {
      const state = useRoomStore.getState().musicState;
      if (state.playing && state.time < state.duration) {
        setMusicState({ time: state.time + 0.1 });
      }
    }, 100);

    return () => clearInterval(interval);
  }, [isHost, musicState.isLocalFile, musicState.playing, setMusicState]);

  // ---- Sync player playing state (YouTube handle or native audio) ----
  useEffect(() => {
    if (youtubeId) {
      ytHandleRef.current?.setPlaying(musicState.playing);
      return;
    }
    if (!audioRef.current) return;

    if (musicState.playing && audioRef.current.paused) {
      audioRef.current.play().catch(e => {
        console.warn("Autoplay blocked", e);
        window.dispatchEvent(new CustomEvent("audio_blocked"));
      });
    } else if (!musicState.playing && !audioRef.current.paused) {
      audioRef.current.pause();
    }
  }, [musicState.playing, musicState.url, youtubeId]);

  // ---- Handle remote or UI seek commands ----
  useEffect(() => {
    if (musicState.seekTo !== null && musicState.seekTo !== undefined) {
      seekPlayerTime(musicState.seekTo);
      // Immediately reset seekTo so we don't continuously seek
      setMusicState({ seekTo: null });
    }
  }, [musicState.seekTo, setMusicState]);

  // Request sync on mount if not host
  useEffect(() => {
    if (!isHost && activitySync) {
      setTimeout(() => {
        activitySync.broadcast("music", "request_sync", {});
      }, 500);
    }
  }, [isHost, activitySync]);

  return (
    <div style={{ display: "none" }}>
      {youtubeId ? (
        <YouTubePlayer
          url={`https://www.youtube.com/watch?v=${youtubeId}`}
          hidden
          onHandle={(h) => {
            ytHandleRef.current = h;
          }}
        />
      ) : isDirectAudio && (!musicState.isLocalFile || isHost) ? (
        <audio
          ref={audioRef}
          src={musicState.url}
          autoPlay={musicState.playing}
          onTimeUpdate={(e) => {
            if (!ignoreSyncRef.current) {
              setMusicState({ time: (e.target as HTMLAudioElement).currentTime });
            }
          }}
          onLoadedMetadata={(e) => {
            setMusicState({ duration: (e.target as HTMLAudioElement).duration });
          }}
        />
      ) : null}
    </div>
  );
}
