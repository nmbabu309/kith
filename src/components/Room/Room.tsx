import { useEffect, useRef, useCallback, useState } from "react";
import type { ActivityType, ScreenShareOptions } from "@/types";
import { useRoomStore } from "@/stores/roomStore";
import Sidebar from "@/components/Sidebar/Sidebar";
import ParticipantGrid from "@/components/ParticipantGrid/ParticipantGrid";
import ActivityBar from "@/components/ActivityBar/ActivityBar";
import WatchActivity from "@/components/Activities/WatchActivity";
import MusicActivity from "@/components/Activities/MusicActivity";
import WhiteboardActivity from "@/components/Activities/WhiteboardActivity";
import CodeActivity from "@/components/Activities/CodeActivity";
import GlobalMusicPlayer from "@/components/Room/GlobalMusicPlayer";
import FloatingScreenShare from "./FloatingScreenShare";
import ScreenShareControls from "./ScreenShareControls";
import {
  Mic,
  MicOff,
  Video,
  VideoOff,
  MonitorUp,
  Users,
  MessageSquare,
  Copy,
  Check,
  Paperclip,
  Download,
  LogOut
} from "lucide-react";
import InlineDevicePicker from "@/components/Room/InlineDevicePicker";
import { SupabaseSignalingService } from "@/services/signaling/SupabaseSignalingService";
import { getAccessToken, getSupabaseClient } from "@/lib/supabase";
import {
  createRoom as createRoomSvc,
  joinRoom as joinRoomSvc,
  leaveRoom as leaveRoomSvc,
  fetchRoom,
  touchPresence,
  cleanupStaleParticipants,
} from "@/services/roomService";
import { WebRTCManager } from "@/services/webrtc/WebRTCManager";
import {
  loadSavedScreenShareOptions,
  saveScreenShareOptions,
} from "@/services/webrtc/screenShareConfig";
import { ActivitySyncService } from "@/services/activities/ActivitySyncService";
import { useMedia } from "@/hooks/useMedia";

export interface TransferFile {
  id: string;
  name: string;
  size: number;
  received: number;
  blob: Blob;
  senderId: string;
  objectUrl?: string; // set when complete
}

// ============================================
// P2P file transfer helpers
// ============================================

const FILE_ID_LEN = 8;
const FILE_CHUNK_SIZE = 64 * 1024;

/** Normalize a file id to exactly FILE_ID_LEN chars (used as binary header). */
function normalizeFileId(id: string): string {
  return id.padEnd(FILE_ID_LEN, "0").slice(0, FILE_ID_LEN);
}

/** Prepend the file id to a chunk so concurrent transfers never interleave. */
function frameChunk(fileId: string, chunk: ArrayBuffer): ArrayBuffer {
  const header = new TextEncoder().encode(fileId);
  const out = new Uint8Array(FILE_ID_LEN + chunk.byteLength);
  out.set(header, 0);
  out.set(new Uint8Array(chunk), FILE_ID_LEN);
  return out.buffer;
}

function unframeChunk(buf: ArrayBuffer): { fileId: string; payload: ArrayBuffer } | null {
  if (buf.byteLength <= FILE_ID_LEN) return null;
  const bytes = new Uint8Array(buf);
  const fileId = new TextDecoder().decode(bytes.slice(0, FILE_ID_LEN));
  return { fileId, payload: bytes.slice(FILE_ID_LEN).buffer };
}

// ============================================
// Main Room Component
// ============================================

