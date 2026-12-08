import type { ISignalingService } from "../signaling/types";
import { getConnectionConfig } from "../connection/connectionConfig";
import type { ScreenShareOptions } from "@/types";
import {
  DEFAULT_SCREEN_SHARE_OPTIONS,
  SCREEN_QUALITY_PRESETS,
} from "./screenShareConfig";

interface PeerCallbacks {
  /** kind: "main" = mic/camera (+aux music audio), "screen" = dedicated screen share */
  onRemoteStream: (peerId: string, stream: MediaStream, kind: "main" | "screen") => void;
  onPeerDisconnected: (peerId: string) => void;
  onDataMessage?: (peerId: string, data: string | ArrayBuffer) => void;
}

function buildIceServers(): RTCConfiguration {
  const iceServers: RTCIceServer[] = [
    { urls: "stun:stun.l.google.com:19302" },
    { urls: "stun:stun1.l.google.com:19302" },
    { urls: "stun:stun.cloudflare.com:3478" },
  ];

  const turnUrlsRaw = import.meta.env.VITE_TURN_URLS || import.meta.env.VITE_TURN_URL;
  const turnUsername = import.meta.env.VITE_TURN_USERNAME;
  const turnCredential = import.meta.env.VITE_TURN_CREDENTIAL;

  if (turnUrlsRaw) {
    const urls = String(turnUrlsRaw)
      .split(",")
      .map((u) => u.trim())
      .filter(Boolean);
    if (urls.length > 0) {
      const server: RTCIceServer = { urls };
      if (turnUsername) server.username = turnUsername;
      if (turnCredential) server.credential = turnCredential;
      iceServers.push(server);
    }
  }

  return { iceServers };
}

function getIceServers(): RTCConfiguration {
  const base = buildIceServers();
  const customTurn = getConnectionConfig().turn;
  if (customTurn?.urls?.trim()) {
    const servers = [...(base.iceServers || [])];
    servers.push({
      urls: customTurn.urls
        .split(",")
        .map((u) => u.trim())
        .filter(Boolean),
      ...(customTurn.username ? { username: customTurn.username } : {}),
      ...(customTurn.credential ? { credential: customTurn.credential } : {}),
    });
    return { ...base, iceServers: servers };
  }
  return base;
}

// Backpressure thresholds for bulk sends (file transfer)
export const DC_HIGH_WATER = 4 * 1024 * 1024;
export const DC_LOW_WATER = 1 * 1024 * 1024;

interface NegotiationState {
  makingOffer: boolean;
  ignoreOffer: boolean;
  isSettingRemoteAnswerPending: boolean;
}

type TrackKind = "audio" | "video" | "aux_audio" | "screen" | "screen_audio";

interface PeerContext {
  pc: RTCPeerConnection;
  polite: boolean; // fixed per pair: myId < peerId
  neg: NegotiationState;
  pendingCandidates: RTCIceCandidateInit[];
  senders: Map<TrackKind, RTCRtpSender>; // outgoing track slots
  dataChannels: Set<RTCDataChannel>;
}

export class WebRTCManager {
  private signaling: ISignalingService;
  private peers: Map<string, PeerContext> = new Map();
  private localStream: MediaStream | null = null;
  private screenStream: MediaStream | null = null;
  private screenAssocStream: MediaStream = new MediaStream();
  private screenShareOptions: ScreenShareOptions = DEFAULT_SCREEN_SHARE_OPTIONS;
  private auxAudioStream: MediaStream | null = null;
  private callbacks: PeerCallbacks | null = null;
  private myId: string = "";
  private unsubscribe: (() => void) | null = null;
  // peerId -> stream ids classified as the peer's "main" or "screen" stream
  private mainStreamIds: Map<string, Set<string>> = new Map();
  private remoteScreenStreamIds: Map<string, Set<string>> = new Map();
  private cleanupNetworkWatchers: (() => void) | null = null;
  private iceRestartTimers: Map<string, ReturnType<typeof setTimeout>> = new Map();

