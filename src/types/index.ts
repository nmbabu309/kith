export interface Participant {
  id: string;
  displayName: string;
  color: string;
  joinedAt: number;
  isMuted: boolean;
  isVideoOn: boolean;
  isScreenSharing: boolean;
  role: "owner" | "moderator" | "member";
}

export interface RoomSettings {
  isLocked: boolean;
  maxParticipants: number;
  allowScreenShare: boolean;
  allowRemoteControl: boolean;
}

export interface Room {
  id: string;
  name: string;
  ownerId: string;
  participants: Participant[];
  settings: RoomSettings;
  createdAt: number;
}

export type ScreenShareQuality = "720p" | "1080p" | "original";
export type ScreenShareFps = 30 | 60;
export type ScreenShareContentMode = "detail" | "motion";

export interface ScreenShareOptions {
  quality: ScreenShareQuality;
  fps: ScreenShareFps;
  audio: boolean;
  contentMode: ScreenShareContentMode;
}

export type ActivityType = "none" | "watch" | "music" | "whiteboard" | "code" | "game";

export interface ActivityState {
  type: ActivityType;
  data: Record<string, any>;
}

export interface WebRTCPeer {
  id: string;
  displayName: string;
  stream?: MediaStream;
  screenStream?: MediaStream;
}

export type SignalingMessage =
  | { type: "connected"; participantId: string }
  | { type: "room_created"; room: Room; participant: Participant }
  | { type: "room_joined"; room: Room; participant: Participant }
  | { type: "left_room" }
  | { type: "room_state"; room: Room }
  | { type: "error"; message: string }
  | { type: "webrtc_signal"; fromId: string; fromName: string; signal: any }
  | { type: "activity_event"; fromId: string; fromName: string; activity: string; event: any }
  | { type: "remote_control_request"; fromId: string; fromName: string }
  | { type: "remote_control_response"; targetId: string; targetName: string; accepted: boolean }
  | { type: "remote_control_started"; controllerId: string; targetId: string }
  | { type: "remote_input"; fromId: string; input: any }
  | { type: "chat_message"; fromId: string; fromName: string; text: string; timestamp: number }
  | { type: "ping" }
  | { type: "pong" };
