import { ensureAuthSession, getSupabaseClient } from "@/lib/supabase";
import type { Participant, Room, RoomSettings } from "@/types";

function sb() {
  return getSupabaseClient();
}

export const DEFAULT_MAX_PARTICIPANTS = 5;

// ---- Room operations (pure async, no internal state) ----

export interface CreateRoomResult {
  room: Room;
  participant: Participant;
}

export interface JoinRoomResult {
  room: Room;
  participant: Participant;
}

export async function createRoom(name: string, displayName: string): Promise<CreateRoomResult> {
  const session = await ensureAuthSession();

  const ownerId =
    crypto.randomUUID?.() ||
    Math.random().toString(36).slice(2) + Date.now().toString(36);
  const roomId =
    crypto.randomUUID?.() ||
    Math.random().toString(36).slice(2) + Date.now().toString(36);

  const { data: roomRow, error: roomErr } = await sb()
    .from("rooms")
    .insert({
      id: roomId,
      name,
      owner_id: ownerId,
      owner_user_id: session.user.id,
      owner_display_name: displayName,
      is_locked: false,
      max_participants: DEFAULT_MAX_PARTICIPANTS,
    })
    .select()
    .single();

  if (roomErr || !roomRow) throw roomErr ?? new Error("Failed to create room");

  const { data: ownerRow, error: ownerErr } = await sb()
    .from("participants")
    .insert({
      id: ownerId,
      room_id: roomRow.id,
      user_id: session.user.id,
      display_name: displayName,
      color: randomColor(),
      role: "owner",
      is_muted: false,
      is_video_on: false,
      is_screen_sharing: false,
    })
    .select()
    .single();

  if (ownerErr || !ownerRow) throw ownerErr ?? new Error("Failed to create owner participant");

  const participant = mapParticipant(ownerRow);
  const room = mapRoom(roomRow, [participant]);

  return { room, participant };
}

export async function joinRoom(roomId: string, displayName: string): Promise<JoinRoomResult> {
  await ensureAuthSession();

  const participantId =
    crypto.randomUUID?.() ||
    Math.random().toString(36).slice(2) + Date.now().toString(36);

  const { data: pRow, error: joinErr } = await sb().rpc("join_room_by_id", {
    p_room_id: roomId,
    p_participant_id: participantId,
    p_display_name: displayName,
    p_color: randomColor(),
  });

  if (joinErr || !pRow) {
    throw new Error(joinErr?.message || "Room not found");
  }

  const participant = mapParticipant(pRow);
  const room = await fetchRoom(roomId);
  if (!room) {
    throw new Error("Failed to load room details after joining");
  }

  return { room, participant };
}

export async function leaveRoom(participantId: string): Promise<void> {
  await sb().from("participants").delete().eq("id", participantId);
}

export async function setRoomLocked(roomId: string, isLocked: boolean): Promise<void> {
  const { error } = await sb()
    .from("rooms")
    .update({ is_locked: isLocked, last_active_at: new Date().toISOString() })
    .eq("id", roomId);
  if (error) throw error;
}

export async function fetchRoom(roomId: string): Promise<Room | null> {
  const { data: roomRow, error: roomErr } = await sb()
    .from("rooms")
    .select("*")
    .eq("id", roomId)
    .single();

  if (roomErr || !roomRow) return null;

  const participants = await fetchParticipants(roomId);
  return mapRoom(roomRow, participants);
}

export async function fetchParticipants(roomId: string): Promise<Participant[]> {
  const { data, error } = await sb()
    .from("participants")
    .select("*")
    .eq("room_id", roomId)
    .order("joined_at", { ascending: true });

  if (error || !data) return [];

  return data.map(mapParticipant);
}

export async function updateParticipantStatus(
  participantId: string,
  updates: {
    is_muted?: boolean;
    is_video_on?: boolean;
    is_screen_sharing?: boolean;
    display_name?: string;
  }
): Promise<void> {
  await sb()
    .from("participants")
    .update({ ...updates, last_seen_at: new Date().toISOString() })
    .eq("id", participantId);
}

/** Presence heartbeat: refresh last_seen_at so other clients know we're still here. */
export async function touchPresence(participantId: string): Promise<void> {
  const now = new Date().toISOString();
  await sb()
    .from("participants")
    .update({ last_seen_at: now })
    .eq("id", participantId);
}

export async function cleanupStaleParticipants(roomId: string): Promise<void> {
  await sb().rpc("cleanup_stale_participants", { p_room_id: roomId });
}

// ---- Helpers ----

function mapRoom(row: any, participants: Participant[]): Room {
  return {
    id: row.id,
    name: row.name,
    ownerId: row.owner_id,
    participants,
    settings: {
      ...defaultSettings(),
      isLocked: Boolean(row.is_locked),
      maxParticipants: row.max_participants ?? DEFAULT_MAX_PARTICIPANTS,
    },
    createdAt: new Date(row.created_at).getTime(),
  };
}

function mapParticipant(row: any): Participant {
  const seen = row.last_seen_at || row.joined_at;
  return {
    id: row.id,
    displayName: row.display_name,
    color: row.color,
    joinedAt: new Date(seen).getTime(),
    isMuted: row.is_muted,
    isVideoOn: row.is_video_on,
    isScreenSharing: row.is_screen_sharing,
    role: row.role,
  };
}

const COLORS = [
  "#6366f1", "#8b5cf6", "#ec4899", "#f43f5e",
  "#f97316", "#eab308", "#22c55e", "#14b8a6",
  "#06b6d4", "#3b82f6",
];

function randomColor(): string {
  return COLORS[Math.floor(Math.random() * COLORS.length)];
}

function defaultSettings(): RoomSettings {
  return {
    isLocked: false,
    maxParticipants: DEFAULT_MAX_PARTICIPANTS,
    allowScreenShare: true,
    allowRemoteControl: false,
  };
}