  constructor(signaling: ISignalingService) {
    this.signaling = signaling;
    this.setupNetworkHandoverWatchers();
  }

  private setupNetworkHandoverWatchers() {
    if (typeof window === "undefined") return;

    const triggerIceRecovery = () => {
      this.peers.forEach((ctx, peerId) => {
        if (!ctx.polite && ctx.pc.connectionState !== "closed") {
          try {
            ctx.pc.restartIce();
          } catch {
            /* ignore if closed */
          }
        } else if (ctx.pc.iceConnectionState === "failed") {
          this.removePeer(peerId);
          this.ensurePeerConnection(peerId);
        }
      });
    };

    const nav = navigator as unknown as {
      connection?: EventTarget;
    };
    window.addEventListener("online", triggerIceRecovery);
    nav.connection?.addEventListener?.("change", triggerIceRecovery);

    this.cleanupNetworkWatchers = () => {
      window.removeEventListener("online", triggerIceRecovery);
      nav.connection?.removeEventListener?.("change", triggerIceRecovery);
    };
  }

  setCallbacks(cb: PeerCallbacks) {
    this.callbacks = cb;
  }

  // ---- Local media plumbing ----

  setLocalStream(stream: MediaStream | null) {
    this.localStream = stream;
    this.peers.forEach((ctx) => {
      this.replaceTrackSlot(ctx, stream, "audio");
      this.replaceTrackSlot(ctx, stream, "video");
    });
  }

  setScreenStream(stream: MediaStream | null, options?: ScreenShareOptions) {
    this.screenStream = stream;
    if (options) {
      this.screenShareOptions = options;
    }
    this.peers.forEach((ctx) => {
      this.replaceTrackSlot(ctx, stream, "screen");
      this.replaceTrackSlot(ctx, stream, "screen_audio");
      const screenSender = ctx.senders.get("screen");
      if (screenSender && stream) {
        this.applyScreenSenderParameters(screenSender);
      }
    });
  }

  setScreenShareOptions(options: ScreenShareOptions) {
    this.screenShareOptions = options;
    this.peers.forEach((ctx) => {
      const screenSender = ctx.senders.get("screen");
      if (screenSender) {
        this.applyScreenSenderParameters(screenSender);
      }
    });
  }

  setAuxAudioStream(stream: MediaStream | null) {
    this.auxAudioStream = stream;
    this.peers.forEach((ctx) => {
      this.replaceTrackSlot(ctx, stream, "aux_audio");
    });
  }

  async joinRoom(roomId: string, myId: string, displayName: string): Promise<void> {
    this.myId = myId;
    await this.signaling.joinRoom(roomId, myId, displayName);
  }

  setupSignalingHandlers() {
    this.unsubscribe = this.signaling.onMessage(async (msg: any) => {
      switch (msg.type) {
        case "participant_joined":
          if (msg.participantId !== this.myId && msg.participantId) {
            this.ensurePeerConnection(msg.participantId);
          }
          break;
        case "webrtc_signal":
          if (
            msg.senderId !== this.myId &&
            msg.senderId &&
            (!msg.targetId || msg.targetId === this.myId)
          ) {
            await this.handleSignal(msg.senderId, msg.signal);
          }
          break;
        case "participant_left":
          this.removePeer(msg.participantId);
          break;
      }
    });
  }

  async addExistingPeers(existingParticipantIds: string[]) {
    for (const id of existingParticipantIds) {
      if (id !== this.myId) this.ensurePeerConnection(id);
    }
  }

  // ---- Data channel helpers ----

  broadcastData(data: string | ArrayBuffer) {
    this.peers.forEach((ctx) => {
      ctx.dataChannels.forEach((dc) => {
        if (dc.readyState === "open") {
          try {
            dc.send(data as any);
          } catch {
            /* peer vanished mid-send */
          }
        }
      });
    });
  }

