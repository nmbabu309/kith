import { getConnectionConfig, normalizeFirebaseUrl } from "../connection/connectionConfig";
import type { ISignalingService, SignalingMessageHandler } from "./types";

/**
 * BYO Firebase Realtime Database signaling over HTTPS REST + EventSource SSE.
 * Requires only a single Realtime Database URL (no SDK bundle, no SQL migrations).
 */
export class FirebaseSignalingService implements ISignalingService {
  readonly id: string;
  name = "";
  isConnected = false;
  currentRoomId: string | null = null;

  private baseUrl = "";
  private signalSource: EventSource | null = null;
  private handlers = new Set<SignalingMessageHandler>();
  private seenKeys = new Set<string>();
  private joinTimestamp = 0;

  constructor(participantId: string, firebaseUrl?: string) {
    this.id = participantId;
    const raw = firebaseUrl || getConnectionConfig().firebaseUrl || "";
    this.baseUrl = normalizeFirebaseUrl(raw);
  }

  private roomUrl(subpath: string): string {
    const room = encodeURIComponent(this.currentRoomId || "");
    return `${this.baseUrl}/kith/rooms/${room}${subpath}.json`;
  }

  async joinRoom(roomId: string, participantId: string, displayName: string): Promise<void> {
    if (this.signalSource) {
      this.disconnect();
    }

    if (!this.baseUrl) {
      const cfgUrl = getConnectionConfig().firebaseUrl || "";
      this.baseUrl = normalizeFirebaseUrl(cfgUrl);
    }
    if (!this.baseUrl) {
      throw new Error("Firebase Realtime Database URL is not configured");
    }

    this.currentRoomId = roomId;
    this.name = displayName;
    this.joinTimestamp = Date.now();
    this.seenKeys.clear();

    return new Promise((resolve, reject) => {
      const url = this.roomUrl("/signals");
      const es = new EventSource(url);
      this.signalSource = es;

      let settled = false;
      const finishOpen = () => {
        if (settled) return;
        settled = true;
        this.isConnected = true;
        // Announce join over signal stream so WebRTC peers connect immediately
        this.send({
          type: "participant_joined",
          participantId,
          displayName,
        });
        resolve();
      };

      const handleEvent = (rawEvent: MessageEvent) => {
        try {
          const parsed = JSON.parse(rawEvent.data) as { path: string; data: any };
          if (!parsed || parsed.data == null) return;

          if (parsed.path === "/" && typeof parsed.data === "object") {
            for (const [key, msg] of Object.entries(parsed.data)) {
              this.processSignal(key, msg);
            }
          } else if (parsed.path.startsWith("/")) {
            const key = parsed.path.slice(1).split("/")[0];
            if (key) {
              this.processSignal(key, parsed.data);
            }
          }
        } catch {
          /* ignore malformed SSE frame */
        }
      };

      es.addEventListener("open", () => {
        finishOpen();
      });

      es.addEventListener("put", (e) => {
        finishOpen();
        handleEvent(e as MessageEvent);
      });

      es.addEventListener("patch", (e) => {
        finishOpen();
        handleEvent(e as MessageEvent);
      });

      es.onerror = () => {
        if (!settled) {
          settled = true;
          reject(new Error("Could not connect to Firebase Realtime Database"));
        }
      };

      setTimeout(() => {
        if (!settled) {
          finishOpen();
        }
      }, 2000);
    });
  }

  private processSignal(key: string, msg: any) {
    if (!msg || typeof msg !== "object") return;
    if (this.seenKeys.has(key)) return;
    this.seenKeys.add(key);

    // Keep memory bounded
    if (this.seenKeys.size > 1000) {
      const first = this.seenKeys.values().next().value;
      if (first) this.seenKeys.delete(first);
    }

    // Skip stale signals from before we joined
    if (typeof msg.ts === "number" && msg.ts < this.joinTimestamp - 15_000) {
      return;
    }
    if (msg.fromId === this.id) return;
    if (msg.targetId && msg.targetId !== this.id) return;

    this.handlers.forEach((h) => {
      try {
        h(msg);
      } catch (err) {
        console.error("[FirebaseSignaling] Handler error:", err);
      }
    });
  }

  send(data: any): boolean {
    if (!this.isConnected || !this.currentRoomId || !this.baseUrl) return false;

    const envelope = {
      ...data,
      fromId: this.id,
      fromName: this.name,
      ts: Date.now(),
    };

    const endpoint = this.roomUrl("/signals");
    void fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(envelope),
    })
      .then(async (res) => {
        if (!res.ok) return;
        const json = (await res.json()) as { name?: string };
        if (json?.name && this.currentRoomId) {
          const itemUrl = `${this.baseUrl}/kith/rooms/${encodeURIComponent(
            this.currentRoomId
          )}/signals/${encodeURIComponent(json.name)}.json`;
          setTimeout(() => {
            void fetch(itemUrl, { method: "DELETE" }).catch(() => {});
          }, 12_000);
        }
      })
      .catch(() => {});

    return true;
  }

  onMessage(handler: SignalingMessageHandler): () => void {
    this.handlers.add(handler);
    return () => {
      this.handlers.delete(handler);
    };
  }

  disconnect(): void {
    if (this.isConnected && this.currentRoomId) {
      this.send({
        type: "participant_left",
        participantId: this.id,
      });
    }
    this.isConnected = false;
    this.currentRoomId = null;
    this.seenKeys.clear();
    if (this.signalSource) {
      this.signalSource.close();
      this.signalSource = null;
    }
  }
}
