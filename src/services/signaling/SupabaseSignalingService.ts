import { SupabaseClient, RealtimeChannel } from "@supabase/supabase-js";
import { getSupabaseClient } from "@/lib/supabase";

// ---- Signaling via Supabase Realtime Broadcast ----

type MessageHandler = (msg: any) => void;

export class SupabaseSignalingService {
  private supabase: SupabaseClient;
  private channel: RealtimeChannel | null = null;
  private roomId: string | null = null;
  private participantId: string;
  private participantName: string = "";
  private messageHandlers: MessageHandler[] = [];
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
      config: { broadcast: { self: true } },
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

    await new Promise<void>((resolve, reject) => {
      this.channel!.subscribe((status) => {
        if (status === "SUBSCRIBED") {
          this.isSubscribed = true;
          // Announce join
          this.sendRaw({
            type: "participant_joined",
            participantId: this.participantId,
            displayName: this.participantName,
          });
          resolve();
        } else if (status === "CHANNEL_ERROR") {
          reject(new Error("Failed to subscribe to signaling channel"));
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
  onMessage(handler: MessageHandler): () => void {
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
