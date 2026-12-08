import { getSupabaseClient, initSupabase } from "@/lib/supabase";
import {
  createRoom as createSupabaseRoom,
  joinRoom as joinSupabaseRoom,
  leaveRoom as leaveSupabaseRoom,
  fetchRoom as fetchSupabaseRoom,
  setRoomLocked as setSupabaseRoomLocked,
  updateParticipantStatus as updateSupabaseParticipantStatus,
  mapParticipant,
  type CreateRoomResult,
} from "@/services/roomService";
import { P2PSignalingService } from "@/services/signaling/P2PSignalingService";
import { FirebaseSignalingService } from "@/services/signaling/FirebaseSignalingService";
import { WebSocketSignalingService } from "@/services/signaling/WebSocketSignalingService";
import { SupabaseSignalingService } from "@/services/signaling/SupabaseSignalingService";
import type { ISignalingService } from "@/services/signaling/types";
import type { WebRTCManager } from "@/services/webrtc/WebRTCManager";
import { useRoomStore } from "@/stores/roomStore";
import { playUiCue } from "@/utils/audioFx";
import type { Participant, Room } from "@/types";
import {
  getConnectionConfig,
  saveConnectionConfig,
  isConfigReady,
  normalizeFirebaseUrl,
  parseInviteInput,
} from "./connectionConfig";

export type { CreateRoomResult };

const COLORS = [
  "#6366f1",
  "#ec4899",
  "#14b8a6",
  "#f59e0b",
  "#8b5cf6",
  "#06b6d4",
  "#10b981",
  "#f43f5e",
];

function generateId(): string {
  return (
    crypto.randomUUID?.() ||
    Math.random().toString(36).slice(2, 10) + Date.now().toString(36)
  );
}

function generateRoomCode(): string {
  const alphabet = "23456789abcdefghjkmnpqrstuvwxyz";
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  let out = "";
  for (let i = 0; i < 8; i++) {
    if (i === 4) out += "-";
    out += alphabet[bytes[i] % alphabet.length];
  }
  return out;
}

function makeParticipant(displayName: string, role: "owner" | "member"): Participant {
  return {
    id: generateId(),
    displayName: displayName.trim(),
    color: COLORS[Math.floor(Math.random() * COLORS.length)],
    joinedAt: Date.now(),
    isMuted: false,
    isVideoOn: false,
    isScreenSharing: false,
    role,
  };
}

function defaultRoomSettings() {
  return {
    isLocked: false,
    maxParticipants: 16,
    allowScreenShare: true,
    allowRemoteControl: true,
  };
}

function ensureSupabaseInitialized(cfg = getConnectionConfig()) {
  if (!cfg.supabaseUrl || !cfg.supabaseKey) {
    throw new Error("Supabase URL and Anon Key are not configured.");
  }
  initSupabase(cfg.supabaseUrl, cfg.supabaseKey);
}

export function createSignalingService(participantId: string): ISignalingService {
  const cfg = getConnectionConfig();
  switch (cfg.mode) {
    case "supabase":
      ensureSupabaseInitialized(cfg);
      return new SupabaseSignalingService(participantId);
    case "firebase":
      return new FirebaseSignalingService(participantId, cfg.firebaseUrl);
    case "ws":
      return new WebSocketSignalingService(participantId, cfg.wsUrl);
    case "p2p":
    default:
      return new P2PSignalingService(participantId);
  }
}

export async function createRoomWithBackend(
  roomName: string,
  displayName: string
): Promise<CreateRoomResult> {
  const cfg = getConnectionConfig();
  if (!isConfigReady(cfg)) {
    throw new Error("Connection setup is incomplete. Open Connection Settings or switch to Instant P2P.");
  }

  if (cfg.mode === "supabase") {
    ensureSupabaseInitialized(cfg);
    return createSupabaseRoom(roomName, displayName);
  }

  const roomId = generateRoomCode();
  const participant = makeParticipant(displayName, "owner");
  const room: Room = {
    id: roomId,
    name: roomName.trim() || "Untitled Room",
    ownerId: participant.id,
    participants: [participant],
    settings: defaultRoomSettings(),
    createdAt: Date.now(),
  };

  if (cfg.mode === "firebase") {
    const base = normalizeFirebaseUrl(cfg.firebaseUrl || "");
    const encRoom = encodeURIComponent(roomId);
    const metaPayload = {
      id: room.id,
      name: room.name,
      ownerId: room.ownerId,
      settings: room.settings,
      createdAt: room.createdAt,
    };
    const [metaRes, partRes] = await Promise.all([
      fetch(`${base}/kith/rooms/${encRoom}/meta.json`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(metaPayload),
      }),
      fetch(
        `${base}/kith/rooms/${encRoom}/participants/${encodeURIComponent(participant.id)}.json`,
        {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ...participant, lastSeen: Date.now() }),
        }
      ),
    ]);
    if (!metaRes.ok || !partRes.ok) {
      throw new Error("Failed to write room to Firebase Realtime Database. Check URL & rules.");
    }
  }

  return { room, participant };
}