  /**
   * Resolves once every open data channel has drained below the low-water
   * mark (or a safety timeout). Used by file transfer so we never pile up
   * hundreds of MB inside the browser's send buffer.
   */
  async waitForDrain(timeoutMs = 2000): Promise<void> {
    const open: RTCDataChannel[] = [];
    this.peers.forEach((ctx) =>
      ctx.dataChannels.forEach((dc) => {
        if (dc.readyState === "open") open.push(dc);
      })
    );
    if (open.length === 0) return;

    await Promise.all(
      open.map(
        (dc) =>
          new Promise<void>((resolve) => {
            if (dc.bufferedAmount <= DC_LOW_WATER) return resolve();
            const done = () => {
              dc.removeEventListener("bufferedamountlow", done);
              clearTimeout(timer);
              resolve();
            };
            const timer = setTimeout(done, timeoutMs);
            dc.addEventListener("bufferedamountlow", done);
          })
      )
    );
  }

  get hasOpenDataChannels(): boolean {
    for (const ctx of this.peers.values()) {
      for (const dc of ctx.dataChannels) {
        if (dc.readyState === "open") return true;
      }
    }
    return false;
  }

  // ---- Peer connection lifecycle ----

  private ensurePeerConnection(peerId: string): PeerContext {
    const existing = this.peers.get(peerId);
    if (existing && existing.pc.connectionState !== "closed") {
      return existing;
    }
    if (existing) this.removePeer(peerId);

    const pc = new RTCPeerConnection(getIceServers());

    // Fixed roles per pair — deterministic politeness is what makes
    // perfect negotiation safe when both sides offer simultaneously.
    const ctx: PeerContext = {
      pc,
      polite: this.myId < peerId,
      neg: { makingOffer: false, ignoreOffer: false, isSettingRemoteAnswerPending: false },
      pendingCandidates: [],
      senders: new Map(),
      dataChannels: new Set(),
    };
    this.peers.set(peerId, ctx);

    // Attach current media. addTrack fires onnegotiationneeded, which
    // drives the whole connection — no manual "initiator" logic needed.
    this.attachLocalTracks(ctx);

    pc.onnegotiationneeded = async () => {
      try {
        ctx.neg.makingOffer = true;
        await pc.setLocalDescription();
        if (pc.localDescription) {
          this.sendSignal(peerId, {
            type: pc.localDescription.type,
            sdp: pc.localDescription.toJSON(),
            screenStreamId: this.screenAssocStream.id,
          });
        }
      } catch (err) {
        console.error(`[WebRTC] negotiation with ${peerId} failed:`, err);
      } finally {
        ctx.neg.makingOffer = false;
      }
    };

    pc.onicecandidate = (event) => {
      if (event.candidate) {
        this.sendSignal(peerId, { type: "ice-candidate", candidate: event.candidate.toJSON() });
      }
    };

    pc.ontrack = (event) => {
      const stream = event.streams[0];
      if (!stream || !this.callbacks) return;
      const kind = this.classifyStream(peerId, stream);
      this.callbacks.onRemoteStream(peerId, stream, kind);
    };

    // Exactly one side creates the data channel; the other listens.
    if (!ctx.polite) {
      const dc = pc.createDataChannel("kith_data", { ordered: true });
      this.setupDataChannel(ctx, dc);
    } else {
      pc.ondatachannel = (event) => this.setupDataChannel(ctx, event.channel);
    }

    pc.oniceconnectionstatechange = () => {
      const existingTimer = this.iceRestartTimers.get(peerId);
      if (existingTimer) {
        clearTimeout(existingTimer);
        this.iceRestartTimers.delete(peerId);
      }

      if (pc.iceConnectionState === "disconnected") {
        // Mobile Wi-Fi <-> 4G transitions often pause briefly; try ICE restart before recreating.
        if (!ctx.polite) {
          const t = setTimeout(() => {
            if (pc.iceConnectionState === "disconnected" || pc.iceConnectionState === "failed") {
              try {
                pc.restartIce();
              } catch {
                /* fallback handled by failed branch */
              }
            }
          }, 2500);
          this.iceRestartTimers.set(peerId, t);
        }
      } else if (pc.iceConnectionState === "failed") {
        console.warn(`[WebRTC] ICE failed with ${peerId}, restarting...`);
        // Only ONE side retries, otherwise both recreate and glare forever.
        if (!ctx.polite) {
          try {
            pc.restartIce();
          } catch {
            /* ignore */
          }
          const t = setTimeout(() => {
            if (pc.iceConnectionState === "failed" || pc.connectionState === "failed") {
              this.removePeer(peerId);
              this.ensurePeerConnection(peerId);
            }
          }, 1500 + Math.random() * 500);
          this.iceRestartTimers.set(peerId, t);
        }
      }
    };

    pc.onconnectionstatechange = () => {
      if (pc.connectionState === "closed") {
        this.removePeer(peerId);
      } else if (pc.connectionState === "failed" && ctx.polite) {
        // Wait briefly for impolite peer's ICE restart offer before cleaning up
        const t = setTimeout(() => {
          if (pc.connectionState === "failed") this.removePeer(peerId);
        }, 4000);
        this.iceRestartTimers.set(peerId, t);
      }
    };

    return ctx;
  }

