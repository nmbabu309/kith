import { Suspense, lazy, useEffect, useRef, useCallback, useState } from "react";
import type { ActivityType, ScreenShareOptions } from "@/types";
import { useRoomStore } from "@/stores/roomStore";
import Sidebar from "@/components/Sidebar/Sidebar";
import ParticipantGrid from "@/components/ParticipantGrid/ParticipantGrid";
import GlobalMusicPlayer from "@/components/Room/GlobalMusicPlayer";

const WatchActivity = lazy(() => import("@/components/Activities/WatchActivity"));
const MusicActivity = lazy(() => import("@/components/Activities/MusicActivity"));
const WhiteboardActivity = lazy(() => import("@/components/Activities/WhiteboardActivity"));
const CodeActivity = lazy(() => import("@/components/Activities/CodeActivity"));
import FloatingScreenShare from "./FloatingScreenShare";
import ScreenShareControls from "./ScreenShareControls";
import {
  Mic,
  MicOff,
  Video,
  VideoOff,
  Users,
  MessageSquare,
  Copy,
  Check,
  Paperclip,
  Download,
  LogOut,
  X,
  Smile,
  Volume2,
  Keyboard,
  Radio,
  Sparkles,
  ArrowRight,
  RotateCcw,
  Tv,
  Music,
  PenTool,
  Code2,
  Search,
  Palette,
  Share2,
  Zap,
  Headphones,
  Pin,
  PinOff,
} from "lucide-react";
import InlineDevicePicker from "@/components/Room/InlineDevicePicker";
import FocusTimerPanel from "@/components/Room/FocusTimerPanel";
import type { ISignalingService } from "@/services/signaling/types";
import ConnectionSettingsModal from "./ConnectionSettingsModal";
import InviteModal from "./InviteModal";
import {
  BACKEND_META,
  getConnectionConfig,
  isConfigReady,
  normalizeFirebaseUrl,
  buildInviteUrl,
  buildShareableRoomCode,
} from "@/services/connection/connectionConfig";
import {
  createSignalingService,
  createRoomWithBackend,
  joinRoomWithBackend,
  leaveRoomWithBackend,
  subscribeRoomRoster,
  type CreateRoomResult,
} from "@/services/connection/roomBackend";
import { Settings2, QrCode } from "lucide-react";
import {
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
import {
  SOUNDBOARD_ITEMS,
  AMBIENT_TRACKS,
  playSoundboard,
  playUiCue,
  setAmbientLevel,
  getAmbientLevels,
  stopAllAmbient,
  type AmbientId,
  type SoundboardId,
} from "@/utils/audioFx";

export interface TransferFile {
  id: string;
  name: string;
  size: number;
  received: number;
  senderId: string;
  objectUrl?: string;
}

interface FloatingReaction {
  id: string;
  emoji: string;
  sender: string;
  leftPct: number;
}

interface ConfettiPiece {
  id: string;
  leftPct: number;
  color: string;
  delayMs: number;
  durationMs: number;
  driftPx: number;
}

const QUICK_REACTIONS = ["🔥", "😂", "👏", "❤️", "🎉", "👀"];
const THEMES = [
  { id: "default", label: "Obsidian Indigo" },
  { id: "emerald", label: "Cyber Emerald" },
  { id: "amber", label: "Amber Studio" },
  { id: "crimson", label: "Crimson Ops" },
] as const;

const KONAMI_SEQ = [
  "ArrowUp",
  "ArrowUp",
  "ArrowDown",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
  "ArrowLeft",
  "ArrowRight",
  "b",
  "a",
];

// ============================================
// P2P file transfer helpers
// ============================================

const FILE_ID_LEN = 8;
const FILE_CHUNK_SIZE = 64 * 1024;

function normalizeFileId(id: string): string {
  return id.padEnd(FILE_ID_LEN, "0").slice(0, FILE_ID_LEN);
}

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

function formatTimeShort(ts: number): string {
  const d = new Date(ts);
  return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

function isEditableTarget(el: EventTarget | null): boolean {
  if (!(el instanceof HTMLElement)) return false;
  const tag = el.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  if (el.isContentEditable) return true;
  return Boolean(el.closest(".monaco-editor"));
}

// ============================================
// Main Room Component
// ============================================

export default function Room() {
  const room = useRoomStore((s) => s.room);
  const participant = useRoomStore((s) => s.participant);
  const isInRoom = useRoomStore((s) => s.isInRoom);
  const currentActivity = useRoomStore((s) => s.currentActivity);
  const isMuted = useRoomStore((s) => s.isMuted);
  const isVideoOn = useRoomStore((s) => s.isVideoOn);
  const isScreenSharing = useRoomStore((s) => s.isScreenSharing);
  const spatialAudioEnabled = useRoomStore((s) => s.spatialAudioEnabled);
  const setSpatialAudioEnabled = useRoomStore((s) => s.setSpatialAudioEnabled);
  const chatMessages = useRoomStore((s) => s.chatMessages);
  const setRoom = useRoomStore((s) => s.setRoom);
  const setActivity = useRoomStore((s) => s.setActivity);
  const addChatMessage = useRoomStore((s) => s.addChatMessage);
  const clearChat = useRoomStore((s) => s.clearChat);
  const reset = useRoomStore((s) => s.reset);

  const [showChat, setShowChat] = useState(false);
  const [unreadCount, setUnreadCount] = useState(0);
  const [remoteStreams, setRemoteStreams] = useState<Map<string, MediaStream>>(new Map());
  const [screenStreams, setScreenStreams] = useState<Map<string, MediaStream>>(new Map());
  const [fileTransfers, setFileTransfers] = useState<Map<string, TransferFile>>(new Map());
  const [copiedId, setCopiedId] = useState(false);
  const [audioInputId, setAudioInputId] = useState<string>("");
  const [audioOutputId, setAudioOutputId] = useState<string>("");
  const [videoInputId] = useState<string>("");
  const [localStreamVersion, setLocalStreamVersion] = useState(0);
  const [screenOptions, setScreenOptions] = useState<ScreenShareOptions>(() =>
    loadSavedScreenShareOptions()
  );
  const [visitedActivities, setVisitedActivities] = useState<Set<ActivityType>>(
    () => new Set([currentActivity])
  );

  // Interactive features & polish state
  const [pttMode, setPttMode] = useState(false);
  const [pttTalking, setPttTalking] = useState(false);
  const [showReactionsMenu, setShowReactionsMenu] = useState(false);
  const [showSoundboardMenu, setShowSoundboardMenu] = useState(false);
  const [showShortcuts, setShowShortcuts] = useState(false);
  const [showCommandPalette, setShowCommandPalette] = useState(false);
  const [cmdQuery, setCmdQuery] = useState("");
  const [cmdActiveIdx, setCmdActiveIdx] = useState(0);
  const [reactions, setReactions] = useState<FloatingReaction[]>([]);
  const [confetti, setConfetti] = useState<ConfettiPiece[]>([]);
  const [typingPeers, setTypingPeers] = useState<Map<string, string>>(new Map());
  const [isDraggingFile, setIsDraggingFile] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [themeIndex, setThemeIndex] = useState(0);
  const [ambientLevels, setAmbientLevelsState] = useState<Record<AmbientId, number>>(() =>
    getAmbientLevels()
  );
  const [showConnectionSettings, setShowConnectionSettings] = useState(false);
  const [showInviteModal, setShowInviteModal] = useState(false);
  const [connConfigVersion, setConnConfigVersion] = useState(0);
  const [miniOverlay, setMiniOverlay] = useState(false);
  const isTauriApp = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

  const signalingRef = useRef<ISignalingService | null>(null);
  const webrtcRef = useRef<WebRTCManager | null>(null);
  const activitySyncRef = useRef<ActivitySyncService | null>(null);
  const [activitySyncState, setActivitySyncState] = useState<ActivitySyncService | null>(null);
  const mainVideoPeersRef = useRef<Set<string>>(new Set());
  const fileChunksRef = useRef<
    Map<string, { chunks: ArrayBuffer[]; received: number; lastUiAt: number }>
  >(new Map());
  const chatInputRef = useRef<HTMLInputElement>(null);
  const chatEndRef = useRef<HTMLDivElement>(null);
  const showChatRef = useRef(showChat);
  showChatRef.current = showChat;
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastTypingSentAtRef = useRef(0);
  const typingTimeoutsRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());
  const logoClicksRef = useRef({ count: 0, lastAt: 0 });
  const konamiIdxRef = useRef(0);
  const reactionsWrapRef = useRef<HTMLDivElement>(null);
  const soundboardWrapRef = useRef<HTMLDivElement>(null);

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

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setToast(null), 2600);
  }, []);

  const spawnReaction = useCallback((emoji: string, sender: string) => {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const leftPct = 14 + Math.random() * 72;
    setReactions((prev) => [...prev.slice(-14), { id, emoji, sender, leftPct }]);
    setTimeout(() => {
      setReactions((prev) => prev.filter((r) => r.id !== id));
    }, 2300);
  }, []);

  const triggerConfetti = useCallback((withFanfare = true) => {
    if (withFanfare) playSoundboard("fanfare");
    const colors = ["#5b6cff", "#22c55e", "#f59e0b", "#ec4899", "#06b6d4", "#f43f5e"];
    const pieces: ConfettiPiece[] = Array.from({ length: 38 }).map((_, i) => ({
      id: `${Date.now()}-${i}`,
      leftPct: Math.random() * 100,
      color: colors[i % colors.length],
      delayMs: Math.random() * 350,
      durationMs: 1600 + Math.random() * 900,
      driftPx: (Math.random() - 0.5) * 140,
    }));
    setConfetti(pieces);
    setTimeout(() => setConfetti([]), 2800);
  }, []);

  // Persist active room for instant refresh recovery
  useEffect(() => {
    if (isInRoom && room?.id && participant?.displayName) {
      try {
        sessionStorage.setItem(
          "kith-session-room",
          JSON.stringify({ roomId: room.id, displayName: participant.displayName })
        );
        localStorage.setItem(
          "kith-last-room",
          JSON.stringify({ roomId: room.id, roomName: room.name })
        );
      } catch {
        /* ignore storage errors */
      }
    }
  }, [isInRoom, room?.id, room?.name, participant?.displayName]);

  useEffect(() => {
    setVisitedActivities((prev) => {
      if (prev.has(currentActivity)) return prev;
      const next = new Set(prev);
      next.add(currentActivity);
      return next;
    });
  }, [currentActivity]);

  useEffect(() => {
    if (!isInRoom) {
      setVisitedActivities(new Set(["none"]));
      setUnreadCount(0);
      setShowCommandPalette(false);
      return;
    }

    // Warm up lazy activity chunks in the background while idle so tab switching feels instant
    const preload = () => {
      void import("@/components/Activities/WatchActivity");
      void import("@/components/Activities/MusicActivity");
      void import("@/components/Activities/WhiteboardActivity");
      void import("@/components/Activities/CodeActivity");
    };
    const w = window as unknown as {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
      cancelIdleCallback?: (id: number) => void;
    };
    if (typeof w.requestIdleCallback === "function") {
      const id = w.requestIdleCallback(preload, { timeout: 1200 });
      return () => w.cancelIdleCallback?.(id);
    }
    const t = setTimeout(preload, 350);
    return () => clearTimeout(t);
  }, [isInRoom]);

  // Clear unread count when chat opens & auto-scroll on new messages
  useEffect(() => {
    if (showChat) {
      setUnreadCount(0);
      chatEndRef.current?.scrollIntoView({ behavior: "smooth" });
    }
  }, [showChat, chatMessages.length]);

  // Close popovers on outside click
  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (reactionsWrapRef.current && !reactionsWrapRef.current.contains(e.target as Node)) {
        setShowReactionsMenu(false);
      }
      if (soundboardWrapRef.current && !soundboardWrapRef.current.contains(e.target as Node)) {
        setShowSoundboardMenu(false);
      }
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, []);

  // ---- Initialize signaling + WebRTC + Backend roster sync when in room ----
  useEffect(() => {
    if (!isInRoom || !participant || !room) return;

    const signaling = createSignalingService(participant.id);
    signalingRef.current = signaling;
    const unsubRoster = subscribeRoomRoster(room.id, signaling, webrtcRef);

    const manager = new WebRTCManager(signaling);
    webrtcRef.current = manager;

    const activitySync = new ActivitySyncService(signaling, manager);
    activitySyncRef.current = activitySync;
    setActivitySyncState(activitySync);

    const handleIncomingRoomEvent = (peerId: string, msg: any) => {
      if (msg.type === "chat_message") {
        const before = useRoomStore.getState().chatMessages.length;
        useRoomStore.getState().addChatMessage({
          id: msg.id,
          fromId: msg.fromId || peerId,
          fromName: msg.fromName || "Someone",
          text: msg.text,
          timestamp: msg.timestamp || Date.now(),
        });
        const after = useRoomStore.getState().chatMessages.length;
        if (after > before && msg.fromId !== participant.id) {
          playUiCue("message");
          if (!showChatRef.current) {
            setUnreadCount((c) => c + 1);
          }
          // Clear typing state for sender
          setTypingPeers((prev) => {
            if (!prev.has(peerId)) return prev;
            const next = new Map(prev);
            next.delete(peerId);
            return next;
          });
        }
      } else if (msg.type === "update_participant") {
        const targetPeerId = msg.senderId || peerId;
        const fields: Partial<{ isMuted: boolean; isVideoOn: boolean; isScreenSharing: boolean }> = {};
        if (typeof msg.isMuted === "boolean") fields.isMuted = msg.isMuted;
        if (typeof msg.isVideoOn === "boolean") fields.isVideoOn = msg.isVideoOn;
        if (typeof msg.isScreenSharing === "boolean") fields.isScreenSharing = msg.isScreenSharing;
        useRoomStore.getState().updateParticipantFields(targetPeerId, fields);
      } else if (msg.type === "reaction" && msg.emoji) {
        spawnReaction(msg.emoji, msg.fromName || "Someone");
      } else if (msg.type === "soundboard" && msg.soundId) {
        playSoundboard(msg.soundId as SoundboardId);
        showToast(`${msg.fromName || "Someone"} played ${msg.label || msg.soundId}`);
      } else if (msg.type === "confetti") {
        triggerConfetti(true);
        showToast(`${msg.fromName || "Someone"} started a celebration! 🎉`);
      } else if (msg.type === "typing") {
        const id = msg.fromId || peerId;
        const name = msg.fromName || "Someone";
        setTypingPeers((prev) => {
          const next = new Map(prev);
          next.set(id, name);
          return next;
        });
        const existingTimer = typingTimeoutsRef.current.get(id);
        if (existingTimer) clearTimeout(existingTimer);
        typingTimeoutsRef.current.set(
          id,
          setTimeout(() => {
            setTypingPeers((prev) => {
              const next = new Map(prev);
              next.delete(id);
              return next;
            });
          }, 2200)
        );
      }
    };

    manager.setCallbacks({
      onRemoteStream: (peerId, stream, kind) => {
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
              fileChunksRef.current.set(msg.id, { chunks: [], received: 0, lastUiAt: 0 });
              setFileTransfers((prev) => {
                const next = new Map(prev);
                next.set(msg.id, {
                  id: msg.id,
                  name: msg.name,
                  size: msg.size,
                  received: 0,
                  senderId: peerId,
                });
                return next;
              });
            } else if (msg.type === "file_done") {
              const acc = fileChunksRef.current.get(msg.id);
              const assembled = acc ? new Blob(acc.chunks) : new Blob();
              fileChunksRef.current.delete(msg.id);
              setFileTransfers((prev) => {
                const tf = prev.get(msg.id);
                if (tf) {
                  const url = URL.createObjectURL(assembled);
                  const next = new Map(prev);
                  next.set(msg.id, { ...tf, received: tf.size, objectUrl: url });

                  const store = useRoomStore.getState();
                  const sender = store.room?.participants.find((p) => p.id === peerId);
                  store.addChatMessage({
                    id: `file-${msg.id}`,
                    fromId: peerId,
                    fromName: sender?.displayName || "Someone",
                    text: `Shared a file: ${tf.name}`,
                    timestamp: Date.now(),
                    fileUrl: url,
                    fileName: tf.name,
                    fileSize: tf.size,
                  });
                  playUiCue("message");
                  if (!showChatRef.current) setUnreadCount((c) => c + 1);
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
            } else if (msg.type === "activity_sync") {
              activitySync.handleDataMessage(peerId, msg);
            } else {
              handleIncomingRoomEvent(peerId, msg);
            }
          } catch (e) {
            console.error("Failed to parse data message", e);
          }
        } else if (data instanceof ArrayBuffer) {
          const framed = unframeChunk(data);
          if (!framed) return;
          const acc = fileChunksRef.current.get(framed.fileId);
          if (!acc) return;
          acc.chunks.push(framed.payload);
          acc.received += framed.payload.byteLength;
          const now = Date.now();
          if (now - acc.lastUiAt >= 100) {
            acc.lastUiAt = now;
            const totalReceived = acc.received;
            setFileTransfers((prev) => {
              const tf = prev.get(framed.fileId);
              if (!tf || tf.objectUrl) return prev;
              const next = new Map(prev);
              next.set(framed.fileId, { ...tf, received: totalReceived });
              return next;
            });
          }
        }
      },
    });

    manager.setupSignalingHandlers();

    signaling.onMessage((msg: any) => {
      if (msg.type === "participant_left") {
        playUiCue("leave");
        useRoomStore.getState().removeParticipant(msg.participantId);
      } else {
        handleIncomingRoomEvent(msg.senderId || msg.fromId || "", msg);
      }
    });

    const handleBroadcastTldraw = (e: any) => {
      webrtcRef.current?.broadcastData(
        JSON.stringify({ type: "tldraw_sync", changes: e.detail.changes })
      );
    };
    window.addEventListener("broadcast_tldraw", handleBroadcastTldraw);

    const handleBroadcastTldrawRequestSync = () => {
      webrtcRef.current?.broadcastData(JSON.stringify({ type: "tldraw_request_sync" }));
    };
    window.addEventListener("broadcast_tldraw_request_sync", handleBroadcastTldrawRequestSync);

    const handleBroadcastTldrawFullSync = (e: any) => {
      webrtcRef.current?.broadcastData(
        JSON.stringify({ type: "tldraw_full_sync", snapshot: e.detail.snapshot })
      );
    };
    window.addEventListener("broadcast_tldraw_full_sync", handleBroadcastTldrawFullSync);

    const handleBroadcastCode = (e: any) => {
      webrtcRef.current?.broadcastData(
        JSON.stringify({ type: "code_sync", update: e.detail.update })
      );
    };
    window.addEventListener("broadcast_code", handleBroadcastCode);

    const handleBroadcastCodeRequest = () => {
      webrtcRef.current?.broadcastData(JSON.stringify({ type: "code_request_sync" }));
    };
    window.addEventListener("broadcast_request_code_sync", handleBroadcastCodeRequest);

    const otherIds = room.participants
      .filter((p) => p.id !== participant.id)
      .map((p) => p.id);

    const joinPromise = manager
      .joinRoom(room.id, participant.id, participant.displayName)
      .then(() => {
        if (otherIds.length > 0 && webrtcRef.current === manager) {
          manager.addExistingPeers(otherIds);
        }
      })
      .catch((err) => {
        console.error("[Room] Failed to join signaling channel:", err);
      });

    const audioPromise = initAudio().then((stream) => {
      if (stream && webrtcRef.current === manager) {
        manager.setLocalStream(stream);
        setLocalStreamVersion((v) => v + 1);
      }
    });

    void Promise.all([joinPromise, audioPromise]);

    return () => {
      unsubRoster();
      window.removeEventListener("broadcast_tldraw", handleBroadcastTldraw);
      window.removeEventListener("broadcast_tldraw_request_sync", handleBroadcastTldrawRequestSync);
      window.removeEventListener("broadcast_tldraw_full_sync", handleBroadcastTldrawFullSync);
      window.removeEventListener("broadcast_code", handleBroadcastCode);
      window.removeEventListener("broadcast_request_code_sync", handleBroadcastCodeRequest);
      typingTimeoutsRef.current.forEach((t) => clearTimeout(t));
      typingTimeoutsRef.current.clear();
      activitySync.destroy();
      activitySyncRef.current = null;
      setActivitySyncState(null);
      manager.disconnect();
      webrtcRef.current = null;
      signalingRef.current = null;
      mainVideoPeersRef.current.clear();
      fileChunksRef.current.clear();
      setRemoteStreams(new Map());
      setScreenStreams(new Map());
    };
  }, [isInRoom, participant?.id]);

  // ---- Clean up participant row on tab close (Supabase / Firebase) ----
  useEffect(() => {
    if (!isInRoom || !participant) return;

    const cfg = getConnectionConfig();
    if (cfg.mode !== "supabase" && cfg.mode !== "firebase") return;

    const participantId = participant.id;
    const activeRoomId = room?.id;
    let cachedAccessToken: string | null = null;
    if (cfg.mode === "supabase") {
      import("@/lib/supabase")
        .then(({ getAccessToken }) => getAccessToken())
        .then((t) => {
          cachedAccessToken = t;
        })
        .catch(() => {});
    }

    const handleBeforeUnload = () => {
      if (cfg.mode === "supabase") {
        const supabaseUrl = cfg.supabaseUrl;
        const supabaseKey = cfg.supabaseKey;
        const bearer = cachedAccessToken || supabaseKey;
        if (supabaseUrl && supabaseKey && bearer && participantId) {
          const url = `${supabaseUrl}/rest/v1/participants?id=eq.${participantId}`;
          fetch(url, {
            method: "DELETE",
            headers: {
              apikey: supabaseKey,
              Authorization: `Bearer ${bearer}`,
              "Content-Type": "application/json",
            },
            keepalive: true,
          }).catch(() => {});
        }
      } else if (cfg.mode === "firebase" && cfg.firebaseUrl && activeRoomId) {
        const base = normalizeFirebaseUrl(cfg.firebaseUrl);
        fetch(
          `${base}/kith/rooms/${encodeURIComponent(activeRoomId)}/participants/${encodeURIComponent(
            participantId
          )}.json`,
          { method: "DELETE", keepalive: true }
        ).catch(() => {});
      }
    };

    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => {
      window.removeEventListener("beforeunload", handleBeforeUnload);
    };
  }, [isInRoom, participant?.id, room?.id]);

  // ---- Presence heartbeat + ghost sweep (Supabase only) ----
  useEffect(() => {
    if (!isInRoom || !participant || !room?.id) return;
    if (getConnectionConfig().mode !== "supabase") return;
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

  const [deepLinkState, setDeepLinkState] = useState<{ roomId: string; error: string } | null>(null);

  // ---- Deep link or sessionStorage refresh recovery ----
  useEffect(() => {
    const processInvite = async (inviteInput: string) => {
      const savedName = localStorage.getItem("kith-display-name") || "Guest";
      try {
        const result = await joinRoomWithBackend(inviteInput, savedName);
        setRoom(result.room, result.participant);
        if (window.location.search) {
          window.history.replaceState({}, "", window.location.pathname);
        }
      } catch (err: any) {
        console.error("[Room] Deep link join failed:", err);
        setDeepLinkState({
          roomId: inviteInput,
          error: err?.message ?? "Failed to join room from invite link",
        });
      }
    };

    const onNativeDeepLink = (e: Event) => {
      const uri = (e as CustomEvent<string>).detail;
      if (uri) void processInvite(uri);
    };
    window.addEventListener("kith_deep_link", onNativeDeepLink);

    const nativeUri = (window as unknown as { __KITH_DEEP_LINK__?: string }).__KITH_DEEP_LINK__;
    if (nativeUri) {
      delete (window as unknown as { __KITH_DEEP_LINK__?: string }).__KITH_DEEP_LINK__;
      void processInvite(nativeUri);
      return () => window.removeEventListener("kith_deep_link", onNativeDeepLink);
    }

    const params = new URLSearchParams(window.location.search);
    const joinToken = params.get("join");
    const roomId = params.get("room");
    const inviteInput = joinToken ? `kith:${joinToken}` : roomId;

    if (inviteInput) {
      void processInvite(inviteInput);
      return () => window.removeEventListener("kith_deep_link", onNativeDeepLink);
    }

    try {
      const raw = sessionStorage.getItem("kith-session-room");
      if (!raw) return () => window.removeEventListener("kith_deep_link", onNativeDeepLink);
      const parsed = JSON.parse(raw) as { roomId?: string; displayName?: string };
      if (!parsed.roomId || !parsed.displayName) {
        return () => window.removeEventListener("kith_deep_link", onNativeDeepLink);
      }
      joinRoomWithBackend(parsed.roomId, parsed.displayName)
        .then((res) => setRoom(res.room, res.participant))
        .catch(() => sessionStorage.removeItem("kith-session-room"));
    } catch {
      sessionStorage.removeItem("kith-session-room");
    }

    return () => window.removeEventListener("kith_deep_link", onNativeDeepLink);
  }, []);

  // ---- Controls ----

  const broadcastRoomEvent = useCallback((payload: Record<string, unknown>) => {
    webrtcRef.current?.broadcastData(JSON.stringify(payload));
    signalingRef.current?.send(payload);
  }, []);

  const broadcastStatus = useCallback(
    (fields: { isMuted?: boolean; isVideoOn?: boolean; isScreenSharing?: boolean }) => {
      broadcastRoomEvent({ type: "update_participant", ...fields });
    },
    [broadcastRoomEvent]
  );

  const setMuteExplicit = useCallback(
    async (targetMuted: boolean) => {
      if (useRoomStore.getState().isMuted === targetMuted) return;
      const stream = await toggleMute(audioInputId);
      const nextMuted = useRoomStore.getState().isMuted;
      if (stream && webrtcRef.current) {
        webrtcRef.current.setLocalStream(stream);
      }
      setLocalStreamVersion((v) => v + 1);
      if (participant) {
        useRoomStore.getState().updateParticipantFields(participant.id, { isMuted: nextMuted });
      }
      broadcastStatus({ isMuted: nextMuted });
    },
    [toggleMute, audioInputId, participant, broadcastStatus]
  );

  const handleToggleMute = useCallback(async () => {
    const stream = await toggleMute(audioInputId);
    const nextMuted = useRoomStore.getState().isMuted;
    playUiCue(nextMuted ? "mute" : "unmute");
    if (stream && webrtcRef.current) {
      webrtcRef.current.setLocalStream(stream);
    }
    setLocalStreamVersion((v) => v + 1);
    if (participant) {
      useRoomStore.getState().updateParticipantFields(participant.id, { isMuted: nextMuted });
    }
    broadcastStatus({ isMuted: nextMuted });
  }, [toggleMute, audioInputId, participant, broadcastStatus]);

  const handleTogglePttMode = useCallback(async () => {
    const next = !pttMode;
    setPttMode(next);
    setPttTalking(false);
    if (next) {
      await setMuteExplicit(true);
      showToast("Push-to-Talk ON — Hold Space to speak");
    } else {
      showToast("Push-to-Talk OFF");
    }
  }, [pttMode, setMuteExplicit, showToast]);

  const handleToggleVideo = useCallback(async () => {
    const stream = await toggleVideo(videoInputId);
    const nextVideoOn = useRoomStore.getState().isVideoOn;
    if (webrtcRef.current) {
      webrtcRef.current.setLocalStream(stream ?? null);
    }
    setLocalStreamVersion((v) => v + 1);
    if (participant) {
      useRoomStore.getState().updateParticipantFields(participant.id, { isVideoOn: nextVideoOn });
    }
    broadcastStatus({ isVideoOn: nextVideoOn });
  }, [toggleVideo, videoInputId, participant, broadcastStatus]);

  const handleToggleScreenShare = useCallback(async () => {
    if (!isScreenSharing && !navigator.mediaDevices?.getDisplayMedia) {
      showToast("Screen sharing isn't supported on mobile WebViews — you can still view others' screens.");
      return;
    }
    const stream = await toggleScreenShare(screenOptions);
    const nextSharing = useRoomStore.getState().isScreenSharing;
    if (webrtcRef.current) {
      webrtcRef.current.setScreenStream(stream, screenOptions);
    }
    if (participant) {
      useRoomStore.getState().updateParticipantFields(participant.id, { isScreenSharing: nextSharing });
    }
    broadcastStatus({ isScreenSharing: nextSharing });
  }, [isScreenSharing, toggleScreenShare, screenOptions, participant, broadcastStatus, showToast]);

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

  // ---- Global Keyboard Shortcuts + PTT + Command Palette + Konami Easter Egg ----
  useEffect(() => {
    if (!isInRoom) return;

    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setCmdQuery("");
        setCmdActiveIdx(0);
        setShowCommandPalette((open) => !open);
        return;
      }

      if (showCommandPalette && e.key === "Escape") {
        e.preventDefault();
        setShowCommandPalette(false);
        return;
      }

      // Konami code tracker (works anywhere outside inputs)
      if (!isEditableTarget(e.target)) {
        const expected = KONAMI_SEQ[konamiIdxRef.current];
        if (e.key === expected || e.key.toLowerCase() === expected) {
          konamiIdxRef.current += 1;
          if (konamiIdxRef.current === KONAMI_SEQ.length) {
            konamiIdxRef.current = 0;
            triggerConfetti(true);
            showToast("Party Mode unlocked! ✨");
            broadcastRoomEvent({
              type: "confetti",
              fromName: participant?.displayName || "Someone",
            });
          }
        } else {
          konamiIdxRef.current = 0;
        }
      }

      // Let tldraw handle its own canvas shortcuts (Select V, Hand Space, Draw, etc.)
      if (currentActivity === "whiteboard") return;

      if (isEditableTarget(e.target)) return;

      if (pttMode && e.code === "Space" && !e.repeat) {
        e.preventDefault();
        setPttTalking(true);
        void setMuteExplicit(false);
        return;
      }

      if (e.altKey) {
        const map: Record<string, ActivityType> = {
          "1": "none",
          "2": "watch",
          "3": "music",
          "4": "whiteboard",
          "5": "code",
        };
        if (map[e.key]) {
          e.preventDefault();
          setActivity(map[e.key]);
        }
        return;
      }

      if (e.ctrlKey || e.metaKey) return;

      const k = e.key.toLowerCase();
      if (k === "m" && !pttMode) {
        e.preventDefault();
        void handleToggleMute();
      } else if (k === "v") {
        e.preventDefault();
        void handleToggleVideo();
      } else if (k === "c") {
        e.preventDefault();
        setShowChat((s) => !s);
      } else if (e.key === "?") {
        e.preventDefault();
        setShowShortcuts((s) => !s);
      } else if (e.key === "Escape") {
        setShowCommandPalette(false);
        setShowShortcuts(false);
        setShowReactionsMenu(false);
        setShowSoundboardMenu(false);
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (currentActivity === "whiteboard") return;
      if (pttMode && e.code === "Space") {
        e.preventDefault();
        setPttTalking(false);
        void setMuteExplicit(true);
      }
    };

    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
    };
  }, [
    isInRoom,
    currentActivity,
    pttMode,
    showCommandPalette,
    participant?.displayName,
    setMuteExplicit,
    handleToggleMute,
    handleToggleVideo,
    setActivity,
    triggerConfetti,
    showToast,
    broadcastRoomEvent,
  ]);

  const sendReaction = (emoji: string) => {
    spawnReaction(emoji, participant?.displayName || "You");
    broadcastRoomEvent({
      type: "reaction",
      emoji,
      fromName: participant?.displayName || "Someone",
    });
    setShowReactionsMenu(false);
  };

  const triggerSound = (id: SoundboardId, label: string) => {
    playSoundboard(id);
    broadcastRoomEvent({
      type: "soundboard",
      soundId: id,
      label,
      fromName: participant?.displayName || "Someone",
    });
    setShowSoundboardMenu(false);
  };

  const handleLogoClick = () => {
    const now = Date.now();
    const state = logoClicksRef.current;
    if (now - state.lastAt > 2000) {
      state.count = 1;
    } else {
      state.count += 1;
    }
    state.lastAt = now;
    if (state.count >= 7) {
      state.count = 0;
      const nextIdx = (themeIndex + 1) % THEMES.length;
      setThemeIndex(nextIdx);
      playSoundboard("chime");
      showToast(`Theme switched to ${THEMES[nextIdx].label}`);
    }
  };

  const handleSendChat = () => {
    const input = chatInputRef.current;
    if (!input || !input.value.trim()) return;
    const raw = input.value.trim();
    input.value = "";

    // Slash commands & easter eggs
    if (raw.startsWith("/")) {
      const [cmd, ...rest] = raw.slice(1).split(/\s+/);
      const lower = cmd.toLowerCase();
      const name = participant?.displayName || "Someone";

      if (lower === "clear") {
        clearChat();
        return;
      }
      if (lower === "help") {
        addChatMessage({
          id: `sys-${Date.now()}`,
          fromId: "system",
          fromName: "Kith",
          text: "Commands: /shrug, /tableflip, /unflip, /lenny, /roll [N], /coin, /confetti, /clear",
          timestamp: Date.now(),
        });
        return;
      }

      let resolvedText: string | null = null;
      if (lower === "shrug") {
        resolvedText = rest.length ? `${rest.join(" ")} ¯\\_(ツ)_/¯` : "¯\\_(ツ)_/¯";
      } else if (lower === "tableflip") {
        resolvedText = "(╯°□°）╯︵ ┻━┻";
      } else if (lower === "unflip") {
        resolvedText = "┬─┬ノ( º _ ºノ)";
      } else if (lower === "lenny") {
        resolvedText = "( ͡° ͜ʖ ͡°)";
      } else if (lower === "coin") {
        const side = Math.random() < 0.5 ? "Heads" : "Tails";
        resolvedText = `🪙 ${name} flipped a coin: ${side}`;
      } else if (lower === "roll") {
        const max = Math.max(2, Math.min(10000, parseInt(rest[0] || "100", 10) || 100));
        const val = Math.floor(Math.random() * max) + 1;
        resolvedText = `🎲 ${name} rolled ${val} (1–${max})`;
      } else if (lower === "confetti" || lower === "gg") {
        triggerConfetti(true);
        broadcastRoomEvent({ type: "confetti", fromName: name });
        resolvedText = lower === "gg" ? "GG! 🎉" : `🎉 ${name} threw confetti!`;
      }

      if (resolvedText) {
        const timestamp = Date.now();
        const id = `cmd-${timestamp}-${Math.random().toString(36).slice(2, 7)}`;
        const payload = {
          type: "chat_message",
          id,
          fromId: participant?.id || "",
          fromName: name,
          text: resolvedText,
          timestamp,
        };
        addChatMessage(payload);
        broadcastRoomEvent(payload);
        return;
      }
    }

    const timestamp = Date.now();
    const id =
      crypto.randomUUID?.() ||
      `${participant?.id || "me"}-${timestamp}-${Math.random().toString(36).slice(2, 7)}`;
    const msgPayload = {
      type: "chat_message",
      id,
      fromId: participant?.id || "",
      fromName: participant?.displayName || "",
      text: raw,
      timestamp,
    };
    addChatMessage({
      id,
      fromId: msgPayload.fromId,
      fromName: msgPayload.fromName,
      text: raw,
      timestamp,
    });
    broadcastRoomEvent(msgPayload);
  };

  const handleChatTyping = () => {
    const now = Date.now();
    if (now - lastTypingSentAtRef.current < 1200) return;
    lastTypingSentAtRef.current = now;
    broadcastRoomEvent({
      type: "typing",
      fromId: participant?.id || "",
      fromName: participant?.displayName || "Someone",
    });
  };

  const sendFileOverWebRTC = async (file: File) => {
    const manager = webrtcRef.current;
    if (!manager || !participant) return;

    const fileId = normalizeFileId(Math.random().toString(36).substring(2, 9));

    manager.broadcastData(
      JSON.stringify({
        type: "file_start",
        id: fileId,
        name: file.name,
        size: file.size,
      })
    );

    const url = URL.createObjectURL(file);
    addChatMessage({
      id: `local-file-${fileId}`,
      fromId: participant.id,
      fromName: participant.displayName,
      text: `Shared a file: ${file.name}`,
      timestamp: Date.now(),
      fileUrl: url,
      fileName: file.name,
      fileSize: file.size,
    });
    setShowChat(true);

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
    e.target.value = "";
    sendFileOverWebRTC(file);
  };

  const formatBytes = (bytes: number) => {
    if (bytes < 1024) return bytes + " B";
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + " KB";
    return (bytes / (1024 * 1024)).toFixed(1) + " MB";
  };

  const handleLeave = useCallback(async () => {
    try {
      sessionStorage.removeItem("kith-session-room");
    } catch {
      /* ignore */
    }
    stopAllAmbient();
    setAmbientLevelsState(getAmbientLevels());
    if (miniOverlay && isTauriApp) {
      import("@tauri-apps/api/core")
        .then(({ invoke }) => invoke("set_mini_overlay", { enabled: false }))
        .catch(() => {});
      setMiniOverlay(false);
    }
    if (participant) {
      await leaveRoomWithBackend(room?.id, participant.id);
    }
    webrtcRef.current?.disconnect();
    webrtcRef.current = null;
    signalingRef.current = null;
    cleanupMedia();
    reset();
  }, [participant, cleanupMedia, reset, miniOverlay, isTauriApp]);

  const handleToggleMiniOverlay = useCallback(async () => {
    if (!isTauriApp) return;
    const next = !miniOverlay;
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      await invoke("set_mini_overlay", { enabled: next });
      setMiniOverlay(next);
    } catch (err) {
      console.error("[Room] Failed to toggle mini overlay:", err);
    }
  }, [isTauriApp, miniOverlay]);

  const handleCopyRoomId = useCallback(() => {
    if (room?.id) {
      navigator.clipboard.writeText(buildShareableRoomCode(room.id, room.name));
      setCopiedId(true);
      showToast("Room code copied");
      setTimeout(() => setCopiedId(false), 1800);
    }
  }, [room?.id, room?.name, showToast]);

  const handleCopyInviteLink = useCallback(() => {
    if (room?.id) {
      const url = buildInviteUrl(room.id, room.name);
      navigator.clipboard.writeText(url);
      showToast("Team invite link copied");
    }
  }, [room?.id, room?.name, showToast]);

  const handleActivityChange = useCallback(
    (activity: ActivityType) => {
      setActivity(activity);
    },
    [setActivity]
  );

  const handleStartMusicStream = useCallback((stream: MediaStream) => {
    webrtcRef.current?.setAuxAudioStream(stream);
  }, []);

  const handleStopMusicStream = useCallback(() => {
    webrtcRef.current?.setAuxAudioStream(null);
  }, []);

  const [audioBlocked, setAudioBlocked] = useState(false);

  useEffect(() => {
    const handleAudioBlocked = () => setAudioBlocked(true);
    window.addEventListener("audio_blocked", handleAudioBlocked);
    return () => window.removeEventListener("audio_blocked", handleAudioBlocked);
  }, []);

  const handleEnableAudio = () => {
    document.querySelectorAll("audio, video").forEach((el) => {
      (el as HTMLMediaElement).play().catch(() => {});
    });
    setAudioBlocked(false);
  };

  if (!isInRoom) {
    return (
      <LandingPage
        initialRoomId={deepLinkState?.roomId}
        initialError={deepLinkState?.error}
      />
    );
  }

  const otherParticipants =
    room?.participants.filter((p) => p.id !== participant?.id) || [];

  const remoteScreenShares = Array.from(screenStreams.entries())
    .filter(([id]) => otherParticipants.some((p) => p.id === id))
    .map(([id, stream]) => ({
      id,
      name: room?.participants.find((p) => p.id === id)?.displayName || "Someone",
      stream,
      isLocal: false,
    }));

  const screenShares =
    isScreenSharing && screenStreamRef.current
      ? [
          ...remoteScreenShares,
          {
            id: participant?.id || "local-screen",
            name: participant?.displayName || "You",
            stream: screenStreamRef.current,
            isLocal: true,
          },
        ]
      : remoteScreenShares;

  const typingList = Array.from(typingPeers.values());
  const activeTheme = THEMES[themeIndex].id;

  const commandActions = [
    {
      id: "act-none",
      label: "Switch to Voice & Video Stage",
      hint: "Alt+1",
      group: "Activities",
      run: () => handleActivityChange("none"),
    },
    {
      id: "act-watch",
      label: "Open Watch Together",
      hint: "Alt+2",
      group: "Activities",
      run: () => handleActivityChange("watch"),
    },
    {
      id: "act-music",
      label: "Open Listen Together",
      hint: "Alt+3",
      group: "Activities",
      run: () => handleActivityChange("music"),
    },
    {
      id: "act-board",
      label: "Open Collaborative Whiteboard",
      hint: "Alt+4",
      group: "Activities",
      run: () => handleActivityChange("whiteboard"),
    },
    {
      id: "act-code",
      label: "Open Live Code Editor",
      hint: "Alt+5",
      group: "Activities",
      run: () => handleActivityChange("code"),
    },
    {
      id: "ctl-mute",
      label: isMuted ? "Unmute Microphone" : "Mute Microphone",
      hint: "M",
      group: "Controls",
      run: () => void handleToggleMute(),
    },
    {
      id: "ctl-cam",
      label: isVideoOn ? "Turn Camera Off" : "Turn Camera On",
      hint: "V",
      group: "Controls",
      run: () => void handleToggleVideo(),
    },
    {
      id: "ctl-ptt",
      label: pttMode ? "Disable Push-to-Talk" : "Enable Push-to-Talk (Space)",
      hint: "PTT",
      group: "Controls",
      run: () => void handleTogglePttMode(),
    },
    {
      id: "ctl-chat",
      label: showChat ? "Hide Room Chat" : "Open Room Chat",
      hint: "C",
      group: "Controls",
      run: () => setShowChat((s) => !s),
    },
    {
      id: "inv-link",
      label: "Copy Invite Link",
      hint: "Share",
      group: "Room",
      run: handleCopyInviteLink,
    },
    {
      id: "inv-code",
      label: "Copy Room Code",
      hint: room?.id?.slice(0, 8) || "",
      group: "Room",
      run: handleCopyRoomId,
    },
    {
      id: "inv-qr",
      label: "Show QR Invite Code (Scan on Phone)",
      hint: "QR",
      group: "Room",
      run: () => setShowInviteModal(true),
    },
    {
      id: "room-conn",
      label: "Connection Options (P2P / Supabase / Firebase)",
      hint: BACKEND_META[getConnectionConfig().mode].shortLabel,
      group: "Room",
      run: () => setShowConnectionSettings(true),
    },
    {
      id: "fx-confetti",
      label: "Throw Confetti",
      hint: "Party",
      group: "Vibe",
      run: () => {
        triggerConfetti(true);
        broadcastRoomEvent({
          type: "confetti",
          fromName: participant?.displayName || "Someone",
        });
      },
    },
    {
      id: "fx-spatial",
      label: spatialAudioEnabled ? "Disable Spatial Audio" : "Enable Spatial 3D Audio",
      hint: "Audio",
      group: "Vibe",
      run: () => {
        const next = !spatialAudioEnabled;
        setSpatialAudioEnabled(next);
        showToast(next ? "Spatial Audio ON" : "Spatial Audio OFF");
      },
    },
    {
      id: "fx-theme",
      label: `Cycle Studio Theme (${THEMES[(themeIndex + 1) % THEMES.length].label})`,
      hint: "Theme",
      group: "Vibe",
      run: () => {
        const nextIdx = (themeIndex + 1) % THEMES.length;
        setThemeIndex(nextIdx);
        playSoundboard("chime");
        showToast(`Theme: ${THEMES[nextIdx].label}`);
      },
    },
    ...SOUNDBOARD_ITEMS.map((item) => ({
      id: `sfx-${item.id}`,
      label: `Soundboard: ${item.emoji} ${item.label}`,
      hint: "SFX",
      group: "Soundboard",
      run: () => triggerSound(item.id, item.label),
    })),
  ];

  const normalizedQuery = cmdQuery.trim().toLowerCase();
  const filteredCommands = normalizedQuery
    ? commandActions.filter(
        (c) =>
          c.label.toLowerCase().includes(normalizedQuery) ||
          c.group.toLowerCase().includes(normalizedQuery)
      )
    : commandActions;
  const clampedActiveIdx = Math.min(cmdActiveIdx, Math.max(0, filteredCommands.length - 1));

  return (
    <div
      className={`room ${miniOverlay ? "mini-overlay" : ""}`}
      data-theme={activeTheme !== "default" ? activeTheme : undefined}
      onDragOver={(e) => {
        if (e.dataTransfer?.types?.includes("Files")) {
          e.preventDefault();
          setIsDraggingFile(true);
        }
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) {
          setIsDraggingFile(false);
        }
      }}
      onDrop={(e) => {
        e.preventDefault();
        setIsDraggingFile(false);
        const file = e.dataTransfer?.files?.[0];
        if (file) sendFileOverWebRTC(file);
      }}
    >
      <GlobalMusicPlayer
        activitySync={activitySyncState}
        onStartLocalStream={handleStartMusicStream}
        onStopLocalStream={handleStopMusicStream}
      />

      {audioBlocked && (
        <div className="modal-backdrop" onClick={handleEnableAudio}>
          <div className="modal-card" onClick={(e) => e.stopPropagation()}>
            <h3>Enable Room Audio</h3>
            <p>Your browser paused autoplay. Click below to start hearing your room.</p>
            <button className="primary-btn" onClick={handleEnableAudio}>
              Enable Audio
            </button>
          </div>
        </div>
      )}

      {showShortcuts && (
        <div className="modal-backdrop" onClick={() => setShowShortcuts(false)}>
          <div className="modal-card shortcuts-card" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <h3>Shortcuts &amp; Tricks</h3>
              <button className="icon-close-btn" onClick={() => setShowShortcuts(false)}>
                <X size={16} />
              </button>
            </div>
            <div className="shortcuts-list">
              <div><span>Mute / Unmute</span><kbd>M</kbd></div>
              <div><span>Toggle Camera</span><kbd>V</kbd></div>
              <div><span>Push-to-Talk (when enabled)</span><kbd>Hold Space</kbd></div>
              <div><span>Toggle Chat</span><kbd>C</kbd></div>
              <div><span>Switch Activity</span><kbd>Alt + 1–5</kbd></div>
              <div><span>Quick Command Palette</span><kbd>Ctrl + K</kbd></div>
              <div><span>Chat Commands</span><code>/help /roll /coin /gg</code></div>
              <div><span>Secret Party Mode</span><code>↑↑↓↓←→←→BA</code></div>
            </div>
          </div>
        </div>
      )}

      <ConnectionSettingsModal
        open={showConnectionSettings}
        inRoom={true}
        onClose={() => setShowConnectionSettings(false)}
        onSaved={(cfg) => {
          setConnConfigVersion((v) => v + 1);
          showToast(`Saved ${BACKEND_META[cfg.mode].shortLabel} (applies to next room)`);
        }}
      />

      {room && (
        <InviteModal
          open={showInviteModal}
          roomId={room.id}
          roomName={room.name}
          onClose={() => setShowInviteModal(false)}
        />
      )}

      {showCommandPalette && (
        <div
          className="cmdk-backdrop"
          onClick={() => setShowCommandPalette(false)}
        >
          <div
            className="cmdk-modal"
            onClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") {
                e.preventDefault();
                setCmdActiveIdx((i) => Math.min(filteredCommands.length - 1, i + 1));
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                setCmdActiveIdx((i) => Math.max(0, i - 1));
              } else if (e.key === "Enter" && filteredCommands[clampedActiveIdx]) {
                e.preventDefault();
                filteredCommands[clampedActiveIdx].run();
                setShowCommandPalette(false);
              }
            }}
          >
            <div className="cmdk-input-wrap">
              <Search size={16} />
              <input
                type="text"
                autoFocus
                placeholder="Jump to activity, toggle mic, play sound, switch theme…"
                value={cmdQuery}
                onChange={(e) => {
                  setCmdQuery(e.target.value);
                  setCmdActiveIdx(0);
                }}
              />
              <kbd>ESC</kbd>
            </div>
            <div className="cmdk-list">
              {filteredCommands.length === 0 ? (
                <div className="cmdk-empty">No matching actions</div>
              ) : (
                filteredCommands.map((cmd, idx) => (
                  <button
                    key={cmd.id}
                    type="button"
                    className={`cmdk-item ${idx === clampedActiveIdx ? "active" : ""}`}
                    onMouseEnter={() => setCmdActiveIdx(idx)}
                    onClick={() => {
                      cmd.run();
                      setShowCommandPalette(false);
                    }}
                  >
                    <span className="cmdk-item-group">{cmd.group}</span>
                    <span className="cmdk-item-label">{cmd.label}</span>
                    {cmd.hint && <kbd className="cmdk-item-hint">{cmd.hint}</kbd>}
                  </button>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {isDraggingFile && (
        <div className="drop-overlay">
          <div className="drop-overlay-box">
            <Paperclip size={28} />
            <span>Drop file to stream directly P2P</span>
          </div>
        </div>
      )}

      <Sidebar
        currentActivity={currentActivity}
        onActivityChange={handleActivityChange}
        activitySync={activitySyncState}
        onLogoClick={handleLogoClick}
      />

      <main className="room-main">
        <header className="room-header">
          <div className="room-header-left">
            <h2>{room?.name || "Room"}</h2>
            <button
              type="button"
              className="room-id-badge"
              onClick={handleCopyRoomId}
              title="Copy Room ID"
            >
              <span>{room?.id?.slice(0, 8)}…</span>
              {copiedId ? <Check size={13} /> : <Copy size={13} />}
            </button>
          </div>
          <div className="room-header-actions">
            <FocusTimerPanel
              activitySync={activitySyncState}
              displayName={participant?.displayName || "Someone"}
              onNotify={showToast}
            />
            <button
              type="button"
              className={`header-icon-btn ${spatialAudioEnabled ? "active" : ""}`}
              onClick={() => {
                const next = !spatialAudioEnabled;
                setSpatialAudioEnabled(next);
                showToast(next ? "Spatial Audio ON" : "Spatial Audio OFF");
              }}
              title={spatialAudioEnabled ? "Spatial Audio ON (3D stereo)" : "Enable Spatial Audio"}
            >
              <Headphones size={15} />
            </button>
            {isTauriApp && (
              <button
                type="button"
                className={`header-icon-btn ${miniOverlay ? "active" : ""}`}
                onClick={handleToggleMiniOverlay}
                title={miniOverlay ? "Exit Always-on-Top Mini Bar" : "Always-on-Top Mini Overlay"}
              >
                {miniOverlay ? <PinOff size={15} /> : <Pin size={15} />}
              </button>
            )}
            <button
              type="button"
              className="cmdk-trigger-btn"
              onClick={() => {
                setCmdQuery("");
                setCmdActiveIdx(0);
                setShowCommandPalette(true);
              }}
              title="Quick Command Palette (Ctrl+K)"
            >
              <Search size={13} />
              <span>Quick Actions</span>
              <kbd>Ctrl K</kbd>
            </button>
            <button
              type="button"
              className="header-icon-btn"
              onClick={() => {
                const nextIdx = (themeIndex + 1) % THEMES.length;
                setThemeIndex(nextIdx);
                playUiCue("unmute");
                showToast(`Theme: ${THEMES[nextIdx].label}`);
              }}
              title={`Theme: ${THEMES[themeIndex].label}`}
            >
              <Palette size={15} />
            </button>
            <span className="participant-count">
              <Users size={14} />
              {room?.participants.length || 0}
            </span>
            <button
              key={connConfigVersion}
              type="button"
              className="header-conn-pill"
              onClick={() => setShowConnectionSettings(true)}
              title="Connection Options"
            >
              <span className="conn-dot" />
              <span>{BACKEND_META[getConnectionConfig().mode].shortLabel}</span>
              <Settings2 size={12} />
            </button>
            <button
              type="button"
              className="header-icon-btn"
              onClick={() => setShowShortcuts(true)}
              title="Keyboard Shortcuts (?)"
            >
              <Keyboard size={16} />
            </button>
            <button
              type="button"
              className={`chat-toggle ${showChat ? "active" : ""}`}
              onClick={() => setShowChat(!showChat)}
              title="Chat (C)"
            >
              <MessageSquare size={16} />
              {unreadCount > 0 && !showChat && (
                <span className="chat-unread-badge">{unreadCount > 9 ? "9+" : unreadCount}</span>
              )}
            </button>
          </div>
        </header>

        <div
          className={`room-content ${currentActivity === "none" ? "stage-mode" : ""} ${
            screenShares.length > 0 && currentActivity === "none" ? "has-screen-share" : ""
          } ${showChat ? "has-chat-open" : ""}`}
        >
          {currentActivity === "none" && screenShares.length > 0 && (
            <FloatingScreenShare
              shares={screenShares}
              dockedAllowed={true}
              onStopLocalShare={handleToggleScreenShare}
            />
          )}

          <ParticipantGrid
            participants={room?.participants || []}
            localParticipant={participant ?? undefined}
            localStream={localStreamRef.current}
            localStreamVersion={localStreamVersion}
            remoteStreams={remoteStreams}
            audioOutputId={audioOutputId}
          />

          {currentActivity === "none" && (
            <section className="stage-hub" aria-label="Quick room actions">
              <div className="stage-hub-bar">
                <div className="stage-hub-meta">
                  <Zap size={14} />
                  <span>Ready to hang out — launch a shared space or invite friends</span>
                </div>
                <div className="stage-hub-invite">
                  <button
                    type="button"
                    className="stage-invite-btn"
                    onClick={handleCopyInviteLink}
                  >
                    <Share2 size={13} />
                    <span>Copy Invite Link</span>
                  </button>
                  <button
                    type="button"
                    className="stage-invite-btn secondary"
                    onClick={handleCopyRoomId}
                  >
                    {copiedId ? <Check size={13} /> : <Copy size={13} />}
                    <span>{copiedId ? "Copied" : "Copy Code"}</span>
                  </button>
                  <button
                    type="button"
                    className="stage-invite-btn secondary"
                    onClick={() => setShowInviteModal(true)}
                    title="Scan QR Invite on Phone"
                  >
                    <QrCode size={13} />
                    <span>QR Invite</span>
                  </button>
                </div>
              </div>

              <div className="stage-quick-grid">
                <button
                  type="button"
                  className="stage-quick-card"
                  onClick={() => handleActivityChange("watch")}
                >
                  <span className="stage-card-icon watch">
                    <Tv size={18} />
                  </span>
                  <div className="stage-card-body">
                    <strong>Watch Together</strong>
                    <span>Sync videos, YouTube &amp; magnets</span>
                  </div>
                </button>
                <button
                  type="button"
                  className="stage-quick-card"
                  onClick={() => handleActivityChange("music")}
                  title="Listen Together (Alt+3)"
                >
                  <span className="stage-card-icon music">
                    <Music size={18} />
                  </span>
                  <div className="stage-card-body">
                    <strong>Listen Together</strong>
                    <span>Shared queue &amp; spatial audio</span>
                  </div>
                </button>
                <button
                  type="button"
                  className="stage-quick-card"
                  onClick={() => handleActivityChange("whiteboard")}
                  title="Whiteboard & Draw & Guess (Alt+4)"
                >
                  <span className="stage-card-icon board">
                    <PenTool size={18} />
                  </span>
                  <div className="stage-card-body">
                    <strong>Whiteboard</strong>
                    <span>Infinite P2P canvas &amp; games</span>
                  </div>
                </button>
                <button
                  type="button"
                  className="stage-quick-card"
                  onClick={() => handleActivityChange("code")}
                  title="Code Together (Alt+5)"
                >
                  <span className="stage-card-icon code">
                    <Code2 size={18} />
                  </span>
                  <div className="stage-card-body">
                    <strong>Code Together</strong>
                    <span>Live multiplayer code space</span>
                  </div>
                </button>
              </div>
            </section>
          )}

          <Suspense
            fallback={
              <div className="activity-loading">
                Loading activity…
              </div>
            }
          >
            {visitedActivities.has("watch") && (
              <div
                className={`activity-slot ${currentActivity === "watch" ? "is-active" : "is-hidden"}`}
              >
                <WatchActivity
                  activitySync={activitySyncState}
                  isActive={currentActivity === "watch"}
                />
              </div>
            )}
            {visitedActivities.has("music") && (
              <div
                className={`activity-slot ${currentActivity === "music" ? "is-active" : "is-hidden"}`}
              >
                <MusicActivity
                  activitySync={activitySyncState}
                  onStartLocalStream={handleStartMusicStream}
                  onStopLocalStream={handleStopMusicStream}
                />
              </div>
            )}
            {visitedActivities.has("whiteboard") && (
              <div
                className={`activity-slot ${currentActivity === "whiteboard" ? "is-active" : "is-hidden"}`}
              >
                <WhiteboardActivity
                  activitySync={activitySyncState}
                  isActive={currentActivity === "whiteboard"}
                />
              </div>
            )}
            {visitedActivities.has("code") && (
              <div
                className={`activity-slot ${currentActivity === "code" ? "is-active" : "is-hidden"}`}
              >
                <CodeActivity />
              </div>
            )}
          </Suspense>

          {showChat && (
            <aside className="chat-panel">
              <div className="chat-panel-header">
                <span>Room Chat</span>
                <button
                  type="button"
                  className="icon-close-btn"
                  onClick={() => setShowChat(false)}
                  title="Close chat"
                >
                  <X size={15} />
                </button>
              </div>
              <div className="chat-messages">
                {chatMessages.length === 0 && (
                  <p className="chat-empty-hint">
                    No messages yet. Say hi or type <code>/help</code> for commands.
                  </p>
                )}
                {chatMessages.map((msg, i) => (
                  <div
                    key={msg.id || i}
                    className={`chat-message ${msg.fromId === "system" ? "system" : ""}`}
                  >
                    <div className="chat-message-meta">
                      <span className="chat-message-author">{msg.fromName}</span>
                      <span className="chat-message-time">{formatTimeShort(msg.timestamp)}</span>
                    </div>
                    <span className="chat-message-text">{msg.text}</span>
                    {msg.fileUrl && (
                      <a
                        href={msg.fileUrl}
                        download={msg.fileName}
                        className="chat-file-attachment"
                      >
                        <Download size={14} />
                        <span className="chat-file-name">{msg.fileName}</span>
                        <span className="chat-file-size">{formatBytes(msg.fileSize || 0)}</span>
                      </a>
                    )}
                  </div>
                ))}

                {Array.from(fileTransfers.values())
                  .filter((tf) => !tf.objectUrl)
                  .map((tf) => (
                    <div key={tf.id} className="chat-file-transfer">
                      <div className="transfer-info">
                        <span>Receiving: {tf.name}</span>
                        <span>{Math.round((tf.received / Math.max(1, tf.size)) * 100)}%</span>
                      </div>
                      <div className="transfer-progress-bar">
                        <div
                          className="transfer-progress-fill"
                          style={{ width: `${(tf.received / Math.max(1, tf.size)) * 100}%` }}
                        />
                      </div>
                    </div>
                  ))}
                <div ref={chatEndRef} />
              </div>

              {typingList.length > 0 && (
                <div className="chat-typing-bar">
                  {typingList.join(", ")} {typingList.length === 1 ? "is" : "are"} typing…
                </div>
              )}

              <div className="chat-input-area">
                <input
                  type="file"
                  id="chat-file-upload"
                  style={{ display: "none" }}
                  onChange={handleFileSend}
                />
                <label
                  htmlFor="chat-file-upload"
                  className="chat-attach-btn"
                  title="Send a file (P2P)"
                >
                  <Paperclip size={16} />
                </label>
                <input
                  ref={chatInputRef}
                  id="chat-input"
                  onChange={handleChatTyping}
                  onKeyDown={(e) => e.key === "Enter" && handleSendChat()}
                  placeholder="Message or /help…"
                />
                <button type="button" className="chat-send-btn" onClick={handleSendChat}>
                  Send
                </button>
              </div>
            </aside>
          )}

          {/* Floating Reactions Layer */}
          {reactions.length > 0 && (
            <div className="reactions-layer" aria-hidden="true">
              {reactions.map((r) => (
                <div
                  key={r.id}
                  className="floating-reaction"
                  style={{ left: `${r.leftPct}%` }}
                >
                  <span className="floating-reaction-emoji">{r.emoji}</span>
                  <span className="floating-reaction-sender">{r.sender}</span>
                </div>
              ))}
            </div>
          )}

          {/* Confetti Easter Egg Layer */}
          {confetti.length > 0 && (
            <div className="confetti-layer" aria-hidden="true">
              {confetti.map((c) => (
                <span
                  key={c.id}
                  className="confetti-piece"
                  style={{
                    left: `${c.leftPct}%`,
                    backgroundColor: c.color,
                    animationDelay: `${c.delayMs}ms`,
                    animationDuration: `${c.durationMs}ms`,
                    ["--drift" as string]: `${c.driftPx}px`,
                  }}
                />
              ))}
            </div>
          )}

          {currentActivity !== "none" && (
            <FloatingScreenShare
              shares={screenShares}
              dockedAllowed={false}
              onStopLocalShare={handleToggleScreenShare}
            />
          )}
        </div>

        <div className="bottom-bar">
          <InlineDevicePicker
            currentAudioInput={audioInputId}
            currentAudioOutput={audioOutputId}
            refreshKey={localStreamVersion}
            activeStream={localStreamRef.current}
            onAudioInputChange={async (deviceId) => {
              setAudioInputId(deviceId);
              try {
                const newAudioStream = await navigator.mediaDevices.getUserMedia({
                  audio: {
                    deviceId: { exact: deviceId },
                    echoCancellation: true,
                    noiseSuppression: true,
                    autoGainControl: true,
                  },
                });
                const newAudioTrack = newAudioStream.getAudioTracks()[0];
                if (!newAudioTrack) return;
                newAudioTrack.enabled = !useRoomStore.getState().isMuted;

                const existing = localStreamRef.current;
                if (existing) {
                  existing.getAudioTracks().forEach((t) => {
                    t.stop();
                    existing.removeTrack(t);
                  });
                  existing.addTrack(newAudioTrack);
                } else {
                  localStreamRef.current = newAudioStream;
                }
                webrtcRef.current?.setLocalStream(localStreamRef.current);
                setLocalStreamVersion((v) => v + 1);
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
              type="button"
              className={`control-btn ${isMuted ? "active" : ""}`}
              onClick={handleToggleMute}
              title={pttMode ? "Push-to-Talk active (hold Space)" : "Mute / Unmute (M)"}
            >
              {isMuted ? <MicOff size={18} /> : <Mic size={18} />}
              <span>{pttMode ? (pttTalking ? "Talking" : "Hold ␣") : isMuted ? "Unmute" : "Mute"}</span>
            </button>

            <button
              type="button"
              className={`control-btn ${pttMode ? "ptt-on" : ""}`}
              onClick={handleTogglePttMode}
              title="Toggle Push-to-Talk (Hold Space)"
            >
              <Radio size={18} />
              <span>PTT</span>
            </button>

            <button
              type="button"
              className={`control-btn ${isVideoOn ? "cam-on" : ""}`}
              onClick={handleToggleVideo}
              title="Toggle Camera (V)"
            >
              {isVideoOn ? <Video size={18} /> : <VideoOff size={18} />}
              <span>{isVideoOn ? "Cam On" : "Cam Off"}</span>
            </button>

            <ScreenShareControls
              isScreenSharing={isScreenSharing}
              options={screenOptions}
              onOptionsChange={handleScreenOptionsChange}
              onToggleShare={handleToggleScreenShare}
            />

            <div className="dock-popover-wrap" ref={reactionsWrapRef}>
              {showReactionsMenu && (
                <div className="dock-popover reactions-popover">
                  {QUICK_REACTIONS.map((emoji) => (
                    <button
                      key={emoji}
                      type="button"
                      className="reaction-choice-btn"
                      onClick={() => sendReaction(emoji)}
                    >
                      {emoji}
                    </button>
                  ))}
                  <button
                    type="button"
                    className="reaction-choice-btn"
                    title="Confetti!"
                    onClick={() => {
                      triggerConfetti(true);
                      broadcastRoomEvent({
                        type: "confetti",
                        fromName: participant?.displayName || "Someone",
                      });
                      setShowReactionsMenu(false);
                    }}
                  >
                    <Sparkles size={16} />
                  </button>
                </div>
              )}
              <button
                type="button"
                className={`control-btn ${showReactionsMenu ? "cam-on" : ""}`}
                onClick={() => {
                  setShowReactionsMenu((s) => !s);
                  setShowSoundboardMenu(false);
                }}
                title="Send Reaction"
              >
                <Smile size={18} />
                <span>React</span>
              </button>
            </div>

            <div className="dock-popover-wrap" ref={soundboardWrapRef}>
              {showSoundboardMenu && (
                <div className="dock-popover soundboard-popover">
                  <div className="dock-popover-title">Soundboard</div>
                  {SOUNDBOARD_ITEMS.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      className="soundboard-item-btn"
                      onClick={() => triggerSound(item.id, item.label)}
                    >
                      <span>{item.emoji}</span>
                      <span>{item.label}</span>
                    </button>
                  ))}

                  <div className="dock-popover-divider" />
                  <div className="dock-popover-title-row">
                    <span className="dock-popover-title">Ambient Soundscapes</span>
                    {Object.values(ambientLevels).some((v) => v > 0) && (
                      <button
                        type="button"
                        className="ambient-clear-btn"
                        onClick={() => {
                          stopAllAmbient();
                          setAmbientLevelsState(getAmbientLevels());
                        }}
                      >
                        Off
                      </button>
                    )}
                  </div>
                  <div className="ambient-sliders">
                    {AMBIENT_TRACKS.map((tr) => {
                      const val = ambientLevels[tr.id] ?? 0;
                      return (
                        <div key={tr.id} className="ambient-row">
                          <span className="ambient-label">
                            <span>{tr.emoji}</span>
                            <span>{tr.label}</span>
                          </span>
                          <input
                            type="range"
                            min={0}
                            max={1}
                            step={0.05}
                            value={val}
                            onChange={(e) => {
                              const next = parseFloat(e.target.value);
                              setAmbientLevel(tr.id, next);
                              setAmbientLevelsState(getAmbientLevels());
                            }}
                          />
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
              <button
                type="button"
                className={`control-btn ${showSoundboardMenu ? "cam-on" : ""}`}
                onClick={() => {
                  setShowSoundboardMenu((s) => !s);
                  setShowReactionsMenu(false);
                }}
                title="Soundboard"
              >
                <Volume2 size={18} />
                <span>Sounds</span>
              </button>
            </div>

            <button
              type="button"
              className="control-btn leave-btn"
              onClick={handleLeave}
              title="Leave Room"
              aria-label="Leave Room"
            >
              <LogOut size={18} />
              <span>Leave</span>
            </button>
          </div>
        </div>
      </main>

      {toast && <div className="kith-toast">{toast}</div>}
    </div>
  );
}

// ============================================
// Landing Page
// ============================================

function LandingPage({
  initialRoomId = "",
  initialError = "",
}: {
  initialRoomId?: string;
  initialError?: string;
}) {
  const [mode, setMode] = useState<"choose" | "create" | "join" | "created">(
    initialRoomId ? "join" : "choose"
  );
  const [roomName, setRoomName] = useState("");
  const [displayName, setDisplayName] = useState(
    () => (typeof localStorage !== "undefined" ? localStorage.getItem("kith-display-name") || "" : "")
  );
  const [joinRoomId, setJoinRoomId] = useState(initialRoomId);
  const [createdRoomId, setCreatedRoomId] = useState("");
  const [createdSession, setCreatedSession] = useState<CreateRoomResult | null>(null);
  const [error, setError] = useState(initialError);
  const [loading, setLoading] = useState(false);
  const [copiedCreated, setCopiedCreated] = useState(false);
  const [showConnModal, setShowConnModal] = useState(false);
  const [showCreatedQr, setShowCreatedQr] = useState(false);
  const [connCfg, setConnCfg] = useState(() => getConnectionConfig());
  const [lastRoom] = useState<{ roomId: string; roomName: string } | null>(() => {
    try {
      const raw = localStorage.getItem("kith-last-room");
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  });

  const setRoom = useRoomStore((s) => s.setRoom);

  useEffect(() => {
    setConnCfg(getConnectionConfig());
    if (initialRoomId) {
      setJoinRoomId(initialRoomId);
      setMode("join");
    }
    if (initialError) {
      setError(initialError);
    }
  }, [initialRoomId, initialError]);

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
      const result = await createRoomWithBackend(name, displayName.trim());
      setCreatedSession(result);
      setCreatedRoomId(result.room.id);
      setLoading(false);
      setMode("created");
    } catch (err: any) {
      setError(err?.message ?? "Failed to create room");
      setLoading(false);
    }
  };

  const handleContinueToRoom = async () => {
    if (createdSession) {
      setRoom(createdSession.room, createdSession.participant);
      if (getConnectionConfig().mode === "supabase") {
        import("@/services/roomService")
          .then(({ fetchRoom }) => fetchRoom(createdSession.room.id))
          .then((freshRoom) => {
            if (freshRoom) {
              setRoom(freshRoom, createdSession.participant);
            }
          })
          .catch(() => {});
      }
      return;
    }
    try {
      const result = await joinRoomWithBackend(createdRoomId, displayName.trim());
      setRoom(result.room, result.participant);
    } catch {
      window.location.href = `/?room=${createdRoomId}`;
    }
  };

  const handleJoin = async (overrideRoomId?: string) => {
    const targetId = (overrideRoomId ?? joinRoomId).trim();
    if (!displayName.trim()) {
      setJoinRoomId(targetId);
      setMode("join");
      setError("Please enter your name");
      return;
    }
    if (!targetId) {
      setError("Please enter a room code");
      return;
    }
    setLoading(true);
    setError("");
    localStorage.setItem("kith-display-name", displayName.trim());

    try {
      const result = await joinRoomWithBackend(targetId, displayName.trim());
      setConnCfg(getConnectionConfig());
      setRoom(result.room, result.participant);
    } catch (err: any) {
      setConnCfg(getConnectionConfig());
      setError(err?.message ?? "Failed to join room");
      setLoading(false);
    }
  };

  const connReady = isConfigReady(connCfg);

  return (
    <div className="landing">
      <div className="landing-card">
        <div className="landing-conn-bar">
          <button
            type="button"
            className="landing-conn-btn"
            onClick={() => setShowConnModal(true)}
            title="Switch between Instant P2P, BYO Supabase, Firebase, or Custom WebSocket"
          >
            <span className={`conn-dot ${connReady ? "" : "warn"}`} />
            <span>
              <strong>{BACKEND_META[connCfg.mode].shortLabel}</strong>
              {connReady ? " • Change" : " • Setup needed"}
            </span>
            <Settings2 size={13} />
          </button>
        </div>

        <div className="landing-logo">
          <div className="landing-emblem">
            <svg width="40" height="40" viewBox="0 0 24 24" fill="none" aria-hidden="true">
              <rect x="2" y="2" width="20" height="20" rx="6" fill="var(--accent)" />
              <circle cx="9.5" cy="12" r="3.2" stroke="white" strokeWidth="1.9" />
              <circle cx="14.5" cy="12" r="3.2" stroke="white" strokeWidth="1.9" strokeOpacity="0.85" />
            </svg>
          </div>
          <h1>Kith</h1>
          <p>A calm, instant room to watch, listen, and create together.</p>
        </div>

        {mode === "choose" && (
          <div className="landing-options">
            <button
              className="landing-btn primary"
              onClick={() => setMode("create")}
              disabled={loading}
            >
              <span>Create a Room</span>
              <ArrowRight size={16} />
            </button>
            <button
              className="landing-btn secondary"
              onClick={() => setMode("join")}
              disabled={loading}
            >
              Join with Code
            </button>

            {lastRoom?.roomId && (
              <button
                className="landing-recent-btn"
                onClick={() => void handleJoin(lastRoom.roomId)}
                disabled={loading}
              >
                <RotateCcw size={14} />
                <span>Rejoin “{lastRoom.roomName || "Last Room"}”</span>
              </button>
            )}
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
                {loading ? "Creating…" : "Create Room"}
              </button>
            </div>
          </div>
        )}

        {mode === "created" && (
          <div className="landing-form">
            <h3 className="created-title">Room Ready</h3>
            <p className="created-sub">
              Share this code or invite link so friends can jump straight in.
            </p>
            <div className="created-room-id">
              <code>{buildShareableRoomCode(createdRoomId, roomName.trim() || "Untitled Room")}</code>
              <button
                className="landing-btn secondary copy-room-btn"
                onClick={() => {
                  navigator.clipboard.writeText(
                    buildInviteUrl(createdRoomId, roomName.trim() || "Untitled Room")
                  );
                  setCopiedCreated(true);
                  setTimeout(() => setCopiedCreated(false), 1800);
                }}
              >
                {copiedCreated ? "Copied" : "Copy Link"}
              </button>
              <button
                type="button"
                className="landing-btn secondary copy-room-btn"
                onClick={() => setShowCreatedQr(true)}
                title="Show QR Code for Mobile"
              >
                <QrCode size={14} />
              </button>
            </div>
            <button className="landing-btn primary" onClick={handleContinueToRoom}>
              Enter Room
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
              autoFocus={!displayName}
              onKeyDown={(e) => e.key === "Enter" && handleJoin()}
            />
            <input
              type="text"
              placeholder="Room code or invite link"
              value={joinRoomId}
              onChange={(e) => setJoinRoomId(e.target.value)}
              autoFocus={Boolean(displayName)}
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
                onClick={() => handleJoin()}
                disabled={loading}
              >
                {loading ? "Joining…" : "Join Room"}
              </button>
            </div>
          </div>
        )}
      </div>

      <ConnectionSettingsModal
        open={showConnModal}
        onClose={() => setShowConnModal(false)}
        onSaved={(cfg) => {
          setConnCfg(cfg);
          setError("");
        }}
      />

      <InviteModal
        open={showCreatedQr}
        roomId={createdRoomId}
        roomName={roomName.trim() || "Untitled Room"}
        onClose={() => setShowCreatedQr(false)}
      />
    </div>
  );
}