export async function joinRoomWithBackend(
  rawIdOrToken: string,
  displayName: string
): Promise<CreateRoomResult> {
  const parsed = parseInviteInput(rawIdOrToken);
  const roomId = parsed.roomId.trim();
  if (!roomId) {
    throw new Error("Please enter a room ID or team invite link.");
  }

  // If invite link/code carries backend credentials, adopt them automatically for 1-click joining
  if (parsed.config) {
    saveConnectionConfig(parsed.config);
  }

  const cfg = getConnectionConfig();
  if (!isConfigReady(cfg)) {
    throw new Error("This backend needs setup credentials, or switch to Instant P2P.");
  }

  if (cfg.mode === "supabase") {
    ensureSupabaseInitialized(cfg);
    return joinSupabaseRoom(roomId, displayName);
  }

  const participant = makeParticipant(displayName, "member");

  if (cfg.mode === "firebase") {
    const base = normalizeFirebaseUrl(cfg.firebaseUrl || "");
    const encRoom = encodeURIComponent(roomId);
    const existingRes = await fetch(`${base}/kith/rooms/${encRoom}.json`);
    if (!existingRes.ok) {
      throw new Error("Failed to reach Firebase Realtime Database.");
    }
    const existing = (await existingRes.json()) as {
      meta?: Partial<Room>;
      participants?: Record<string, Participant & { lastSeen?: number }>;
    } | null;

    if (existing?.meta?.settings?.isLocked) {
      throw new Error("This room is locked by the host.");
    }

    const now = Date.now();
    const activePeers = Object.values(existing?.participants || {}).filter(
      (p) => p && p.id && (!p.lastSeen || now - p.lastSeen < 90_000)
    );

    await fetch(
      `${base}/kith/rooms/${encRoom}/participants/${encodeURIComponent(participant.id)}.json`,
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...participant, lastSeen: now }),
      }
    );

    const participants = [...activePeers.filter((p) => p.id !== participant.id), participant];
    const room: Room = {
      id: roomId,
      name: existing?.meta?.name || parsed.roomName || `Room ${roomId}`,
      ownerId: existing?.meta?.ownerId || participant.id,
      participants,
      settings: existing?.meta?.settings || defaultRoomSettings(),
      createdAt: existing?.meta?.createdAt || now,
    };

    if (!existing?.meta) {
      await fetch(`${base}/kith/rooms/${encRoom}/meta.json`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: room.id,
          name: room.name,
          ownerId: room.ownerId,
          settings: room.settings,
          createdAt: room.createdAt,
        }),
      });
    }

    return { room, participant };
  }

  // P2P & Custom WebSocket modes create/join dynamically by room code
  const room: Room = {
    id: roomId,
    name: parsed.roomName || `Room ${roomId}`,
    ownerId: participant.id,
    participants: [participant],
    settings: defaultRoomSettings(),
    createdAt: Date.now(),
  };

  return { room, participant };
}

export async function leaveRoomWithBackend(
  roomId: string | undefined,
  participantId: string
): Promise<void> {
  const cfg = getConnectionConfig();
  if (cfg.mode === "supabase") {
    ensureSupabaseInitialized(cfg);
    await leaveSupabaseRoom(participantId);
  } else if (cfg.mode === "firebase" && roomId && cfg.firebaseUrl) {
    const base = normalizeFirebaseUrl(cfg.firebaseUrl);
    await fetch(
      `${base}/kith/rooms/${encodeURIComponent(roomId)}/participants/${encodeURIComponent(
        participantId
      )}.json`,
      { method: "DELETE" }
    ).catch(() => {});
  }
}

export async function setRoomLockedWithBackend(
  roomId: string,
  isLocked: boolean
): Promise<void> {
  const cfg = getConnectionConfig();
  if (cfg.mode === "supabase") {
    ensureSupabaseInitialized(cfg);
    await setSupabaseRoomLocked(roomId, isLocked);
  } else if (cfg.mode === "firebase" && cfg.firebaseUrl) {
    const base = normalizeFirebaseUrl(cfg.firebaseUrl);
    await fetch(`${base}/kith/rooms/${encodeURIComponent(roomId)}/meta/settings.json`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ isLocked }),
    });
  }
}

export async function updateParticipantStatusWithBackend(
  participantId: string,
  status: { is_muted?: boolean; is_video_on?: boolean; is_screen_sharing?: boolean }
): Promise<void> {
  const cfg = getConnectionConfig();
  if (cfg.mode === "supabase") {
    ensureSupabaseInitialized(cfg);
    await updateSupabaseParticipantStatus(participantId, status);
  } else if (cfg.mode === "firebase" && cfg.firebaseUrl) {
    const roomId = useRoomStore.getState().room?.id;
    if (!roomId) return;
    const base = normalizeFirebaseUrl(cfg.firebaseUrl);
    const patch: Record<string, any> = { lastSeen: Date.now() };
    if (typeof status.is_muted === "boolean") patch.isMuted = status.is_muted;
    if (typeof status.is_video_on === "boolean") patch.isVideoOn = status.is_video_on;
    if (typeof status.is_screen_sharing === "boolean") {
      patch.isScreenSharing = status.is_screen_sharing;
    }
    await fetch(
      `${base}/kith/rooms/${encodeURIComponent(roomId)}/participants/${encodeURIComponent(
        participantId
      )}.json`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      }
    ).catch(() => {});
  }
}