  private setupDataChannel(ctx: PeerContext, dc: RTCDataChannel) {
    dc.binaryType = "arraybuffer";
    dc.bufferedAmountLowThreshold = DC_LOW_WATER;
    ctx.dataChannels.add(dc);
    dc.onclose = () => ctx.dataChannels.delete(dc);
    dc.onmessage = (event) => {
      this.callbacks?.onDataMessage?.(this.peerIdOf(ctx), event.data);
    };
  }

  private peerIdOf(ctx: PeerContext): string {
    for (const [id, c] of this.peers) {
      if (c === ctx) return id;
    }
    return "";
  }

  private attachLocalTracks(ctx: PeerContext) {
    if (this.localStream) {
      this.localStream.getAudioTracks().forEach((t) =>
        this.setOutgoingTrack(ctx, t, "audio")
      );
      this.localStream.getVideoTracks().forEach((t) =>
        this.setOutgoingTrack(ctx, t, "video")
      );
    }
    if (this.screenStream) {
      this.screenStream.getVideoTracks().forEach((t) =>
        this.setOutgoingTrack(ctx, t, "screen")
      );
      this.screenStream.getAudioTracks().forEach((t) =>
        this.setOutgoingTrack(ctx, t, "screen_audio")
      );
    }
    if (this.auxAudioStream) {
      this.auxAudioStream.getAudioTracks().forEach((t) =>
        this.setOutgoingTrack(ctx, t, "aux_audio")
      );
    }
  }

  /** Update one outgoing track slot ("audio", "screen", ...) on one peer. */
  private replaceTrackSlot(ctx: PeerContext, stream: MediaStream | null, kind: TrackKind) {
    const tracks = stream
      ? kind === "video" || kind === "screen"
        ? stream.getVideoTracks()
        : stream.getAudioTracks()
      : [];
    this.setOutgoingTrack(ctx, tracks[0] ?? null, kind);
  }

  private setOutgoingTrack(ctx: PeerContext, newTrack: MediaStreamTrack | null, kind: TrackKind) {
    const existing = ctx.senders.get(kind);

    if (existing) {
      existing.replaceTrack(newTrack).catch(() => {
        // replaceTrack can fail on dead transceivers — rebuild the slot
        try {
          ctx.pc.removeTrack(existing);
        } catch {
          /* noop */
        }
        ctx.senders.delete(kind);
        if (newTrack) this.addNewSender(ctx, newTrack, kind);
      });
      return;
    }

    if (newTrack) this.addNewSender(ctx, newTrack, kind);
  }

