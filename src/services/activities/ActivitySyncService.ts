import { SupabaseSignalingService } from "@/services/signaling/SupabaseSignalingService";
import type { WebRTCManager } from "@/services/webrtc/WebRTCManager";

/**
 * Activity sync service with P2P WebRTC DataChannel fast path and
 * Supabase Realtime Broadcast fallback (deduplicated by eventId).
 */

export type ActivityEventHandler = (event: ActivityEvent) => void;

export interface ActivityEvent {
  activity: string;
  action: string;
  data: Record<string, any>;
  fromId?: string;
  timestamp?: number;
}

export class ActivitySyncService {
  private signaling: SupabaseSignalingService;
  private webrtc: WebRTCManager | null = null;
  private handlers: Map<string, ActivityEventHandler[]> = new Map();
  private unsubscribe: (() => void) | null = null;
  private seenIds: string[] = [];
  private seenSet = new Set<string>();
  private seq = 0;

  constructor(signaling: SupabaseSignalingService, webrtc?: WebRTCManager | null) {
    this.signaling = signaling;
    this.webrtc = webrtc ?? null;
    this.setupListener();
  }

  setWebRTCManager(webrtc: WebRTCManager | null) {
    this.webrtc = webrtc;
  }

  private setupListener() {
    this.unsubscribe = this.signaling.onMessage((msg: any) => {
      if (msg.type === "activity_sync") {
        this.receiveIncoming(msg.senderId || "", msg);
      }
    });
  }

  /** Called by WebRTC DataChannel receiver when an activity_sync packet arrives over P2P */
  handleDataMessage(fromId: string, msg: any) {
    if (msg?.type === "activity_sync") {
      this.receiveIncoming(fromId, msg);
    }
  }

  private receiveIncoming(fromId: string, msg: any) {
    const eventId = typeof msg.eventId === "string" ? msg.eventId : "";
    if (eventId) {
      if (this.seenSet.has(eventId)) return;
      this.seenSet.add(eventId);
      this.seenIds.push(eventId);
      if (this.seenIds.length > 120) {
        const oldest = this.seenIds.shift();
        if (oldest) this.seenSet.delete(oldest);
      }
    }

    const event: ActivityEvent = {
      activity: msg.activity,
      action: msg.action,
      data: msg.data || {},
      fromId: msg.senderId || fromId,
      timestamp: msg.timestamp,
    };
    const handlers = this.handlers.get(msg.activity) || [];
    handlers.forEach((h) => h(event));
  }

  /** Broadcast an activity event over P2P DataChannels first + Realtime fallback */
  broadcast(activity: string, action: string, data: Record<string, any> = {}) {
    const eventId = `${this.signaling.id}-${++this.seq}-${Date.now().toString(36)}`;
    const payload = {
      type: "activity_sync",
      eventId,
      senderId: this.signaling.id,
      activity,
      action,
      data,
      timestamp: Date.now(),
    };
    this.webrtc?.broadcastData(JSON.stringify(payload));
    this.signaling.send(payload);
  }

  /** Register a handler for a specific activity */
  on(activity: string, handler: ActivityEventHandler): () => void {
    const existing = this.handlers.get(activity) || [];
    existing.push(handler);
    this.handlers.set(activity, existing);

    return () => {
      const arr = this.handlers.get(activity) || [];
      this.handlers.set(
        activity,
        arr.filter((h) => h !== handler)
      );
    };
  }

  /** Cleanup */
  destroy() {
    if (this.unsubscribe) {
      this.unsubscribe();
      this.unsubscribe = null;
    }
    this.webrtc = null;
    this.seenSet.clear();
    this.seenIds = [];
    this.handlers.clear();
  }
}
