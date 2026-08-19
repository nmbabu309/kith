import { WebSocketServer, WebSocket } from "ws";
import { randomUUID } from "crypto";
import { createServer } from "http";

// ---- Types ----

type Role = "owner" | "moderator" | "member";

interface Participant {
  id: string;
  displayName: string;
  color: string;
  joinedAt: number;
  isMuted: boolean;
  isVideoOn: boolean;
  isScreenSharing: boolean;
  role: Role;
}

interface Room {
  id: string;
  name: string;
  ownerId: string;
  participants: Map<string, Participant>;
  createdAt: number;
  settings: RoomSettings;
}

interface RoomSettings {
  isLocked: boolean;
  maxParticipants: number;
  allowScreenShare: boolean;
  allowRemoteControl: boolean;
}

interface ClientConnection {
  ws: WebSocket;
  roomId: string | null;
  participantId: string;
  displayName: string;
  isAlive: boolean;
}

// ---- Constants ----

const PORT = process.env.PORT ? parseInt(process.env.PORT) : 8080;
const COLORS = [
  "#6366f1", "#8b5cf6", "#ec4899", "#f43f5e",
  "#f97316", "#eab308", "#22c55e", "#14b8a6",
  "#06b6d4", "#3b82f6",
];
const MAX_PARTICIPANTS = 20;
const HEARTBEAT_INTERVAL = 30_000;
const HEARTBEAT_TIMEOUT = 60_000;

// ---- State ----

const rooms = new Map<string, Room>();
const connections = new Map<string, ClientConnection>();
let heartbeatTimer: NodeJS.Timeout;

// ---- Helpers ----

function generateRoomId(): string {
  const id = randomUUID().replace(/-/g, "").slice(0, 8);
  return `kith-${id}`;
}

function randomColor(): string {
  return COLORS[Math.floor(Math.random() * COLORS.length)];
}

function getRoom(roomId: string): Room | undefined {
  return rooms.get(roomId);
}

function createRoom(name: string, owner: Participant): Room {
  const room: Room = {
    id: generateRoomId(),
    name,
    ownerId: owner.id,
    participants: new Map([[owner.id, owner]]),
    createdAt: Date.now(),
    settings: {
      isLocked: false,
      maxParticipants: MAX_PARTICIPANTS,
      allowScreenShare: true,
      allowRemoteControl: true,
    },
  };
  rooms.set(room.id, room);
  return room;
}

function joinRoom(roomId: string, participant: Participant): Room | null {
  const room = rooms.get(roomId);
  if (!room) return null;
  if (room.participants.size >= room.settings.maxParticipants) return null;
  if (room.settings.isLocked) return null;
  room.participants.set(participant.id, participant);
  return room;
}

function leaveRoom(roomId: string, participantId: string): void {
  const room = rooms.get(roomId);
  if (!room) return;
  room.participants.delete(participantId);
  if (room.participants.size === 0) {
    rooms.delete(roomId);
  }
}

function broadcastToRoom(roomId: string, message: any, excludeId?: string): void {
  const room = rooms.get(roomId);
  if (!room) return;
  for (const [pid, p] of room.participants) {
    if (pid === excludeId) continue;
    const conn = connections.get(pid);
    if (conn && conn.ws.readyState === WebSocket.OPEN) {
      conn.ws.send(JSON.stringify(message));
    }
  }
}

function broadcastRoomState(roomId: string, excludeId?: string): void {
  const room = rooms.get(roomId);
  if (!room) return;
  const participants = Array.from(room.participants.values());
  broadcastToRoom(roomId, {
    type: "room_state",
    room: {
      id: room.id,
      name: room.name,
      ownerId: room.ownerId,
      participants,
      settings: room.settings,
    },
  }, excludeId);
}

function sendToClient(participantId: string, message: any): void {
  const conn = connections.get(participantId);
  if (conn && conn.ws.readyState === WebSocket.OPEN) {
    conn.ws.send(JSON.stringify(message));
  }
}

// ---- WebSocket Server ----

const server = createServer();
const wss = new WebSocketServer({ server });