  private addNewSender(ctx: PeerContext, track: MediaStreamTrack, kind: TrackKind) {
    // Screen video & screen audio share a dedicated synthetic MediaStream so
    // the receiving side sees one distinct stream object for the screen share.
    // Aux music audio joins the main stream so it plays in the same tile audio.
    let assoc: MediaStream;
    if (kind === "screen" || kind === "screen_audio") {
      assoc = this.screenAssocStream;
    } else if (kind === "aux_audio" && this.localStream) {
      assoc = this.localStream;
    } else if (this.localStream && this.localStream.getTracks().includes(track)) {
      assoc = this.localStream;
    } else {
      assoc = new MediaStream([track]);
    }

    try {
      const sender = ctx.pc.addTrack(track, assoc);
      ctx.senders.set(kind, sender);
      if (kind === "screen") {
        this.preferScreenCodec(ctx.pc, sender);
        this.applyScreenSenderParameters(sender);
      }
      // addTrack triggers onnegotiationneeded automatically — nothing to do.
    } catch (err) {
      console.error(`[WebRTC] addTrack(${kind}) failed:`, err);
    }
  }

  private preferScreenCodec(pc: RTCPeerConnection, sender: RTCRtpSender) {
    try {
      const transceiver = pc.getTransceivers().find((t) => t.sender === sender);
      const caps = RTCRtpSender.getCapabilities?.("video");
      if (!transceiver || !caps || !("setCodecPreferences" in transceiver)) return;

      // Prefer AV1 / VP9 / H264 over VP8 for sharper screen text and gradients
      const preferredOrder = ["video/AV1", "video/VP9", "video/H264", "video/VP8"];
      const sorted = [...caps.codecs].sort((a, b) => {
        const ia = preferredOrder.indexOf(a.mimeType);
        const ib = preferredOrder.indexOf(b.mimeType);
        return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
      });
      transceiver.setCodecPreferences(sorted);
    } catch {
      /* setCodecPreferences unsupported on some WebViews */
    }
  }

  private applyScreenSenderParameters(sender: RTCRtpSender) {
    try {
      const params = sender.getParameters();
      if (!params.encodings || params.encodings.length === 0) {
        params.encodings = [{}];
      }
      const preset = SCREEN_QUALITY_PRESETS[this.screenShareOptions.quality];
      params.encodings[0].maxBitrate = preset.maxBitrate;
      params.encodings[0].maxFramerate = this.screenShareOptions.fps;
      params.degradationPreference =
        this.screenShareOptions.contentMode === "detail"
          ? "maintain-resolution"
          : "balanced";
      sender.setParameters(params).catch(() => {});
    } catch {
      /* ignore unsupported parameter fields */
    }
  }

  /**
   * Decide whether an incoming stream is the peer's mic/camera ("main") or a
   * dedicated screen share ("screen"). Evaluated once per stream id:
   *   - explicitly signaled screenStreamId -> screen
   *   - carries audio                      -> main
   *   - seen before as main                -> main
   *   - we already have a main             -> screen
   *   - first stream from a peer           -> main
   */
  private classifyStream(peerId: string, stream: MediaStream): "main" | "screen" {
    if (this.remoteScreenStreamIds.get(peerId)?.has(stream.id)) {
      return "screen";
    }

    let ids = this.mainStreamIds.get(peerId);
    if (!ids) {
      ids = new Set();
      this.mainStreamIds.set(peerId, ids);
    }

    let decided: "main" | "screen";
    if (stream.getAudioTracks().length > 0 || ids.has(stream.id)) {
      decided = "main";
    } else if (ids.size > 0) {
      decided = "screen";
    } else {
      decided = "main";
    }

    if (decided === "main") ids.add(stream.id);
    return decided;
  }

  // ---- Signaling: perfect negotiation ----

  private sendSignal(targetId: string, signal: any) {
    this.signaling.send({ type: "webrtc_signal", targetId, signal });
  }

