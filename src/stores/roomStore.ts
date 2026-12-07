import { create } from "zustand";
import type { Participant, Room, ActivityType } from "@/types";

// ---- Chat ----

export interface ChatMessage {
  id?: string;
  fromId: string;
  fromName: string;
  text: string;
  timestamp: number;
  fileUrl?: string;
  fileName?: string;
  fileSize?: number;
}

export interface MusicState {
  url: string;
  title?: string;
  playing: boolean;
  time: number;
  duration: number;
  isLocalFile: boolean;
  hostId: string | null;
  seekTo?: number | null;
}

// ---- Store Shape ----

interface RoomState {
  // Room
  room: Room | null;
  participant: Participant | null;
  isInRoom: boolean;

  // Music
  musicState: MusicState;

  // Media
  isMuted: boolean;
  isVideoOn: boolean;
  isScreenSharing: boolean;

  // Activity
  currentActivity: ActivityType;

  // Chat
  chatMessages: ChatMessage[];

  // Remote control
  remoteControlRequest: { fromId: string; fromName: string } | null;

  // Connection
  connectionStatus: "connected" | "connecting" | "disconnected" | "reconnecting";

  // Audio controls (per-peer gain 0..2, spatial stereo panning)
  participantVolumes: Record<string, number>;
  spatialAudioEnabled: boolean;
}

interface RoomActions {
  // Room
  setRoom: (room: Room, participant: Participant) => void;
  clearRoom: () => void;
  updateParticipants: (participants: Participant[]) => void;
  upsertParticipant: (participant: Participant) => void;
  updateParticipantFields: (participantId: string, fields: Partial<Participant>) => void;
  removeParticipant: (participantId: string) => void;

  // Music
  setMusicState: (update: Partial<MusicState>) => void;

  // Media
  setMuted: (muted: boolean) => void;
  setVideoOn: (videoOn: boolean) => void;
  setScreenSharing: (sharing: boolean) => void;

  // Activity
  setActivity: (activity: ActivityType) => void;

  // Chat
  addChatMessage: (msg: ChatMessage) => void;
  clearChat: () => void;

  // Remote control
  setRemoteControlRequest: (req: { fromId: string; fromName: string } | null) => void;

  // Connection
  setConnectionStatus: (status: RoomState["connectionStatus"]) => void;

  // Audio controls
  setParticipantVolume: (participantId: string, volume: number) => void;
  setSpatialAudioEnabled: (enabled: boolean) => void;

  // Full reset
  reset: () => void;
}

const initialState: RoomState = {
  room: null,
  participant: null,
  isInRoom: false,
  musicState: {
    url: "",
    title: "",
    playing: false,
    time: 0,
    duration: 0,
    isLocalFile: false,
    hostId: null,
    seekTo: null,
  },
  isMuted: false,
  isVideoOn: false,
  isScreenSharing: false,
  currentActivity: "none",
  chatMessages: [],
  remoteControlRequest: null,
  connectionStatus: "disconnected",
  participantVolumes: {},
  spatialAudioEnabled: false,
};

export const useRoomStore = create<RoomState & RoomActions>((set, get) => ({
  ...initialState,

  // ---- Room ----

  setRoom: (room, participant) =>
    set({
      room,
      participant,
      isInRoom: true,
      connectionStatus: "connected",
    }),

  clearRoom: () =>
    set({
      ...initialState,
    }),

  updateParticipants: (participants) =>
    set((state) => {
      if (!state.room) return state;
      return {
        room: { ...state.room, participants },
      };
    }),

  upsertParticipant: (incoming) =>
    set((state) => {
      if (!state.room) return state;
      const exists = state.room.participants.some((p) => p.id === incoming.id);
      const participants = exists
        ? state.room.participants.map((p) => (p.id === incoming.id ? incoming : p))
        : [...state.room.participants, incoming];
      const participant =
        state.participant?.id === incoming.id ? incoming : state.participant;
      return {
        room: { ...state.room, participants },
        participant,
      };
    }),

  updateParticipantFields: (participantId, fields) =>
    set((state) => {
      if (!state.room) return state;
      const participants = state.room.participants.map((p) =>
        p.id === participantId ? { ...p, ...fields } : p
      );
      const participant =
        state.participant?.id === participantId
          ? { ...state.participant, ...fields }
          : state.participant;
      return {
        room: { ...state.room, participants },
        participant,
      };
    }),

  removeParticipant: (participantId) =>
    set((state) => {
      if (!state.room) return state;
      return {
        room: {
          ...state.room,
          participants: state.room.participants.filter(p => p.id !== participantId)
        }
      };
    }),

  // ---- Music ----
  setMusicState: (update) => 
    set((state) => ({ musicState: { ...state.musicState, ...update } })),

  // ---- Media ----

  setMuted: (muted) => set({ isMuted: muted }),

  setVideoOn: (videoOn) => set({ isVideoOn: videoOn }),

  setScreenSharing: (sharing) => set({ isScreenSharing: sharing }),

  // ---- Activity ----

  setActivity: (activity) => set({ currentActivity: activity }),

  // ---- Chat ----

  addChatMessage: (msg) =>
    set((state) => {
      if (msg.id && state.chatMessages.some((m) => m.id === msg.id)) {
        return state;
      }
      return {
        chatMessages: [...state.chatMessages, msg],
      };
    }),

  clearChat: () => set({ chatMessages: [] }),

  // ---- Remote control ----

  setRemoteControlRequest: (req) => set({ remoteControlRequest: req }),

  // ---- Connection ----

  setConnectionStatus: (status) => set({ connectionStatus: status }),

  // ---- Audio controls ----

  setParticipantVolume: (participantId, volume) =>
    set((state) => ({
      participantVolumes: {
        ...state.participantVolumes,
        [participantId]: Math.max(0, Math.min(2, volume)),
      },
    })),

  setSpatialAudioEnabled: (enabled) => set({ spatialAudioEnabled: enabled }),

  // ---- Reset ----

  reset: () => set({ ...initialState }),
}));
