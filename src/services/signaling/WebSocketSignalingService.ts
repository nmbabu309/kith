import { getConnectionConfig } from "../connection/connectionConfig";
import { useRoomStore } from "@/stores/roomStore";
import type { ISignalingService, SignalingMessageHandler } from "./types";

/**
 * Signaling over any custom WebSocket endpoint (e.g., Cloudflare Worker + Durable Object,
 * self-hosted Node/Bun/Rust relay).
 */
export class WebSocketSignalingService implements ISignalingService {
  readonly id: string;
  name = "";
  isConnected = false;
  currentRoomId: string | null = null;

  private wsUrl: string;
  private ws: WebSocket | null = null;
  private handlers = new Set<SignalingMessageHandler>();
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private intentionalClose = false;

  constructor(participantId: string, wsUrl?: string) {
    this.id = participantId;
    this.wsUrl = (wsUrl || getConnectionConfig().wsUrl || "").trim();
  }

  async joinRoom(roomId: string, participantId: string, displayName: string): Promise<void> {
    this.intentionalClose = true;
    this.cleanupSocket();

    if (!this.wsUrl) {
      this.wsUrl = (getConnectionConfig().wsUrl || "").trim();
    }
    if (!this.wsUrl) {
      throw new Error("WebSocket signaling URL is not configured");
    }

    this.currentRoomId = roomId;
    this.name = displayName;
    this.intentionalClose = false;

    await this.openSocket(roomId, participantId, displayName);
  }

  private openSocket(roomId: string, participantId: string, displayName: string): Promise<void> {
    return new Promise((resolve, reject) => {
      let targetUrl = this.wsUrl;
      try {
        const parsed = new URL(this.wsUrl);
        parsed.searchParams.set("room", roomId);
        parsed.searchParams.set("id", participantId);
        parsed.searchParams.set("name", displayName);
        targetUrl = parsed.toString();
      } catch {
        /* use raw URL if relative */
      }

      const ws = new WebSocket(targetUrl);
      this.ws = ws;
      let settled = false;

      ws.onopen = () => {
        this.isConnected = true;
        const me = useRoomStore.getState().participant;
        try {
          ws.send(
            JSON.stringify({
              type: "join",
              roomId,
              participantId,
              displayName,
              participant: me,
            })
          );
          ws.send(
            JSON.stringify({
              type: "participant_joined",
              roomId,
              participantId,
              fromId: participantId,
              fromName: displayName,
              participant: me,
            })
          );
        } catch {
          /* ignore */
        }

        if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
        this.heartbeatTimer = setInterval(() => {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: "ping" }));
          }
        }, 20_000);

        if (!settled) {
          settled = true;
          resolve();
        }
      };

      ws.onmessage = (event) => {
        try {
          const msg = JSON.parse(String(event.data));
          if (!msg || typeof msg !== "object") return;
          if (msg.type === "pong") return;
          if (msg.fromId === this.id) return;
          if (msg.targetId && msg.targetId !== this.id) return;

          this.handlers.forEach((h) => {
            try {
              h(msg);
            } catch (err) {
              console.error("[WebSocketSignaling] Handler error:", err);
            }
          });
        } catch {
          /* ignore non-JSON frame */
        }
      };

      ws.onerror = () => {
        if (!settled) {
          settled = true;
          reject(new Error("WebSocket signaling connection failed"));
        }
      };

      ws.onclose = () => {
        this.isConnected = false;
        if (this.heartbeatTimer) {
          clearInterval(this.heartbeatTimer);
          this.heartbeatTimer = null;
        }
        if (!this.intentionalClose && this.currentRoomId) {
          this.reconnectTimer = setTimeout(() => {
            if (!this.intentionalClose && this.currentRoomId) {
              void this.openSocket(this.currentRoomId, this.id, this.name).catch(() => {});
            }
          }, 2500);
        }
      };
    });
  }

  send(data: any): boolean {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return false;
    try {
      this.ws.send(
        JSON.stringify({
          ...data,
          roomId: this.currentRoomId,
          fromId: this.id,
          fromName: this.name,
        })
      );
      return true;
    } catch {
      return false;
    }
  }

  onMessage(handler: SignalingMessageHandler): () => void {
    this.handlers.add(handler);
    return () => {
      this.handlers.delete(handler);
    };
  }

  private cleanupSocket() {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    if (this.ws) {
      try {
        if (this.ws.readyState === WebSocket.OPEN && this.currentRoomId) {
          this.ws.send(
            JSON.stringify({
              type: "participant_left",
              roomId: this.currentRoomId,
              participantId: this.id,
              fromId: this.id,
            })
          );
        }
        this.ws.close();
      } catch {
        /* ignore */
      }
      this.ws = null;
    }
    this.isConnected = false;
  }

  disconnect(): void {
    this.intentionalClose = true;
    this.cleanupSocket();
    this.currentRoomId = null;
  }
}
