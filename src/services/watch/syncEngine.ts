import type { ActivitySyncService } from "@/services/activities/ActivitySyncService";

/**
 * WatchSyncEngine — research-backed co-watch synchronization.
 *
 * Protocol (same patterns used by Discord Watch Together / Teams Live Share):
 *  - ONE controller ("DJ") at a time. Starts as room owner, transferable,
 *    or fully shared via controlMode="shared".
 *  - Every command carries {pos, sentAt}; receivers compute the expected
 *    position as pos + (now - sentAt)/1000, so network latency never
 *    causes a constant offset.
 *  - DJ broadcasts an anchored heartbeat every 2s. Followers ignore
 *    heartbeats for 2s after applying a command (prevents ping-pong).
 *  - Two-tier drift correction: nudge playbackRate ±5% for small drift
 *    (imperceptible), hard-seek only for large drift with a cooldown.
 *  - Epoch counters discard stale/out-of-order messages across loads.
 *  - Ready-up gate: after a load, playback starts only once every client
 *    reports its player is buffered (or a timeout elapses).
 */

// ---- Tunables (values proven in shipping watch-party products) ----
const HEARTBEAT_MS = 2000;
const CMD_COOLDOWN_MS = 2000; // heartbeats suppressed this long after a command
const CORRECTION_MS = 500; // drift check interval
const SEEK_DRIFT_S = 1.5; // beyond this -> hard seek
const RATE_DRIFT_S = 0.35; // beyond this -> rate nudge
const SEEK_COOLDOWN_MS = 2500;
const YT_SEEK_DRIFT_S = 0.6; // YouTube can't fine-tune rate; seek sooner instead
const YT_RATE_FALLBACK_COOLDOWN_MS = 4000;
const READY_TIMEOUT_MS = 3000;

// ---- Public types ----

export interface WatchState {
  url: string;
  pos: number; // seconds — anchor position
  anchorAt: number; // Date.now() when pos was measured
  playing: boolean;
  epoch: number; // ++ per load/close; stale messages discarded
  djId: string | null;
  controlMode: "dj" | "shared";
}

/** Contract every player wrapper implements. */
export interface PlayerHandle {
  getTime(): number;
  getDuration(): number;
  seek(t: number): void;
  setPlaying(p: boolean): void;
  setVolume?: (volumePct: number) => void;
  setMuted?: (muted: boolean) => void;
  /** YouTube's iframe API only supports discrete rates — false there. */
  supportsFineRate: boolean;
  setRate(r: number): void;
  isBuffering(): boolean;
}

export interface EngineUIState extends WatchState {
  isDj: boolean;
  waitingReady: boolean;
  readyCount: number;
  peerCount: number;
  lastDrift: number;
}

export interface SyncEngineOptions {
  myId: string;
  ownerId: string | null;
  /** All current participant ids, ordered by join time (earliest first). */
  getParticipants: () => string[];
  onClosed?: () => void; // url cleared remotely
}

type CmdAction = "load" | "play" | "pause" | "seek";

interface CmdData {
  action: CmdAction;
  url?: string;
  pos?: number;
  sentAt: number;
  epoch: number;
}

export class WatchSyncEngine {
  private st: WatchState;
  private player: PlayerHandle | null = null;
  private sync: ActivitySyncService | null = null;
  private unsub: (() => void) | null = null;
  private listeners = new Set<(s: EngineUIState) => void>();

  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private correctionTimer: ReturnType<typeof setInterval> | null = null;
  private readyTimer: ReturnType<typeof setTimeout> | null = null;
  private startPlayTimer: ReturnType<typeof setTimeout> | null = null;

  private lastCmdAppliedAt = 0;
  private lastSeekAt = 0;
  private lastAppliedRate = 1;
  private lastDrift = 0;

  private waitingReady = false;
  private selfReady = false;
  private readyIds = new Set<string>();
  private readyStartedAt = 0;

  constructor(private o: SyncEngineOptions) {
    this.st = {
      url: "",
      pos: 0,
      anchorAt: Date.now(),
      playing: false,
      epoch: 0,
      djId: o.ownerId,
      controlMode: "dj",
    };
  }

  // ---- Lifecycle ----

  start(sync: ActivitySyncService | null) {
    this.sync = sync;
    if (!sync) return;
    this.unsub = sync.on("watch", (event) => this.handleEvent(event.fromId || "", event.action, event.data || {}));

    this.heartbeatTimer = setInterval(() => this.heartbeat(), HEARTBEAT_MS);
    this.correctionTimer = setInterval(() => this.correct(), CORRECTION_MS);
  }

  destroy() {
    if (this.unsub) this.unsub();
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    if (this.correctionTimer) clearInterval(this.correctionTimer);
    if (this.readyTimer) clearTimeout(this.readyTimer);
    if (this.startPlayTimer) clearTimeout(this.startPlayTimer);
    this.listeners.clear();
    this.player = null;
  }