wss.on("connection", (ws: WebSocket, req) => {
  const participantId = randomUUID();
  let currentRoomId: string | null = null;

  const conn: ClientConnection = {
    ws,
    roomId: null,
    participantId,
    displayName: "",
    isAlive: true,
  };

  ws.on("message", (data: Buffer) => {
    try {
      const msg = JSON.parse(data.toString());
      handleMessage(conn, msg);
    } catch (err) {
      console.error("Failed to parse message:", err);
    }
  });

  ws.on("close", () => {
    if (currentRoomId) {
      leaveRoom(currentRoomId, participantId);
      broadcastRoomState(currentRoomId);
    }
    connections.delete(participantId);
  });

  ws.on("error", (err) => {
    console.error("WebSocket error:", err);
  });

  connections.set(participantId, conn);
  sendToClient(participantId, {
    type: "connected",
    participantId,
  });
});

function handleMessage(conn: ClientConnection, msg: any): void {
  switch (msg.type) {
    case "create_room":
      handleCreateRoom(conn, msg);
      break;
    case "join_room":
      handleJoinRoom(conn, msg);
      break;
    case "leave_room":
      handleLeaveRoom(conn);
      break;
    case "update_participant":
      handleUpdateParticipant(conn, msg);
      break;
    case "webrtc_signal":
      handleWebRtcSignal(conn, msg);
      break;
    case "activity_event":
      handleActivityEvent(conn, msg);
      break;
    case "remote_control_request":
      handleRemoteControlRequest(conn, msg);
      break;
    case "remote_control_response":
      handleRemoteControlResponse(conn, msg);
      break;
    case "remote_input":
      handleRemoteInput(conn, msg);
      break;
    case "chat_message":
      handleChatMessage(conn, msg);
      break;
    case "ping":
      conn.ws.send(JSON.stringify({ type: "pong" }));
      break;
  }
}

function handleCreateRoom(conn: ClientConnection, msg: any): void {
  const { name, displayName } = msg;
  if (!displayName) return;

  const participant: Participant = {
    id: conn.participantId,
    displayName,
    color: randomColor(),
    joinedAt: Date.now(),
    isMuted: false,
    isVideoOn: false,
    isScreenSharing: false,
    role: "owner",
  };

  const room = createRoom(name || "Untitled Room", participant);
  conn.roomId = room.id;
  conn.displayName = displayName;

  sendToClient(conn.participantId, {
    type: "room_created",
    room: serializeRoom(room),
    participant,
  });

  broadcastRoomState(room.id);
}

function handleJoinRoom(conn: ClientConnection, msg: any): void {
  const { roomId, displayName } = msg;
  if (!displayName) return;

  const room = rooms.get(roomId);
  if (!room) {
    sendToClient(conn.participantId, {
      type: "error",
      message: "Room not found",
    });
    return;
  }

  if (room.participants.size >= room.settings.maxParticipants) {
    sendToClient(conn.participantId, {
      type: "error",
      message: "Room is full",
    });
    return;
  }

  if (room.settings.isLocked) {
    sendToClient(conn.participantId, {
      type: "error",
      message: "Room is locked",
    });
    return;
  }

  const participant: Participant = {
    id: conn.participantId,
    displayName,
    color: randomColor(),
    joinedAt: Date.now(),
    isMuted: false,
    isVideoOn: false,
    isScreenSharing: false,
    role: "member",
  };

  joinRoom(roomId, participant);
  conn.roomId = roomId;
  conn.displayName = displayName;

  sendToClient(conn.participantId, {
    type: "room_joined",
    room: serializeRoom(room),
    participant,
  });

  broadcastRoomState(roomId, conn.participantId);
}

function handleLeaveRoom(conn: ClientConnection): void {
  if (!conn.roomId) return;
  const roomId = conn.roomId;
  leaveRoom(roomId, conn.participantId);
  conn.roomId = null;
  broadcastRoomState(roomId);
  sendToClient(conn.participantId, { type: "left_room" });
}