export function subscribeRoomRoster(
  roomId: string,
  signaling: ISignalingService | null,
  webrtcRef: { current: WebRTCManager | null }
): () => void {
  const cfg = getConnectionConfig();

  if (cfg.mode === "supabase") {
    const supabase = getSupabaseClient();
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
        async (payload: any) => {
          const store = useRoomStore.getState();
          if (payload.eventType === "DELETE" && payload.old?.id) {
            store.removeParticipant(payload.old.id);
            return;
          }
          if (
            (payload.eventType === "INSERT" || payload.eventType === "UPDATE") &&
            payload.new?.id &&
            store.room
          ) {
            const mapped = mapParticipant(payload.new);
            store.upsertParticipant(mapped);
            const myId = store.participant?.id;
            if (mapped.id !== myId && payload.eventType === "INSERT") {
              playUiCue("join");
              webrtcRef.current?.addExistingPeers([mapped.id]);
            }
            return;
          }

          const updated = await fetchSupabaseRoom(roomId);
          if (updated) {
            if (store.participant) {
              const freshSelf =
                updated.participants.find((p) => p.id === store.participant!.id) ??
                store.participant;
              store.setRoom(updated, freshSelf);
            }
            if (webrtcRef.current && updated.participants) {
              const myId = store.participant?.id;
              const peerIds = updated.participants
                .filter((p) => p.id !== myId)
                .map((p) => p.id);
              if (peerIds.length > 0) {
                webrtcRef.current.addExistingPeers(peerIds);
              }
            }
          }
        }
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }

  if (cfg.mode === "firebase" && cfg.firebaseUrl) {
    const base = normalizeFirebaseUrl(cfg.firebaseUrl);
    const encRoom = encodeURIComponent(roomId);
    const es = new EventSource(`${base}/kith/rooms/${encRoom}/participants.json`);
    const knownPeers = new Set<string>();

    const syncFirebaseMap = (rawMap: Record<string, Participant> | null) => {
      const store = useRoomStore.getState();
      const myId = store.participant?.id;
      const list = rawMap ? Object.values(rawMap).filter((p) => p && p.id) : [];
      if (store.participant && !list.some((p) => p.id === store.participant!.id)) {
        list.push(store.participant);
      }
      store.updateParticipants(list);

      const newPeerIds: string[] = [];
      for (const p of list) {
        if (p.id !== myId && !knownPeers.has(p.id)) {
          knownPeers.add(p.id);
          newPeerIds.push(p.id);
        }
      }
      if (newPeerIds.length > 0) {
        playUiCue("join");
        webrtcRef.current?.addExistingPeers(newPeerIds);
      }
    };

    const refreshSnapshot = async () => {
      try {
        const res = await fetch(`${base}/kith/rooms/${encRoom}/participants.json`);
        if (res.ok) {
          const data = (await res.json()) as Record<string, Participant> | null;
          syncFirebaseMap(data);
        }
      } catch {
        /* ignore */
      }
    };

    const onEvent = (e: Event) => {
      try {
        const msg = JSON.parse((e as MessageEvent).data) as { path: string; data: any };
        if (msg.path === "/") {
          syncFirebaseMap(msg.data);
        } else {
          void refreshSnapshot();
        }
      } catch {
        /* ignore */
      }
    };

    es.addEventListener("put", onEvent);
    es.addEventListener("patch", onEvent);

    const heartbeat = setInterval(() => {
      const me = useRoomStore.getState().participant;
      if (!me) return;
      void fetch(
        `${base}/kith/rooms/${encRoom}/participants/${encodeURIComponent(me.id)}.json`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ lastSeen: Date.now() }),
        }
      ).catch(() => {});
    }, 20_000);

    return () => {
      clearInterval(heartbeat);
      es.close();
    };
  }

  // P2P & WebSocket modes derive live roster from signaling presence events
  if (!signaling) return () => {};
  const unsub = signaling.onMessage((msg: any) => {
    const store = useRoomStore.getState();
    const myId = store.participant?.id;
    if (msg.type === "participant_joined" && msg.participant?.id) {
      const joined = msg.participant as Participant;
      if (joined.id !== myId) {
        const already = store.room?.participants.some((p) => p.id === joined.id);
        store.upsertParticipant(joined);
        if (!already) playUiCue("join");
      }
    } else if (msg.type === "participant_left" && msg.participantId) {
      store.removeParticipant(msg.participantId);
    }
  });

  return unsub;
}
