import { SupabaseClient, RealtimeChannel } from "@supabase/supabase-js";
import { getSupabaseClient } from "@/lib/supabase";
import type { ISignalingService, SignalingMessageHandler } from "./types";

// ---- Signaling via Supabase Realtime Broadcast ----

export type { SignalingMessageHandler } from "./types";

export class SupabaseSignalingService implements ISignalingService {
  private supabase: SupabaseClient;
  private channel: RealtimeChannel | null = null;
  private roomId: string | null = null;
  private participantId: string;
  private participantName: string = "";
  private messageHandlers: SignalingMessageHandler[] = [];
  private isSubscribed = false;

  constructor(participantId?: string) {
    this.supabase = getSupabaseClient();
    this.participantId =
      participantId ||
      crypto.randomUUID?.() ||
      Math.random().toString(36).slice(2) + Date.now().toString(36);
  }

  /** Join a room via Supabase Realtime broadcast channel */
  async joinRoom(roomId: string, participantId: string, displayName: string): Promise<void> {
    this.roomId = roomId;
    this.participantId = participantId;
    this.participantName = displayName;

    // Clean up previous channel if any
    if (this.channel) {
      this.supabase.removeChannel(this.channel);
      this.channel = null;
      this.isSubscribed = false;
    }

    this.channel = this.supabase.channel(`room:${roomId}`, {
      config: { broadcast: { self: true }, presence: { key: participantId } },
    });

    // Listen for all signaling messages on a single broadcast event
    this.channel.on(
      "broadcast",
      { event: "signal" },
      ({ payload }: { payload: any }) => {
        // Ignore own messages
        if (payload.senderId === this.participantId) return;
        this.messageHandlers.forEach((h) => h(payload));
      }
    );

    // Listen for presence state changes (specifically leaves)
    this.channel.on("presence", { event: "leave" }, ({ key, leftPresences }) => {
      leftPresences.forEach((presence: any) => {
        if (presence.participantId) {
          this.messageHandlers.forEach((h) => h({
            type: "participant_left",
            participantId: presence.participantId
          }));
        }
      });
    });

    await new Promise<void>((resolve, reject) => {
      let settled = false;
      this.channel!.subscribe(async (status) => {
        if (settled) return;
        if (status === "SUBSCRIBED") {
          settled = true;
          this.isSubscribed = true;
          try {
            // Track our own presence
            await this.channel!.track({
              participantId: this.participantId,
              displayName: this.participantName,
            });
          } catch {
            /* presence track failure shouldn't block broadcast signaling */
          }

          // Announce join
          this.send({
            type: "participant_joined",
            participantId: this.participantId,
            displayName: this.participantName,
          });
          resolve();
        } else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") {
          settled = true;
          reject(new Error(`Failed to subscribe to signaling channel (${status})`));
        }
      });
    });
  }

  /** Send a signaling message to all participants in the room */
  send(data: any): boolean {
    if (!this.isSubscribed || !this.channel) return false;
    this.channel.send({
      type: "broadcast",
      event: "signal",
      payload: { ...data, senderId: this.participantId },
    });
    return true;
  }

  /** Send chat message */
  sendChat(text: string) {
    this.send({
      type: "chat_message",
      text,
      fromId: this.participantId,
      fromName: this.participantName,
      timestamp: Date.now(),
    });
  }

  /** Register message handler */
  onMessage(handler: SignalingMessageHandler): () => void {
    this.messageHandlers.push(handler);
    return () => {
      this.messageHandlers = this.messageHandlers.filter((h) => h !== handler);
    };
  }

  /** Internal: send without senderId injection */
  private sendRaw(data: any) {
    if (!this.isSubscribed || !this.channel) return;
    this.channel.send({
      type: "broadcast",
      event: "signal",
      payload: data,
    });
  }

  /** Leave the room and clean up */
  disconnect() {
    if (this.channel) {
      this.send({
        type: "participant_left",
        participantId: this.participantId,
      });
      this.supabase.removeChannel(this.channel);
      this.channel = null;
    }
    this.isSubscribed = false;
    this.roomId = null;
    this.messageHandlers = [];
  }

  get isConnected(): boolean {
    return this.isSubscribed;
  }

  get id(): string {
    return this.participantId;
  }

  get name(): string {
    return this.participantName;
  }

  get currentRoomId(): string | null {
    return this.roomId;
  }
}