export default function Room() {
  const {
    room,
    participant,
    isInRoom,
    currentActivity,
    isMuted,
    isVideoOn,
    isScreenSharing,
    chatMessages,
    setRoom,
    setActivity,
    addChatMessage,
    reset,
  } = useRoomStore();

  const [showChat, setShowChat] = useState(false);
  const [remoteStreams, setRemoteStreams] = useState<Map<string, MediaStream>>(
    new Map()
  );
  // Screen shares live in their own map so they never clobber camera video
  const [screenStreams, setScreenStreams] = useState<Map<string, MediaStream>>(
    new Map()
  );
  const [fileTransfers, setFileTransfers] = useState<Map<string, TransferFile>>(new Map());
  const [copiedId, setCopiedId] = useState(false);
  const [audioInputId, setAudioInputId] = useState<string>("");
  const [audioOutputId, setAudioOutputId] = useState<string>("");
  const [videoInputId, setVideoInputId] = useState<string>("");
  const [screenOptions, setScreenOptions] = useState<ScreenShareOptions>(() =>
    loadSavedScreenShareOptions()
  );

  const signalingRef = useRef<SupabaseSignalingService | null>(null);
  const webrtcRef = useRef<WebRTCManager | null>(null);
  const activitySyncRef = useRef<ActivitySyncService | null>(null);
  // Peers whose "main" stream already carries camera video
  const mainVideoPeersRef = useRef<Set<string>>(new Set());

  const {
    localStreamRef,
    screenStreamRef,
    initAudio,
    toggleMute,
    toggleVideo,
    toggleScreenShare,
    updateScreenShareQuality,
    cleanup: cleanupMedia,
  } = useMedia();

  // ---- Supabase: listen for participant changes ----
  useEffect(() => {
    if (!room?.id) return;
    const supabase = getSupabaseClient();
    const roomId = room.id;

    const channel = supabase
      .channel(`room-participants:${roomId}`)
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "participants",
          filter: `room_id=eq.${roomId}`,
        },
        async () => {
          const updated = await fetchRoom(roomId);
          if (updated) {
            const store = useRoomStore.getState();
            if (store.participant) {
              store.setRoom(updated, store.participant);
            }

            // Connect to any new peers
            if (webrtcRef.current && updated.participants) {
              const myId = store.participant?.id;
              for (const p of updated.participants) {
                if (p.id !== myId) {
                  webrtcRef.current.addExistingPeers([p.id]);
                }
              }
            }
          }
        }
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [room?.id]);

  // ---- Initialize signaling + WebRTC when in room ----
  useEffect(() => {
    if (!isInRoom || !participant || !room) return;

    const signaling = new SupabaseSignalingService(participant.id);
    signalingRef.current = signaling;

    const activitySync = new ActivitySyncService(signaling);
    activitySyncRef.current = activitySync;

    const manager = new WebRTCManager(signaling);
    webrtcRef.current = manager;

    manager.setCallbacks({
      onRemoteStream: (peerId, stream, kind) => {
        // Correction for the rare "screen arrived first" case: a mic-less
        // peer who shares their screen before ever sending camera video.
        if (
          kind === "main" &&
          !stream.getAudioTracks().length &&
          !mainVideoPeersRef.current.has(peerId) &&
          useRoomStore.getState().room?.participants.find((p) => p.id === peerId)?.isScreenSharing
        ) {
          kind = "screen";
        }
        if (kind === "main" && stream.getVideoTracks().length > 0) {
          mainVideoPeersRef.current.add(peerId);
        }
        const setState = kind === "screen" ? setScreenStreams : setRemoteStreams;
        setState((prev) => {
          const next = new Map(prev);
          next.set(peerId, stream);
          return next;
        });
      },
      onPeerDisconnected: (peerId) => {
        mainVideoPeersRef.current.delete(peerId);
        setRemoteStreams((prev) => {
          const next = new Map(prev);
          next.delete(peerId);
          return next;
        });
        setScreenStreams((prev) => {
          const next = new Map(prev);
          next.delete(peerId);
          return next;
        });
      },
      onDataMessage: (peerId, data) => {
        if (typeof data === "string") {
          try {
            const msg = JSON.parse(data);
            if (msg.type === "file_start") {
              setFileTransfers((prev) => {
                const next = new Map(prev);
                next.set(msg.id, {
                  id: msg.id,
                  name: msg.name,
                  size: msg.size,
                  received: 0,
                  blob: new Blob(),
                  senderId: peerId,
                });
                return next;
              });
            } else if (msg.type === "file_done") {
              setFileTransfers((prev) => {
                const tf = prev.get(msg.id);
                if (tf) {
                  const url = URL.createObjectURL(tf.blob);
                  const next = new Map(prev);
                  next.set(msg.id, { ...tf, objectUrl: url });

                  // Auto-add chat message
                  const store = useRoomStore.getState();
                  const sender = store.room?.participants.find(p => p.id === peerId);
                  store.addChatMessage({
                    fromId: peerId,
                    fromName: sender?.displayName || "Someone",
                    text: `Shared a file: ${tf.name}`,
                    timestamp: Date.now(),
                    fileUrl: url,
                    fileName: tf.name,
                    fileSize: tf.size,
                  });
                  return next;
                }
                return prev;
              });
            } else if (msg.type === "tldraw_sync") {
              window.dispatchEvent(new CustomEvent("receive_tldraw", { detail: { changes: msg.changes } }));
            } else if (msg.type === "tldraw_request_sync") {
              window.dispatchEvent(new CustomEvent("receive_tldraw_request_sync", { detail: { fromId: peerId } }));
            } else if (msg.type === "tldraw_full_sync") {
              window.dispatchEvent(new CustomEvent("receive_tldraw_full_sync", { detail: { snapshot: msg.snapshot } }));
            } else if (msg.type === "code_sync") {
              window.dispatchEvent(new CustomEvent("receive_code", { detail: { update: msg.update } }));
            } else if (msg.type === "code_request_sync") {
              window.dispatchEvent(new CustomEvent("request_code_sync", { detail: { fromId: peerId } }));
            }
          } catch (e) {
            console.error("Failed to parse data message", e);
          }
        } else if (data instanceof ArrayBuffer) {
          const framed = unframeChunk(data);
          if (!framed) return;
          setFileTransfers((prev) => {
            const tf = prev.get(framed.fileId);
            // Unknown id or already-finished transfer: ignore the chunk
            if (!tf || tf.objectUrl) return prev;
            const next = new Map(prev);
            const updated: TransferFile = {
              ...tf,
              blob: new Blob([tf.blob, framed.payload]),
              received: tf.received + framed.payload.byteLength,
            };
            next.set(framed.fileId, updated);
            return next;
          });
        }
      }
    });

    manager.setupSignalingHandlers();

    // Handle incoming chat messages and presence
    signaling.onMessage((msg: any) => {
      if (msg.type === "chat_message") {
        addChatMessage({
          fromId: msg.fromId,
          fromName: msg.fromName,
          text: msg.text,
          timestamp: msg.timestamp,
        });
      } else if (msg.type === "participant_left") {
        useRoomStore.getState().removeParticipant(msg.participantId);
      }
    });

    const handleBroadcastTldraw = (e: any) => {
      if (webrtcRef.current) {
        webrtcRef.current.broadcastData(JSON.stringify({
          type: "tldraw_sync",
          changes: e.detail.changes
        }));
      }
    };
    window.addEventListener("broadcast_tldraw", handleBroadcastTldraw);

    const handleBroadcastTldrawRequestSync = () => {
      if (webrtcRef.current) {
        webrtcRef.current.broadcastData(JSON.stringify({
          type: "tldraw_request_sync"
        }));
      }
    };
    window.addEventListener("broadcast_tldraw_request_sync", handleBroadcastTldrawRequestSync);

    const handleBroadcastTldrawFullSync = (e: any) => {
      if (webrtcRef.current) {
        webrtcRef.current.broadcastData(JSON.stringify({
          type: "tldraw_full_sync",
          snapshot: e.detail.snapshot
        }));
      }
    };
    window.addEventListener("broadcast_tldraw_full_sync", handleBroadcastTldrawFullSync);

    const handleBroadcastCode = (e: any) => {
      if (webrtcRef.current) {
        webrtcRef.current.broadcastData(JSON.stringify({
          type: "code_sync",
          update: e.detail.update
        }));
      }
    };
    window.addEventListener("broadcast_code", handleBroadcastCode);

    const handleBroadcastCodeRequest = () => {
      if (webrtcRef.current) {
        webrtcRef.current.broadcastData(JSON.stringify({
          type: "code_request_sync"
        }));
      }
    };
    window.addEventListener("broadcast_request_code_sync", handleBroadcastCodeRequest);

    // Get mic stream FIRST so it's ready when peer connections form
    const initAndJoin = async () => {
      const stream = await initAudio();
      if (stream) {
        manager.setLocalStream(stream);
      }

      // Now join — when other peers respond, our audio track is already set
      await manager.joinRoom(room.id, participant.id, participant.displayName);
    };

    initAndJoin();

    return () => {
      window.removeEventListener("broadcast_tldraw", handleBroadcastTldraw);
      window.removeEventListener("broadcast_tldraw_request_sync", handleBroadcastTldrawRequestSync);
      window.removeEventListener("broadcast_tldraw_full_sync", handleBroadcastTldrawFullSync);
      window.removeEventListener("broadcast_code", handleBroadcastCode);
      activitySync.destroy();
      activitySyncRef.current = null;
      manager.disconnect();
      webrtcRef.current = null;
      signalingRef.current = null;
      mainVideoPeersRef.current.clear();
      setRemoteStreams(new Map());
      setScreenStreams(new Map());
    };
  }, [isInRoom, participant?.id]);

  // ---- Clean up participant row on tab close / HMR reload ----
  useEffect(() => {
    if (!isInRoom || !participant) return;

    const participantId = participant.id;
    let cachedAccessToken: string | null = null;
    getAccessToken().then((t) => {
      cachedAccessToken = t;
    }).catch(() => {});

    const handleBeforeUnload = () => {
      // Use sendBeacon-style keepalive fetch for reliable cleanup on tab close.
      // Credentials may live in .env OR in localStorage (setup screen) — check both.
      const supabaseUrl =
        import.meta.env.VITE_SUPABASE_URL || localStorage.getItem("kith-supabase-url");
      const supabaseKey =
        import.meta.env.VITE_SUPABASE_ANON_KEY || localStorage.getItem("kith-supabase-key");
      const bearer = cachedAccessToken || supabaseKey;
      if (supabaseUrl && supabaseKey && bearer && participantId) {
        const url = `${supabaseUrl}/rest/v1/participants?id=eq.${participantId}`;
        // sendBeacon doesn't support DELETE, so we use fetch with keepalive
        fetch(url, {
          method: "DELETE",
          headers: {
            "apikey": supabaseKey,
            "Authorization": `Bearer ${bearer}`,
            "Content-Type": "application/json",
          },
          keepalive: true,
        }).catch(() => {});
      }
    };

    window.addEventListener("beforeunload", handleBeforeUnload);

    return () => {
      window.removeEventListener("beforeunload", handleBeforeUnload);
      // Also clean up on HMR unmount / component unmount
      leaveRoomSvc(participantId).catch(() => {});
    };
  }, [isInRoom, participant?.id]);

  // ---- Presence heartbeat + ghost sweep ----
  // Every client refreshes its row once a minute. If any peer row hasn't
  // refreshed in >3 minutes (crash, sleep, lost tab), ask the server RPC to
  // sweep stale rows for this room so the participant list self-heals.
  useEffect(() => {
    if (!isInRoom || !participant || !room?.id) return;
    const myId = participant.id;
    const roomId = room.id;
    const GHOST_AFTER_MS = 3 * 60 * 1000;

    const sweepGhosts = () => {
      const store = useRoomStore.getState();
      const current = store.room?.participants || [];
      const hasStale = current.some(
        (p) => p.id !== myId && Date.now() - p.joinedAt > GHOST_AFTER_MS
      );
      if (hasStale) {
        cleanupStaleParticipants(roomId).catch(() => {});
      }
    };

    touchPresence(myId).catch(() => {});
    sweepGhosts();

    const interval = setInterval(() => {
      touchPresence(myId).catch(() => {});
      sweepGhosts();
    }, 60_000);

    return () => clearInterval(interval);
  }, [isInRoom, participant?.id, room?.id]);

  // ---- Sync local stream with WebRTC when it changes ----
  useEffect(() => {
    if (webrtcRef.current && localStreamRef.current) {
      webrtcRef.current.setLocalStream(localStreamRef.current);
    }
  }, [isMuted, isVideoOn]);

  // ---- Sync screen stream with WebRTC ----
  useEffect(() => {
    if (webrtcRef.current) {
      webrtcRef.current.setScreenStream(screenStreamRef.current, screenOptions);
    }
  }, [isScreenSharing]);

  // ---- Deep link join ----
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const roomId = params.get("room");
    if (!roomId) return;

    (async () => {
      const savedName =
        localStorage.getItem("kith-display-name") || "Anonymous";
      try {
        const result = await joinRoomSvc(roomId, savedName);
        setRoom(result.room, result.participant);
        window.history.replaceState({}, "", window.location.pathname);
      } catch (err: any) {
        console.error("[Room] Deep link join failed:", err);
      }
    })();
  }, []);

  // ---- Controls ----

  const handleToggleMute = useCallback(async () => {
    const stream = await toggleMute(audioInputId);
    if (stream && webrtcRef.current) {
      webrtcRef.current.setLocalStream(stream);
    }
    signalingRef.current?.send({
      type: "update_participant",
      isMuted: !isMuted,
    });
  }, [toggleMute, isMuted, audioInputId]);

  const handleToggleVideo = useCallback(async () => {
    const stream = await toggleVideo(videoInputId);
    if (stream && webrtcRef.current) {
      webrtcRef.current.setLocalStream(stream);
    }
    signalingRef.current?.send({
      type: "update_participant",
      isVideoOn: !isVideoOn,
    });
  }, [toggleVideo, isVideoOn, videoInputId]);

  const handleToggleScreenShare = useCallback(async () => {
    const stream = await toggleScreenShare(screenOptions);
    if (webrtcRef.current) {
      webrtcRef.current.setScreenStream(stream, screenOptions);
    }
    signalingRef.current?.send({
      type: "update_participant",
      isScreenSharing: !isScreenSharing,
    });
  }, [toggleScreenShare, isScreenSharing, screenOptions]);

  const handleScreenOptionsChange = useCallback(
    async (next: ScreenShareOptions) => {
      setScreenOptions(next);
      saveScreenShareOptions(next);
      if (isScreenSharing) {
        await updateScreenShareQuality(next);
        webrtcRef.current?.setScreenShareOptions(next);
      }
    },
    [isScreenSharing, updateScreenShareQuality]
  );

  const handleSendChat = () => {
    const input = document.getElementById("chat-input") as HTMLInputElement;
    if (input && input.value.trim() && signalingRef.current) {
      const text = input.value.trim();
      signalingRef.current.send({
        type: "chat_message",
        fromId: participant?.id,
        fromName: participant?.displayName,
        text,
        timestamp: Date.now(),
      });
      addChatMessage({
        fromId: participant?.id || "",
        fromName: participant?.displayName || "",
        text,
        timestamp: Date.now(),
      });
      input.value = "";
    }
  };

  const sendFileOverWebRTC = async (file: File) => {
    const manager = webrtcRef.current;
    if (!manager || !participant) return;

    const fileId = normalizeFileId(Math.random().toString(36).substring(2, 9));

    // 1. Announce the transfer
    manager.broadcastData(JSON.stringify({
      type: "file_start",
      id: fileId,
      name: file.name,
      size: file.size,
    }));

    // Local echo in chat
    const url = URL.createObjectURL(file);
    addChatMessage({
      fromId: participant.id,
      fromName: participant.displayName,
      text: `Shared a file: ${file.name}`,
      timestamp: Date.now(),
      fileUrl: url,
      fileName: file.name,
      fileSize: file.size,
    });

    // 2. Stream chunks, pausing when data channels are saturated so we
    //    never blow past the browser's internal send buffer.
    let offset = 0;
    try {
      while (offset < file.size) {
        await manager.waitForDrain();
        const slice = file.slice(offset, offset + FILE_CHUNK_SIZE);
        const buffer = await slice.arrayBuffer();
        manager.broadcastData(frameChunk(fileId, buffer));
        offset += buffer.byteLength;
      }
      await manager.waitForDrain();
      manager.broadcastData(JSON.stringify({ type: "file_done", id: fileId }));
    } catch (err) {
      console.error("[Room] File transfer failed:", err);
    }
  };

  useEffect(() => {
    const handleSendFileP2P = (e: any) => {
      if (e.detail?.file) {
        sendFileOverWebRTC(e.detail.file);
      }
    };
    window.addEventListener("send_file_p2p", handleSendFileP2P);
    return () => window.removeEventListener("send_file_p2p", handleSendFileP2P);
  }, [participant]);

  const handleFileSend = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    // Reset input
    e.target.value = "";
    sendFileOverWebRTC(file);

  };

  const formatBytes = (bytes: number) => {
    if (bytes < 1024) return bytes + " B";
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + " KB";
    return (bytes / (1024 * 1024)).toFixed(1) + " MB";
  };

  const handleLeave = useCallback(async () => {
    if (participant) {
      await leaveRoomSvc(participant.id);
    }
    webrtcRef.current?.disconnect();
    webrtcRef.current = null;
    signalingRef.current = null;
    cleanupMedia();
    reset();
  }, [participant, cleanupMedia, reset]);

  const handleCopyRoomId = useCallback(() => {
    if (room?.id) {
      navigator.clipboard.writeText(room.id);
      setCopiedId(true);
      setTimeout(() => setCopiedId(false), 2000);
    }
  }, [room?.id]);

  const handleActivityChange = useCallback(
    (activity: ActivityType) => {
      setActivity(activity);
    },
    [setActivity]
  );

  const [audioBlocked, setAudioBlocked] = useState(false);

  // ---- Handle Audio Blocked ----
  useEffect(() => {
    const handleAudioBlocked = () => {
      setAudioBlocked(true);
    };
    window.addEventListener("audio_blocked", handleAudioBlocked);
    return () => {
      window.removeEventListener("audio_blocked", handleAudioBlocked);
    };
  }, []);

  const handleEnableAudio = () => {
    document.querySelectorAll("audio, video").forEach(el => {
      (el as any).play().catch(() => {});
    });
    setAudioBlocked(false);
  };

  // ---- Not in room: show landing page ----
  if (!isInRoom) {
    return <LandingPage />;
  }

  const otherParticipants =
    room?.participants.filter((p) => p.id !== participant?.id) || [];

  // Screen streams are classified at the WebRTC layer now — a stream in
  // this map IS a screen share, no presence-flag guesswork needed.
  const screenShares = Array.from(screenStreams.entries())
    .filter(([id]) => otherParticipants.some((p) => p.id === id))
    .map(([id, stream]) => ({
      id,
      name: room?.participants.find((p) => p.id === id)?.displayName || "Someone",
      stream,
    }));

  return (
    <div className="room">
      <GlobalMusicPlayer 
        activitySync={activitySyncRef.current} 
        onStartLocalStream={(stream) => {
          if (webrtcRef.current) webrtcRef.current.setLocalStream(stream);
        }}
        onStopLocalStream={() => {
          if (webrtcRef.current && localStreamRef.current) {
            webrtcRef.current.setLocalStream(localStreamRef.current);
          }
        }}
      />
      {audioBlocked && (
        <div 
          className="audio-blocked-overlay" 
          onClick={handleEnableAudio}
          style={{
            position: "fixed",
            top: 0, left: 0, right: 0, bottom: 0,
            backgroundColor: "rgba(0,0,0,0.8)",
            zIndex: 9999,
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            justifyContent: "center",
            cursor: "pointer"
          }}
        >
          <div style={{
            background: "var(--bg-secondary)",
            padding: "24px 32px",
            borderRadius: "12px",
            textAlign: "center",
            border: "1px solid var(--border-color)",
            boxShadow: "0 10px 40px rgba(0,0,0,0.5)"
          }}>
            <h3 style={{ margin: "0 0 12px 0", color: "var(--text-primary)" }}>Browser Blocked Autoplay</h3>
            <p style={{ margin: "0 0 24px 0", color: "var(--text-secondary)" }}>
              Please click anywhere to enable audio and media playback for this room.
            </p>
            <button className="primary-btn" onClick={handleEnableAudio}>
              Enable Audio
            </button>
          </div>
        </div>
      )}

      <Sidebar
        currentActivity={currentActivity}
        onActivityChange={handleActivityChange}
        activitySync={activitySyncRef.current}
      />

      <main className="room-main">
        <div className="room-header">
          <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
            <h2>{room?.name || "Room"}</h2>
            <div
              className="room-id-badge"
              onClick={handleCopyRoomId}
              title="Click to copy Room ID"
            >
              <span>ID: {room?.id?.slice(0, 8)}...</span>
              {copiedId ? <Check size={14} /> : <Copy size={14} />}
            </div>
          </div>
          <div className="room-header-actions">
            <span className="participant-count">
              <Users size={14} />
              {room?.participants.length || 0}
            </span>
            <button
              className={`chat-toggle ${showChat ? "active" : ""}`}
              onClick={() => setShowChat(!showChat)}
              title="Chat"
            >
              <MessageSquare size={16} />
            </button>
          </div>
        </div>

        <div className="room-content">
          <ParticipantGrid
            participants={room?.participants || []}
            localParticipant={participant ?? undefined}
            localStream={localStreamRef.current}
            remoteStreams={remoteStreams}
          />

          {currentActivity === "watch" && <WatchActivity activitySync={activitySyncRef.current} />}
          {currentActivity === "music" && (
            <MusicActivity 
              activitySync={activitySyncRef.current}
              onStartLocalStream={(stream) => webrtcRef.current?.setAuxAudioStream(stream)}
              onStopLocalStream={() => webrtcRef.current?.setAuxAudioStream(null)}
            />
          )}
          {currentActivity === "whiteboard" && <WhiteboardActivity />}
          {currentActivity === "code" && <CodeActivity />}

          {showChat && (
            <div className="chat-panel">
              <div className="chat-panel-header">Chat</div>
              <div className="chat-messages">
                {chatMessages.length === 0 && (
                  <p
                    style={{
                      color: "var(--text-tertiary)",
                      fontSize: 13,
                    }}
                  >
                    No messages yet. Say hello!
                  </p>
                )}
                {chatMessages.map((msg, i) => (
                  <div key={i} className="chat-message">
                    <span className="chat-message-author">
                      {msg.fromName}
                    </span>
                    <span className="chat-message-text">{msg.text}</span>
                    {msg.fileUrl && (
                      <a href={msg.fileUrl} download={msg.fileName} className="chat-file-attachment">
                        <Download size={14} />
                        <span>{msg.fileName}</span>
                        <span className="chat-file-size">{formatBytes(msg.fileSize || 0)}</span>
                      </a>
                    )}
                  </div>
                ))}
                
                {/* Render active incoming file transfers */}
                {Array.from(fileTransfers.values()).filter(tf => !tf.objectUrl).map(tf => (
                  <div key={tf.id} className="chat-file-transfer">
                    <div className="transfer-info">
                      <span>Receiving: {tf.name}</span>
                      <span>{Math.round((tf.received / tf.size) * 100)}%</span>
                    </div>
                    <div className="transfer-progress-bar">
                      <div className="transfer-progress-fill" style={{ width: `${(tf.received / tf.size) * 100}%` }} />
                    </div>
                  </div>
                ))}
              </div>
              <div className="chat-input-area">
                <input
                  type="file"
                  id="chat-file-upload"
                  style={{ display: "none" }}
                  onChange={handleFileSend}
                />
                <label htmlFor="chat-file-upload" className="chat-attach-btn" title="Send a file (P2P)">
                  <Paperclip size={18} />
                </label>
                <input
                  id="chat-input"
                  onKeyDown={(e) =>
                    e.key === "Enter" && handleSendChat()
                  }
                  placeholder="Type a message..."
                />
                <button
                  className="chat-send-btn"
                  onClick={handleSendChat}
                >
                  Send
                </button>
              </div>
            </div>
          )}

          <FloatingScreenShare shares={screenShares} />
        </div>
      </main>

      <ActivityBar
        currentActivity={currentActivity}
        onActivityChange={handleActivityChange}
      />

      <div className="bottom-bar">
        <InlineDevicePicker
          currentAudioInput={audioInputId}
          currentAudioOutput={audioOutputId}
          onAudioInputChange={async (deviceId) => {
            setAudioInputId(deviceId);
            try {
              const stream = await navigator.mediaDevices.getUserMedia({
                audio: { deviceId: { exact: deviceId } },
              });
              localStreamRef.current = stream;
              webrtcRef.current?.setLocalStream(stream);
            } catch (err) {
              console.error("Failed to switch mic:", err);
            }
          }}
          onAudioOutputChange={async (deviceId) => {
            setAudioOutputId(deviceId);
            document.querySelectorAll("audio").forEach((el: any) => {
              if (el.setSinkId) {
                el.setSinkId(deviceId).catch(() => {});
              }
            });
          }}
        />
        <div className="bottom-bar-controls">
          <button
            className={`control-btn ${isMuted ? "active" : ""}`}
            onClick={handleToggleMute}
          >
            {isMuted ? <MicOff size={20} /> : <Mic size={20} />}
            <span>{isMuted ? "Unmute" : "Mute"}</span>
          </button>
          <button
            className={`control-btn ${isVideoOn ? "" : "active"}`}
            onClick={handleToggleVideo}
          >
            {isVideoOn ? <Video size={20} /> : <VideoOff size={20} />}
            <span>{isVideoOn ? "Camera On" : "Camera Off"}</span>
          </button>
          <ScreenShareControls
            isScreenSharing={isScreenSharing}
            options={screenOptions}
            onOptionsChange={handleScreenOptionsChange}
            onToggleShare={handleToggleScreenShare}
          />
          <button className="control-btn leave-btn" onClick={handleLeave}>
            <LogOut size={20} />
            <span>Leave Room</span>
          </button>
        </div>
      </div>
    </div>
  );
}