  subscribe(fn: (s: EngineUIState) => void): () => void {
    this.listeners.add(fn);
    fn(this.ui());
    return () => this.listeners.delete(fn);
  }

  setPlayer(h: PlayerHandle | null) {
    this.player = h;
  }

  /** Releases the loading overlay cleanly when a player fails to load. */
  clearWaitingReady() {
    if (!this.waitingReady) return;
    this.waitingReady = false;
    if (this.readyTimer) {
      clearTimeout(this.readyTimer);
      this.readyTimer = null;
    }
    this.emit();
  }
  /** Player wrappers call this when buffered & ready for current epoch. */
  markLocalReady() {
    if (!this.waitingReady || this.selfReady) return;
    this.selfReady = true;
    this.readyIds.add(this.o.myId);
    this.broadcast("ready", { epoch: this.st.epoch });
    this.maybeStartPlayback();
    this.emit();
  }

  // ---- UI commands (permission-checked, applied locally + broadcast) ----

  canControl(): boolean {
    return this.isDj() || this.st.controlMode === "shared";
  }

  commandLoad(url: string) {
    if (!url.trim() || !this.canControl()) return;
    this.st.epoch += 1;
    const data: CmdData = { action: "load", url: url.trim(), pos: 0, sentAt: Date.now(), epoch: this.st.epoch };
    this.applyCommand(this.o.myId, data);
    this.broadcast("cmd", data);
  }

  commandPlay() {
    this.sendSimple("play");
  }
  commandPause() {
    this.sendSimple("pause");
  }
  commandSeek(pos: number) {
    this.sendSimple("seek", pos);
  }

  commandClose() {
    if (!this.canControl()) return;
    this.st.epoch += 1;
    this.st.url = "";
    this.st.playing = false;
    this.waitingReady = false;
    if (this.readyTimer) {
      clearTimeout(this.readyTimer);
      this.readyTimer = null;
    }
    if (this.startPlayTimer) {
      clearTimeout(this.startPlayTimer);
      this.startPlayTimer = null;
    }
    this.broadcast("cmd", { action: "load", url: "", pos: 0, sentAt: Date.now(), epoch: this.st.epoch });
    this.emit();
  }

  /** Only the current DJ may hand over control. */
  passDj(toId: string) {
    if (!this.isDj() || !toId) return;
    this.st.djId = toId;
    this.broadcast("dj", { toId, epoch: this.st.epoch });
    this.emit();
  }

  toggleSharedMode(shared: boolean) {
    if (!this.isDj()) return;
    this.st.controlMode = shared ? "shared" : "dj";
    this.broadcast("mode", { mode: this.st.controlMode });
    this.emit();
  }

  /**
   * Re-resolve roles and notify listeners. Call when the participant
   * list changes (joins/leaves can change who the effective DJ is).
   */
  refresh() {
    this.emit();
  }

  // ---- Outgoing helpers ----

  private sendSimple(action: CmdAction, explicitPos?: number) {
    if (!this.canControl()) return;
    const pos = explicitPos ?? (this.player ? this.player.getTime() : this.livePos());
    const data: CmdData = { action, pos, sentAt: Date.now(), epoch: this.st.epoch };
    this.applyCommand(this.o.myId, data);
    this.broadcast("cmd", data);
  }

  private broadcast(action: string, data: Record<string, any>) {
    this.sync?.broadcast("watch", action, data);
  }

  // ---- Incoming events ----

  private handleEvent(fromId: string, action: string, data: any) {
    switch (action) {
      case "cmd":
        this.handleCommand(fromId, data as CmdData);
        break;
      case "state":
        this.handleHeartbeat(fromId, data);
        break;
      case "ready":
        if (this.waitingReady && data.epoch === this.st.epoch) {
          this.readyIds.add(fromId);
          this.maybeStartPlayback();
          this.emit();
        }
        break;
      case "dj":
        if (
          fromId === this.effectiveDj() &&
          typeof data.toId === "string" &&
          (data.epoch ?? this.st.epoch) >= this.st.epoch
        ) {
          this.st.djId = data.toId;
          this.emit();
        }
        break;
      case "mode":
        if (
          fromId === this.effectiveDj() &&
          (data.mode === "dj" || data.mode === "shared")
        ) {
          this.st.controlMode = data.mode;
          this.emit();
        }
        break;
    }
  }

  private handleCommand(fromId: string, d: CmdData) {
    if (!d || typeof d.sentAt !== "number") return;
    if ((d.epoch ?? 0) < this.st.epoch) return; // stale session

    const permitted =
      fromId === this.effectiveDj() || this.st.controlMode === "shared";
    if (!permitted) return;

    if (d.action === "load") {
      // Adopting a new session always resets ready state.
      this.st.epoch = d.epoch;
      this.applyCommand(fromId, d);
      return;
    }

    if ((d.epoch ?? 0) > this.st.epoch) return; // play/seek ahead of our load? wait for load
    this.applyCommand(fromId, d);
  }

