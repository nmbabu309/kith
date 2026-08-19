type MessageHandler = (msg: any) => void;

export class SignalingService {
  private ws: WebSocket | null = null;
  private url: string;
  private reconnectAttempts = 0;
  private maxReconnectAttempts = 10;
  private reconnectDelay = 1000;
  private messageHandlers: MessageHandler[] = [];
  private isConnecting = false;
  private heartbeatTimer: number | null = null;

  constructor(url: string) {
    this.url = url;
  }

  connect(): Promise<void> {
    return new Promise((resolve, reject) => {
      if (this.ws?.readyState === WebSocket.OPEN) {
        resolve();
        return;
      }

      this.isConnecting = true;
      console.log(`[Signaling] Connecting to ${this.url}`);

      this.ws = new WebSocket(this.url);

      this.ws.onopen = () => {
        console.log("[Signaling] Connected");
        this.reconnectAttempts = 0;
        this.isConnecting = false;
        this.startHeartbeat();
        resolve();
      };

      this.ws.onmessage = (event) => {
        try {
          const msg = JSON.parse(event.data);
          this.messageHandlers.forEach((h) => h(msg));
        } catch (err) {
          console.error("[Signaling] Failed to parse message:", err);
        }
      };

      this.ws.onerror = (err) => {
        console.error("[Signaling] Error:", err);
        this.isConnecting = false;
      };

      this.ws.onclose = (event) => {
        console.log(`[Signaling] Disconnected (code: ${event.code})`);
        this.stopHeartbeat();
        this.cleanup();

        if (!event.wasClean && this.reconnectAttempts < this.maxReconnectAttempts) {
          this.attemptReconnect();
        }
      };
    });
  }

  private attemptReconnect() {
    const delay = Math.min(
      this.reconnectDelay * Math.pow(1.5, this.reconnectAttempts),
      30000
    );
    this.reconnectAttempts++;

    console.log(
      `[Signaling] Reconnecting in ${delay}ms (attempt ${this.reconnectAttempts})`
    );

    setTimeout(() => {
      this.connect().catch(() => {});
    }, delay);
  }

  private startHeartbeat() {
    this.stopHeartbeat();
    this.heartbeatTimer = window.setInterval(() => {
      this.send({ type: "ping" });
    }, 30000);
  }

  private stopHeartbeat() {
    if (this.heartbeatTimer !== null) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  send(data: any): boolean {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(data));
      return true;
    }
    return false;
  }

  onMessage(handler: MessageHandler): () => void {
    this.messageHandlers.push(handler);
    return () => {
      this.messageHandlers = this.messageHandlers.filter((h) => h !== handler);
    };
  }

  disconnect(): void {
    this.stopHeartbeat();
    if (this.ws) {
      this.ws.close(1000, "Client disconnect");
      this.ws = null;
    }
    this.cleanup();
  }

  private cleanup(): void {
    this.messageHandlers = [];
  }

  get isConnected(): boolean {
    return this.ws?.readyState === WebSocket.OPEN;
  }

  get readyState(): number {
    return this.ws?.readyState ?? WebSocket.CLOSED;
  }
}

// Singleton
let instance: SignalingService | null = null;

export function getSignalingService(url?: string): SignalingService {
  if (!instance) {
    instance = new SignalingService(
      url || "ws://localhost:8080"
    );
  }
  return instance;
}
