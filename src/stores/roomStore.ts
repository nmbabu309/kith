import { create } from "zustand";
import type { Participant, Room, ActivityType } from "@/types";

// ---- Chat ----

export interface ChatMessage {
  fromId: string;
  fromName: string;
  text: string;
  timestamp: number;
  fileUrl?: string;
  fileName?: string;
  fileSize?: number;
}

// ---- Store Shape ----

interface RoomState {
  // Room
  room: Room | null;
  participant: Participant | null;
  isInRoom: boolean;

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
}

interface RoomActions {
  // Room
  setRoom: (room: Room, participant: Participant) => void;
  clearRoom: () => void;
  updateParticipants: (participants: Participant[]) => void;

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

  // Full reset
  reset: () => void;
}

const initialState: RoomState = {
  room: null,
  participant: null,
  isInRoom: false,
  isMuted: false,
  isVideoOn: false,
  isScreenSharing: false,
  currentActivity: "none",
  chatMessages: [],
  remoteControlRequest: null,
  connectionStatus: "disconnected",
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

  // ---- Media ----

  setMuted: (muted) => set({ isMuted: muted }),

  setVideoOn: (videoOn) => set({ isVideoOn: videoOn }),

  setScreenSharing: (sharing) => set({ isScreenSharing: sharing }),

  // ---- Activity ----

  setActivity: (activity) => set({ currentActivity: activity }),

  // ---- Chat ----

  addChatMessage: (msg) =>
    set((state) => ({
      chatMessages: [...state.chatMessages, msg],
    })),

  clearChat: () => set({ chatMessages: [] }),

  // ---- Remote control ----

  setRemoteControlRequest: (req) => set({ remoteControlRequest: req }),

  // ---- Connection ----

  setConnectionStatus: (status) => set({ connectionStatus: status }),

  // ---- Reset ----

  reset: () => set({ ...initialState }),
}));