// ============================================
// Landing Page
// ============================================

function LandingPage() {
  const [mode, setMode] = useState<"choose" | "create" | "join" | "created">(
    "choose"
  );
  const [roomName, setRoomName] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [joinRoomId, setJoinRoomId] = useState("");
  const [createdRoomId, setCreatedRoomId] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  const { setRoom } = useRoomStore();

  const handleCreate = async () => {
    if (!displayName.trim()) {
      setError("Please enter your name");
      return;
    }
    setLoading(true);
    setError("");
    localStorage.setItem("kith-display-name", displayName.trim());
    const name = roomName.trim() || "Untitled Room";

    try {
      const result = await createRoomSvc(name, displayName.trim());
      setCreatedRoomId(result.room.id);
      // Store room + participant in global state but don't navigate yet
      // We show the "created" screen first so user can copy the ID
      setLoading(false);
      setMode("created");
    } catch (err: any) {
      setError(err?.message ?? "Failed to create room");
      setLoading(false);
    }
  };

  const handleContinueToRoom = async () => {
    try {
      const result = await joinRoomSvc(createdRoomId, displayName.trim());
      setRoom(result.room, result.participant);
    } catch {
      // If joining fails, try setting room directly from creation
      window.location.href = `/?room=${createdRoomId}`;
    }
  };

  const handleJoin = async () => {
    if (!displayName.trim()) {
      setError("Please enter your name");
      return;
    }
    if (!joinRoomId.trim()) {
      setError("Please enter a room code");
      return;
    }
    setLoading(true);
    setError("");
    localStorage.setItem("kith-display-name", displayName.trim());

    try {
      const result = await joinRoomSvc(
        joinRoomId.trim(),
        displayName.trim()
      );
      setRoom(result.room, result.participant);
    } catch (err: any) {
      setError(err?.message ?? "Failed to join room");
      setLoading(false);
    }
  };

  return (
    <div className="landing">
      <div className="landing-card">
        <div className="landing-logo">
          <h1>Kith</h1>
          <p>A persistent digital room for people to feel together.</p>
        </div>

        {mode === "choose" && (
          <div className="landing-options">
            <button
              className="landing-btn primary"
              onClick={() => setMode("create")}
              disabled={loading}
            >
              Create a Room
            </button>
            <button
              className="landing-btn secondary"
              onClick={() => setMode("join")}
              disabled={loading}
            >
              Join with Code
            </button>
          </div>
        )}

        {mode === "create" && (
          <div className="landing-form">
            <input
              type="text"
              placeholder="Your name"
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              maxLength={30}
              autoFocus
              onKeyDown={(e) => e.key === "Enter" && handleCreate()}
            />
            <input
              type="text"
              placeholder="Room name (optional)"
              value={roomName}
              onChange={(e) => setRoomName(e.target.value)}
              maxLength={50}
              onKeyDown={(e) => e.key === "Enter" && handleCreate()}
            />
            {error && <p className="error">{error}</p>}
            <div className="landing-actions">
              <button
                className="landing-btn secondary"
                onClick={() => {
                  setMode("choose");
                  setError("");
                }}
                disabled={loading}
              >
                Back
              </button>
              <button
                className="landing-btn primary"
                onClick={handleCreate}
                disabled={loading}
              >
                {loading ? "Creating..." : "Create Room"}
              </button>
            </div>
          </div>
        )}

        {mode === "created" && (
          <div className="landing-form">
            <h3
              style={{
                textAlign: "center",
                marginBottom: 10,
                color: "var(--text-primary)",
              }}
            >
              Room Created!
            </h3>
            <p
              style={{
                textAlign: "center",
                color: "var(--text-secondary)",
                fontSize: 14,
              }}
            >
              Share this Room ID with others so they can join you.
            </p>
            <div className="created-room-id">
              <code>{createdRoomId}</code>
              <button
                className="landing-btn secondary copy-room-btn"
                onClick={() => {
                  navigator.clipboard.writeText(createdRoomId);
                }}
              >
                Copy
              </button>
            </div>
            <button
              className="landing-btn primary"
              onClick={handleContinueToRoom}
            >
              Continue to Room
            </button>
          </div>
        )}

        {mode === "join" && (
          <div className="landing-form">
            <input
              type="text"
              placeholder="Your name"
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              maxLength={30}
              autoFocus
              onKeyDown={(e) => e.key === "Enter" && handleJoin()}
            />
            <input
              type="text"
              placeholder="Room code"
              value={joinRoomId}
              onChange={(e) => setJoinRoomId(e.target.value)}
              maxLength={50}
              onKeyDown={(e) => e.key === "Enter" && handleJoin()}
            />
            {error && <p className="error">{error}</p>}
            <div className="landing-actions">
              <button
                className="landing-btn secondary"
                onClick={() => {
                  setMode("choose");
                  setError("");
                }}
                disabled={loading}
              >
                Back
              </button>
              <button
                className="landing-btn primary"
                onClick={handleJoin}
                disabled={loading}
              >
                {loading ? "Joining..." : "Join Room"}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