function handleUpdateParticipant(conn: ClientConnection, msg: any): void {
  if (!conn.roomId) return;
  const room = rooms.get(conn.roomId);
  if (!room) return;

  const participant = room.participants.get(conn.participantId);
  if (!participant) return;

  if (msg.isMuted !== undefined) participant.isMuted = msg.isMuted;
  if (msg.isVideoOn !== undefined) participant.isVideoOn = msg.isVideoOn;
  if (msg.isScreenSharing !== undefined) participant.isScreenSharing = msg.isScreenSharing;
  if (msg.displayName) participant.displayName = msg.displayName;

  broadcastRoomState(conn.roomId);
}

function handleWebRtcSignal(conn: ClientConnection, msg: any): void {
  if (!conn.roomId) return;
  const { targetId, signal } = msg;
  if (!targetId) return;

  sendToClient(targetId, {
    type: "webrtc_signal",
    fromId: conn.participantId,
    fromName: conn.displayName,
    signal,
  });
}

function handleActivityEvent(conn: ClientConnection, msg: any): void {
  if (!conn.roomId) return;
  const { activity, event } = msg;

  broadcastToRoom(conn.roomId, {
    type: "activity_event",
    fromId: conn.participantId,
    fromName: conn.displayName,
    activity,
    event,
  }, conn.participantId);
}

function handleRemoteControlRequest(conn: ClientConnection, msg: any): void {
  if (!conn.roomId) return;
  const { targetId } = msg;
  if (!targetId) return;

  sendToClient(targetId, {
    type: "remote_control_request",
    fromId: conn.participantId,
    fromName: conn.displayName,
  });
}

function handleRemoteControlResponse(conn: ClientConnection, msg: any): void {
  if (!conn.roomId) return;
  const { controllerId, accepted } = msg;
  if (!controllerId) return;

  sendToClient(controllerId, {
    type: "remote_control_response",
    targetId: conn.participantId,
    targetName: conn.displayName,
    accepted,
  });

  if (accepted) {
    broadcastToRoom(conn.roomId, {
      type: "remote_control_started",
      controllerId,
      targetId: conn.participantId,
    });
  }
}

function handleRemoteInput(conn: ClientConnection, msg: any): void {
  if (!conn.roomId) return;
  const { targetId, input } = msg;
  if (!targetId) return;

  sendToClient(targetId, {
    type: "remote_input",
    fromId: conn.participantId,
    input,
  });
}

function handleChatMessage(conn: ClientConnection, msg: any): void {
  if (!conn.roomId) return;
  const { text } = msg;
  if (!text) return;

  broadcastToRoom(conn.roomId, {
    type: "chat_message",
    fromId: conn.participantId,
    fromName: conn.displayName,
    text,
    timestamp: Date.now(),
  });
}

function serializeRoom(room: Room): any {
  return {
    id: room.id,
    name: room.name,
    ownerId: room.ownerId,
    participants: Array.from(room.participants.values()),
    settings: room.settings,
    createdAt: room.createdAt,
  };
}

// ---- Heartbeat ----

heartbeatTimer = setInterval(() => {
  for (const [pid, conn] of connections) {
    if (conn.ws.readyState === WebSocket.OPEN) {
      conn.ws.send(JSON.stringify({ type: "ping" }));
    }
  }
}, HEARTBEAT_INTERVAL);

// ---- HTTP Server for health check ----

server.on("request", (req, res) => {
  if (req.url === "/health") {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ status: "ok", rooms: rooms.size, connections: connections.size }));
  } else if (req.url === "/") {
    res.writeHead(200, { "Content-Type": "text/html" });
    res.end("<h1>Kith Signaling Server</h1><p>WebSocket endpoint: ws://localhost:" + PORT + "</p>");
  } else {
    res.writeHead(404);
    res.end("Not Found");
  }
});

// ---- Start ----

server.listen(PORT, () => {
  console.log(`🚀 Kith Signaling Server running on port ${PORT}`);
  console.log(`   WebSocket:  ws://localhost:${PORT}`);
  console.log(`   Health:     http://localhost:${PORT}/health`);
});
