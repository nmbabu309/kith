import { SupabaseSignalingService } from "../signaling/SupabaseSignalingService";

interface PeerCallbacks {
  /** kind: "main" = mic/camera (+aux music audio), "screen" = dedicated screen share */
  onRemoteStream: (peerId: string, stream: MediaStream, kind: "main" | "screen") => void;
  onPeerDisconnected: (peerId: string) => void;
  onDataMessage?: (peerId: string, data: string | ArrayBuffer) => void;
}

const ICE_SERVERS: RTCConfiguration = {
  iceServers: [
    { urls: "stun:stun.l.google.com:19302" },
    { urls: "stun:stun1.l.google.com:19302" },
  ],
};

// Backpressure thresholds for bulk sends (file transfer)
export const DC_HIGH_WATER = 4 * 1024 * 1024;
export const DC_LOW_WATER = 1 * 1024 * 1024;

interface NegotiationState {
  makingOffer: boolean;
  ignoreOffer: boolean;
  isSettingRemoteAnswerPending: boolean;
}

type TrackKind = "audio" | "video" | "aux_audio" | "screen";

interface PeerContext {
  pc: RTCPeerConnection;
  polite: boolean; // fixed per pair: myId < peerId
  neg: NegotiationState;
  pendingCandidates: RTCIceCandidateInit[];
  senders: Map<TrackKind, RTCRtpSender>; // outgoing track slots
  dataChannels: Set<RTCDataChannel>;
}

export class WebRTCManager {
  private signaling: SupabaseSignalingService;
  private peers: Map<string, PeerContext> = new Map();
  private localStream: MediaStream | null = null;
  private screenStream: MediaStream | null = null;
  private auxAudioStream: MediaStream | null = null;
  private callbacks: PeerCallbacks | null = null;
  private myId: string = "";
  private unsubscribe: (() => void) | null = null;
  // peerId -> stream ids classified as the peer's "main" stream
  private mainStreamIds: Map<string, Set<string>> = new Map();

  constructor(signaling: SupabaseSignalingService) {
    this.signaling = signaling;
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

  setScreenStream(stream: MediaStream | null) {
    this.screenStream = stream;
    this.peers.forEach((ctx) => {
      this.replaceTrackSlot(ctx, stream, "screen");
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
          if (msg.senderId !== this.myId && msg.senderId) {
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

    const pc = new RTCPeerConnection(ICE_SERVERS);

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
      if (pc.iceConnectionState === "failed") {
        console.warn(`[WebRTC] ICE failed with ${peerId}, restarting...`);
        // Only ONE side retries, otherwise both recreate and glare forever.
        if (!ctx.polite) {
          setTimeout(() => {
            this.removePeer(peerId);
            this.ensurePeerConnection(peerId);
          }, 1000 + Math.random() * 500);
        }
      }
    };

    pc.onconnectionstatechange = () => {
      if (pc.connectionState === "closed" || pc.connectionState === "failed") {
        this.removePeer(peerId);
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
    }
    if (this.auxAudioStream && this.localStream) {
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
    // Screen gets its own synthetic MediaStream so the receiving side sees a
    // distinct stream object and can separate camera vs screen reliably.
    // Aux music audio joins the main stream so it plays in the same tile audio.
    let assoc: MediaStream;
    if (kind === "screen") {
      assoc = new MediaStream([track]);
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
      // addTrack triggers onnegotiationneeded automatically — nothing to do.
    } catch (err) {
      console.error(`[WebRTC] addTrack(${kind}) failed:`, err);
    }
  }

  /**
   * Decide whether an incoming stream is the peer's mic/camera ("main") or a
   * dedicated screen share ("screen"). Evaluated once per stream id:
   *   - carries audio            -> main
   *   - seen before as main      -> main
   *   - we already have a main   -> screen
   *   - first stream from a peer -> main
   */
  private classifyStream(peerId: string, stream: MediaStream): "main" | "screen" {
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
    const ctx = this.peers.get(peerId);
    if (!ctx) return;
    try {
      ctx.pc.close();
    } catch {
      /* already closed */
    }
    this.peers.delete(peerId);
    this.mainStreamIds.delete(peerId);
    this.callbacks?.onPeerDisconnected(peerId);
  }

  disconnect() {
    this.peers.forEach((ctx) => {
      try {
        ctx.pc.close();
      } catch {
        /* noop */
      }
    });
    this.peers.clear();
    this.mainStreamIds.clear();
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