  private async handleSignal(fromId: string, signal: any): Promise<void> {
    if (!signal || !signal.type) return;

    if (signal.type === "offer" || signal.type === "answer") {
      if (signal.screenStreamId) {
        let set = this.remoteScreenStreamIds.get(fromId);
        if (!set) {
          set = new Set();
          this.remoteScreenStreamIds.set(fromId, set);
        }
        set.add(signal.screenStreamId);
      }
      const description = new RTCSessionDescription(signal.sdp);
      let ctx = this.peers.get(fromId);
      if (!ctx) {
        if (description.type === "answer") return; // stale answer from removed peer
        ctx = this.ensurePeerConnection(fromId);
      }
      const pc = ctx.pc;
      const neg = ctx.neg;

      const offerCollision =
        description.type === "offer" && (neg.makingOffer || pc.signalingState !== "stable");

      neg.ignoreOffer = !ctx.polite && offerCollision;
      if (neg.ignoreOffer) {
        console.log(`[WebRTC] ignoring colliding offer from ${fromId} (impolite side)`);
        return;
      }

      try {
        neg.isSettingRemoteAnswerPending = description.type === "answer";
        await pc.setRemoteDescription(description);
        neg.isSettingRemoteAnswerPending = false;

        await this.flushPendingCandidates(ctx);

        if (description.type === "offer") {
          await pc.setLocalDescription(); // implicit answer creation
          if (pc.localDescription) {
            this.sendSignal(fromId, {
              type: pc.localDescription.type,
              sdp: pc.localDescription.toJSON(),
              screenStreamId: this.screenAssocStream.id,
            });
          }
        }
      } catch (err) {
        neg.isSettingRemoteAnswerPending = false;
        console.error(`[WebRTC] handling ${description.type} from ${fromId} failed:`, err);
      }
    } else if (signal.type === "ice-candidate") {
      const ctx = this.peers.get(fromId);
      if (!ctx) return; // stale candidate from a removed peer

      if (!ctx.pc.remoteDescription) {
        // Buffer until the remote description arrives, otherwise
        // addIceCandidate throws and connectivity silently breaks.
        ctx.pendingCandidates.push(signal.candidate);
      } else {
        try {
          await ctx.pc.addIceCandidate(new RTCIceCandidate(signal.candidate));
        } catch {
          /* stale or duplicate candidate */
        }
      }
    }
  }

  private async flushPendingCandidates(ctx: PeerContext) {
    const pending = ctx.pendingCandidates.splice(0);
    for (const c of pending) {
      try {
        await ctx.pc.addIceCandidate(new RTCIceCandidate(c));
      } catch {
        /* ignore */
      }
    }
  }

  private removePeer(peerId: string) {
    const t = this.iceRestartTimers.get(peerId);
    if (t) {
      clearTimeout(t);
      this.iceRestartTimers.delete(peerId);
    }
    const ctx = this.peers.get(peerId);
    if (!ctx) return;
    try {
      ctx.pc.close();
    } catch {
      /* already closed */
    }
    this.peers.delete(peerId);
    this.mainStreamIds.delete(peerId);
    this.remoteScreenStreamIds.delete(peerId);
    this.callbacks?.onPeerDisconnected(peerId);
  }

  disconnect() {
    this.cleanupNetworkWatchers?.();
    this.cleanupNetworkWatchers = null;
    this.iceRestartTimers.forEach((t) => clearTimeout(t));
    this.iceRestartTimers.clear();
    this.peers.forEach((ctx) => {
      try {
        ctx.pc.close();
      } catch {
        /* noop */
      }
    });
    this.peers.clear();
    this.mainStreamIds.clear();
    this.remoteScreenStreamIds.clear();
    this.localStream = null;
    this.screenStream = null;
    this.callbacks = null;
    if (this.unsubscribe) {
      this.unsubscribe();
      this.unsubscribe = null;
    }
    this.signaling.disconnect();
  }
}