  private applyCommand(fromId: string, d: CmdData) {
    const now = Date.now();
    const transitS = Math.max(0, Math.min(5, (now - d.sentAt) / 1000));

    if (d.action === "load") {
      this.st.url = d.url || "";
      this.st.pos = 0;
      this.st.anchorAt = now;
      this.st.playing = false;
      this.st.epoch = d.epoch;
      this.lastAppliedRate = 1;
      this.lastSeekAt = 0;
      this.lastCmdAppliedAt = now;
      if (this.readyTimer) {
        clearTimeout(this.readyTimer);
        this.readyTimer = null;
      }
      if (this.startPlayTimer) {
        clearTimeout(this.startPlayTimer);
        this.startPlayTimer = null;
      }
      if (!this.st.url) {
        this.waitingReady = false;
        this.o.onClosed?.();
      } else {
        // Enter ready-up gate; DJ (or timeout) starts everyone once loaded.
        this.waitingReady = true;
        this.selfReady = false;
        this.readyIds = new Set();
        this.readyStartedAt = now;
        const timeoutDelay = this.isDj() ? READY_TIMEOUT_MS + 50 : READY_TIMEOUT_MS + 1550;
        this.readyTimer = setTimeout(() => {
          this.readyTimer = null;
          if (this.isDj()) this.maybeStartPlayback();
          else this.checkReadyTimeout();
        }, timeoutDelay);
      }
      this.emit();
      return;
    }

    const playing = d.action === "play";
    let target = d.pos ?? 0;
    if (playing && d.action !== "seek") target += transitS;
    else if (d.action === "seek") target += transitS; // seeks also advance during transit
    if (d.action === "pause") target = d.pos ?? target;

    this.seekPlayer(target);

    if (playing !== this.st.playing) {
      this.player?.setPlaying(playing);
      this.st.playing = playing;
    }

    this.st.pos = target;
    this.st.anchorAt = now;
    this.lastCmdAppliedAt = now;
    this.lastAppliedRate = 1;
    this.player?.setRate(1);
    this.emit();
  }

  private handleHeartbeat(fromId: string, data: any) {
    if (!data || typeof data.epoch !== "number") return;
    if (data.epoch < this.st.epoch) return;
    // Only trust heartbeats whose sender claims to be (and resolves as) DJ.
    if (data.djId !== fromId || data.djId !== this.effectiveDj()) return;

    const now = Date.now();

    // Adopt session-level fields unconditionally.
    if (typeof data.controlMode === "string") this.st.controlMode = data.controlMode;
    if (data.epoch > this.st.epoch) {
      // New session we missed the load for (late joiner path).
      this.st.epoch = data.epoch;
      this.st.url = data.url || "";
      this.st.playing = !!data.playing;
      this.st.pos = data.pos || 0;
      this.st.anchorAt = now;
      this.waitingReady = false;
      this.emit();
      return;
    }
    if (data.url !== undefined && data.url !== this.st.url) {
      this.st.url = data.url;
      this.st.anchorAt = now;
      this.emit();
    }

    // Anchor/play-state only when not in command cooldown (anti ping-pong).
    if (now - this.lastCmdAppliedAt < CMD_COOLDOWN_MS) return;
    this.st.pos = data.pos || 0;
    this.st.anchorAt = now;
    if (!!data.playing !== this.st.playing) {
      this.st.playing = !!data.playing;
      this.player?.setPlaying(this.st.playing);
    }
    this.emit();
  }

  // ---- Periodic work ----

  private heartbeat() {
    if (!this.isDj() || !this.st.url) return;
    const p = this.player;
    this.broadcast("state", {
      ...this.snapshot(),
      pos: p ? p.getTime() : this.livePos(),
      anchorAt: Date.now(),
    });
  }

  private correct() {
    const p = this.player;
    if (!p || !this.st.url || this.isDj() || this.waitingReady) return;
    if (!this.st.playing) {
      this.setRateSmooth(1);
      return;
    }
    if (p.isBuffering()) {
      // Local suspension (Teams Live Share pattern): pause correcting while
      // buffering/ads; correction resumes automatically when playback does.
      this.setRateSmooth(1);
      return;
    }

    const expected = this.livePos();
    const actual = p.getTime();
    const drift = actual - expected;
    this.lastDrift = Math.abs(drift);

    const seekThreshold = p.supportsFineRate ? SEEK_DRIFT_S : YT_SEEK_DRIFT_S;
    const rateCooldown = p.supportsFineRate ? 0 : YT_RATE_FALLBACK_COOLDOWN_MS;

    if (Math.abs(drift) > seekThreshold && Date.now() - this.lastSeekAt > Math.max(SEEK_COOLDOWN_MS, rateCooldown)) {
      this.lastSeekAt = Date.now();
      this.seekPlayer(expected);
      this.setRateSmooth(1);
    } else if (p.supportsFineRate && Math.abs(drift) > RATE_DRIFT_S) {
      // Gentle convergence: up to ±5% speed change, imperceptible to viewers.
      const rate = Math.max(0.95, Math.min(1.05, 1 - drift / 8));
      this.setRateSmooth(rate);
    } else {
      this.setRateSmooth(1);
    }
    this.emitThrottled();
  }

