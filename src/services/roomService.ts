import { getSupabaseClient } from "@/lib/supabase";
import type { Participant, Room, RoomSettings } from "@/types";

function sb() {
  return getSupabaseClient();
}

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
      owner_display_name: displayName,
    })
    .select()
    .single();

  if (roomErr || !roomRow) throw roomErr ?? new Error("Failed to create room");

  const { data: ownerRow, error: ownerErr } = await sb()
    .from("participants")
    .insert({
      id: ownerId,
      room_id: roomRow.id,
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
  const room: Room = {
    id: roomRow.id,
    name: roomRow.name,
    ownerId: roomRow.owner_id,
    participants: [participant],
    settings: defaultSettings(),
    createdAt: Date.now(),
  };

  return { room, participant };
}

export async function joinRoom(roomId: string, displayName: string): Promise<JoinRoomResult> {
  const { data: roomRow, error: roomErr } = await sb()
    .from("rooms")
    .select("*")
    .eq("id", roomId)
    .single();

  if (roomErr || !roomRow) throw new Error("Room not found");

  const participantId =
    crypto.randomUUID?.() ||
    Math.random().toString(36).slice(2) + Date.now().toString(36);

  const { data: pRow, error: pErr } = await sb()
    .from("participants")
    .insert({
      id: participantId,
      room_id: roomId,
      display_name: displayName,
      color: randomColor(),
      role: "member",
      is_muted: false,
      is_video_on: false,
      is_screen_sharing: false,
    })
    .select()
    .single();

  if (pErr || !pRow) throw pErr ?? new Error("Failed to join room");

  const participant = mapParticipant(pRow);
  const participants = await fetchParticipants(roomId);

  const room: Room = {
    id: roomRow.id,
    name: roomRow.name,
    ownerId: roomRow.owner_id,
    participants,
    settings: defaultSettings(),
    createdAt: new Date(roomRow.created_at).getTime(),
  };

  return { room, participant };
}

export async function leaveRoom(participantId: string): Promise<void> {
  await sb().from("participants").delete().eq("id", participantId);
}

export async function fetchRoom(roomId: string): Promise<Room | null> {
  const { data: roomRow, error: roomErr } = await sb()
    .from("rooms")
    .select("*")
    .eq("id", roomId)
    .single();

  if (roomErr || !roomRow) return null;

  const participants = await fetchParticipants(roomId);

  return {
    id: roomRow.id,
    name: roomRow.name,
    ownerId: roomRow.owner_id,
    participants,
    settings: defaultSettings(),
    createdAt: new Date(roomRow.created_at).getTime(),
  };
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
  await sb().from("participants").update(updates).eq("id", participantId);
}

/** Presence heartbeat: refresh joined_at so other clients know we're still here. */
export async function touchPresence(participantId: string): Promise<void> {
  await sb().from("participants").update({ joined_at: new Date().toISOString() }).eq("id", participantId);
}

// ---- Helpers ----

function mapParticipant(row: any): Participant {
  return {
    id: row.id,
    displayName: row.display_name,
    color: row.color,
    joinedAt: new Date(row.joined_at).getTime(),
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
    maxParticipants: 20,
    allowScreenShare: true,
    allowRemoteControl: true,
  };
}
