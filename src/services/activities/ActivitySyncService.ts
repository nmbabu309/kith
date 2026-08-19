import { SupabaseSignalingService } from "@/services/signaling/SupabaseSignalingService";

/**
 * Generic activity sync service.
 * Broadcasts activity events (play, pause, seek, URL change, etc.)
 * to all participants in the room via the signaling channel.
 */

export type ActivityEventHandler = (event: ActivityEvent) => void;

export interface ActivityEvent {
  activity: string;       // e.g. "watch", "music", "whiteboard"
  action: string;         // e.g. "play", "pause", "seek", "load", "draw"
  data: Record<string, any>;
  fromId?: string;
  timestamp?: number;
}

export class ActivitySyncService {
  private signaling: SupabaseSignalingService;
  private handlers: Map<string, ActivityEventHandler[]> = new Map();
  private unsubscribe: (() => void) | null = null;

  constructor(signaling: SupabaseSignalingService) {
    this.signaling = signaling;
    this.setupListener();
  }

  private setupListener() {
    this.unsubscribe = this.signaling.onMessage((msg: any) => {
      if (msg.type === "activity_sync") {
        const event: ActivityEvent = {
          activity: msg.activity,
          action: msg.action,
          data: msg.data || {},
          fromId: msg.senderId,
          timestamp: msg.timestamp,
        };
        const handlers = this.handlers.get(msg.activity) || [];
        handlers.forEach((h) => h(event));
      }
    });
  }

  /** Broadcast an activity event to all participants */
  broadcast(activity: string, action: string, data: Record<string, any> = {}) {
    this.signaling.send({
      type: "activity_sync",
      activity,
      action,
      data,
      timestamp: Date.now(),
    });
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
    this.handlers.clear();
  }
}