  private maybeStartPlayback() {
    if (!this.waitingReady) return;
    // Deterministic starter: current DJ kicks off playback once everyone is ready.
    if (!this.isDj()) {
      this.checkReadyTimeout();
      return;
    }
    if (!this.selfReady) {
      this.checkReadyTimeout();
      return;
    }
    const peers = this.o.getParticipants().filter((id) => id !== this.o.myId);
    const allReady = peers.every((id) => this.readyIds.has(id));
    const timedOut = Date.now() - this.readyStartedAt > READY_TIMEOUT_MS;
    if ((allReady || timedOut) && this.st.url) {
      this.waitingReady = false;
      if (this.readyTimer) {
        clearTimeout(this.readyTimer);
        this.readyTimer = null;
      }
      if (this.startPlayTimer) {
        clearTimeout(this.startPlayTimer);
        this.startPlayTimer = null;
      }
      // Small delay so late-ready clients finish painting the first frame.
      const scheduledEpoch = this.st.epoch;
      if (this.startPlayTimer) clearTimeout(this.startPlayTimer);
      this.startPlayTimer = setTimeout(() => {
        this.startPlayTimer = null;
        if (this.st.epoch === scheduledEpoch && this.st.url) {
          this.commandPlay();
        }
      }, 250);
      this.emit();
    }
  }

  private checkReadyTimeout() {
    if (!this.waitingReady) return;
    if (Date.now() - this.readyStartedAt > READY_TIMEOUT_MS + 1500) {
      // Starter vanished before starting — release the gate so UI isn't stuck.
      this.waitingReady = false;
      this.emit();
    }
  }

  // ---- Helpers ----

  /**
   * The EFFECTIVE DJ must always be someone actually in the room.
   * The stored room owner may be absent (old rooms: participant ids are
   * per-session, so the creator's current id never matches old rooms).
   * Resolution order: transferred/current dj if present -> room owner if
   * present -> earliest-joined participant. Deterministic on every client
   * because everyone resolves against the same participant list.
   */
  private effectiveDj(): string | null {
    const participants = this.o.getParticipants();
    if (participants.length === 0) return null;
    if (this.st.djId && participants.includes(this.st.djId)) return this.st.djId;
    if (this.o.ownerId && participants.includes(this.o.ownerId)) return this.o.ownerId;
    return participants[0];
  }

  private snapshot(): Record<string, unknown> {
    return {
      url: this.st.url,
      pos: this.st.pos,
      anchorAt: this.st.anchorAt,
      playing: this.st.playing,
      epoch: this.st.epoch,
      djId: this.st.djId,
      controlMode: this.st.controlMode,
    };
  }

  private livePos(): number {
    return this.st.playing ? this.st.pos + (Date.now() - this.st.anchorAt) / 1000 : this.st.pos;
  }

  private seekPlayer(t: number) {
    const p = this.player;
    if (!p) return;
    if (Math.abs(p.getTime() - t) > 0.15) p.seek(Math.max(0, t));
  }

  private setRateSmooth(r: number) {
    if (!this.player || !this.player.supportsFineRate) r = 1;
    if (Math.abs(r - this.lastAppliedRate) < 0.005) return;
    this.lastAppliedRate = r;
    try {
      this.player?.setRate(r);
    } catch {
      /* player may reject mid-ad */
    }
  }

  private isDj(): boolean {
    return this.effectiveDj() === this.o.myId;
  }

  private emitThrottled() {
    // Drift updates are frequent but cheap to render; still, avoid >2/s.
    if ((this.lastDriftEmitAt ?? 0) + 500 < Date.now()) {
      this.lastDriftEmitAt = Date.now();
      this.emit();
    }
  }
  private lastDriftEmitAt = 0;

  private ui(): EngineUIState {
    const participants = this.o.getParticipants();
    return {
      ...this.st,
      djId: this.effectiveDj(),
      isDj: this.isDj(),
      waitingReady: this.waitingReady,
      readyCount: Array.from(this.readyIds).length,
      peerCount: participants.length || 1,
      lastDrift: this.lastDrift,
    };
  }

  private emit() {
    const s = this.ui();
    this.listeners.forEach((fn) => fn(s));
  }
}
