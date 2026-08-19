import { SupabaseSignalingService } from "../signaling/SupabaseSignalingService";

interface PeerCallbacks {
  onRemoteStream: (peerId: string, stream: MediaStream) => void;
  onPeerDisconnected: (peerId: string) => void;
  onDataMessage?: (peerId: string, data: string | ArrayBuffer) => void;
}

const ICE_SERVERS: RTCConfiguration = {
  iceServers: [
    { urls: "stun:stun.l.google.com:19302" },
    { urls: "stun:stun1.l.google.com:19302" },
  ],
};

export class WebRTCManager {
  private signaling: SupabaseSignalingService;
  private peers: Map<string, RTCPeerConnection> = new Map();
  private senders: Map<string, Map<string, RTCRtpSender>> = new Map(); // peerId -> trackKind -> sender
  private dataChannels: Map<string, RTCDataChannel> = new Map();
  private localStream: MediaStream | null = null;
  private screenStream: MediaStream | null = null;
  private auxAudioStream: MediaStream | null = null;
  private callbacks: PeerCallbacks | null = null;
  private myId: string = "";
  private unsubscribe: (() => void) | null = null;

  constructor(signaling: SupabaseSignalingService) {
    this.signaling = signaling;
  }

  setCallbacks(cb: PeerCallbacks) {
    this.callbacks = cb;
  }

  setLocalStream(stream: MediaStream | null) {
    const oldStream = this.localStream;
    this.localStream = stream;

    // Replace tracks on all existing peer connections
    this.peers.forEach((pc, peerId) => {
      this.replaceTracksOnPeer(peerId, pc, stream, "audio");
      this.replaceTracksOnPeer(peerId, pc, stream, "video");
    });
  }

  broadcastData(data: string | ArrayBuffer) {
    this.dataChannels.forEach((dc) => {
      if (dc.readyState === "open") {
        dc.send(data as any);
      }
    });
  }

  setScreenStream(stream: MediaStream | null) {
    this.screenStream = stream;
    // Replace the main video track with the screen share track (or fallback to webcam)
    this.peers.forEach((pc, peerId) => {
      const streamToUse = stream || (this.localStream?.getVideoTracks().length ? this.localStream : null);
      this.replaceTracksOnPeer(peerId, pc, streamToUse, "video");
    });
  }

  setAuxAudioStream(stream: MediaStream | null) {
    this.auxAudioStream = stream;
    this.peers.forEach((pc, peerId) => {
      this.replaceTracksOnPeer(peerId, pc, stream, "aux_audio");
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
          if (msg.participantId !== this.myId) {
            await this.createPeerConnection(msg.participantId, true);
          }
          break;
        case "webrtc_signal":
          if (msg.senderId !== this.myId) {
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
      if (id !== this.myId && !this.peers.has(id)) {
        await this.createPeerConnection(id, true);
      }
    }
  }

  private async replaceTracksOnPeer(
    peerId: string,
    pc: RTCPeerConnection,
    stream: MediaStream | null,
    kind: "audio" | "video" | "aux_audio" | "screen"
  ) {
    const senderMap = this.senders.get(peerId) || new Map<string, RTCRtpSender>();
    this.senders.set(peerId, senderMap);

    const existingSender = senderMap.get(kind);
    const tracks = stream 
      ? (kind === "video" || kind === "screen" ? stream.getVideoTracks() : stream.getAudioTracks()) 
      : [];
    const newTrack = tracks[0] || null;

    if (existingSender) {
      try {
        await existingSender.replaceTrack(newTrack);
      } catch {
        // If replaceTrack fails, remove and re-add
        if (newTrack && stream) {
          pc.removeTrack(existingSender);
          const targetStream = (kind === "aux_audio" && this.localStream) ? this.localStream : stream;
          const sender = pc.addTrack(newTrack, targetStream);
          senderMap.set(kind, sender);
          await this.renegotiate(peerId, pc);
        }
      }
    } else if (newTrack && stream) {
      const targetStream = (kind === "aux_audio" && this.localStream) ? this.localStream : stream;
      const sender = pc.addTrack(newTrack, targetStream);
      senderMap.set(kind, sender);
      await this.renegotiate(peerId, pc);
    }
  }

  private async renegotiate(peerId: string, pc: RTCPeerConnection) {
    if (pc.signalingState === "stable") {
      try {
        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);
        this.signaling.send({
          type: "webrtc_signal",
          targetId: peerId,
          signal: { type: "offer", sdp: pc.localDescription?.toJSON() },
        });
      } catch (err) {
        console.error("[WebRTC] Renegotiation failed:", err);
      }
    }
  }

  private async createPeerConnection(
    targetId: string,
    asInitiator: boolean
  ): Promise<RTCPeerConnection> {
    // Close existing connection if any
    if (this.peers.has(targetId)) {
      this.peers.get(targetId)!.close();
      this.peers.delete(targetId);
      this.senders.delete(targetId);
      this.dataChannels.delete(targetId);
    }

    const pc = new RTCPeerConnection(ICE_SERVERS);
    this.peers.set(targetId, pc);

    const senderMap = new Map<string, RTCRtpSender>();
    this.senders.set(targetId, senderMap);

    // Add local tracks
    if (this.localStream) {
      this.localStream.getAudioTracks().forEach((t) => {
        const sender = pc.addTrack(t, this.localStream!);
        senderMap.set("audio", sender);
      });
      
      const activeVideoStream = this.screenStream || this.localStream;
      activeVideoStream.getVideoTracks().forEach((t) => {
        const sender = pc.addTrack(t, this.localStream!);
        senderMap.set("video", sender);
      });
    }
    
    if (this.auxAudioStream && this.localStream) {
      this.auxAudioStream.getAudioTracks().forEach((t) => {
        const sender = pc.addTrack(t, this.localStream!);
        senderMap.set("aux_audio", sender);
      });
    }

    // Handle remote tracks
    pc.ontrack = (event) => {
      if (event.streams && event.streams[0] && this.callbacks) {
        this.callbacks.onRemoteStream(targetId, event.streams[0]);
      }
    };

    // Data Channels
    const setupDataChannel = (dc: RTCDataChannel) => {
      dc.binaryType = "arraybuffer";
      this.dataChannels.set(targetId, dc);
      dc.onmessage = (event) => {
        if (this.callbacks?.onDataMessage) {
          this.callbacks.onDataMessage(targetId, event.data);
        }
      };
      dc.onclose = () => {
        this.dataChannels.delete(targetId);
      };
    };

    if (asInitiator) {
      const dc = pc.createDataChannel("file_transfer", { ordered: true });
      setupDataChannel(dc);
    } else {
      pc.ondatachannel = (event) => {
        setupDataChannel(event.channel);
      };
    }

    // Handle ICE candidates
    pc.onicecandidate = (event) => {
      if (event.candidate) {
        this.signaling.send({
          type: "webrtc_signal",
          targetId,
          signal: {
            type: "ice-candidate",
            candidate: event.candidate.toJSON(),
          },
        });
      }
    };

    pc.oniceconnectionstatechange = () => {
      if (pc.iceConnectionState === "failed") {
        console.warn(`[WebRTC] ICE Connection with ${targetId} failed. Auto-reconnecting...`);
        // Tie-breaker: only one peer initiates the reconnect to avoid glare
        const isInitiator = this.myId > targetId;
        setTimeout(() => {
          this.createPeerConnection(targetId, isInitiator);
        }, 1000 + Math.random() * 500);
      }
    };

    // Handle connection state changes for cleanup
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === "closed") {
        this.removePeer(targetId);
      }
    };

    // Handle negotiation needed (fired when tracks are added/removed)
    pc.onnegotiationneeded = async () => {
      if (asInitiator && pc.signalingState === "stable") {
        try {
          const offer = await pc.createOffer();
          await pc.setLocalDescription(offer);
          this.signaling.send({
            type: "webrtc_signal",
            targetId,
            signal: { type: "offer", sdp: pc.localDescription?.toJSON() },
          });
        } catch (err) {
          console.error("[WebRTC] Offer creation failed:", err);
        }
      }
    };

    // Create offer if initiator
    if (asInitiator) {
      try {
        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);
        this.signaling.send({
          type: "webrtc_signal",
          targetId,
          signal: { type: "offer", sdp: pc.localDescription?.toJSON() },
        });
      } catch (err) {
        console.error("[WebRTC] Offer creation failed:", err);
      }
    }

    return pc;
  }

  private async handleSignal(fromId: string, signal: any): Promise<void> {
    let pc = this.peers.get(fromId);

    if (signal.type === "offer") {
      // Always create fresh connection for incoming offers
      pc = await this.createPeerConnection(fromId, false);
      try {
        await pc.setRemoteDescription(new RTCSessionDescription(signal.sdp));
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        this.signaling.send({
          type: "webrtc_signal",
          targetId: fromId,
          signal: { type: "answer", sdp: pc.localDescription?.toJSON() },
        });
      } catch (err) {
        console.error("[WebRTC] Answer failed:", err);
      }
    } else if (signal.type === "answer") {
      if (pc && pc.signalingState === "have-local-offer") {
        try {
          await pc.setRemoteDescription(new RTCSessionDescription(signal.sdp));
        } catch (err) {
          console.error("[WebRTC] Setting remote answer failed:", err);
        }
      }
    } else if (signal.type === "ice-candidate") {
      if (pc) {
        try {
          await pc.addIceCandidate(new RTCIceCandidate(signal.candidate));
        } catch {
          // Ignore stale candidates
        }
      }
    }
  }

  private removePeer(peerId: string) {
    if (this.peers.has(peerId)) {
      this.peers.get(peerId)!.close();
      this.peers.delete(peerId);
      this.senders.delete(peerId);
      this.dataChannels.delete(peerId);
      if (this.callbacks) {
        this.callbacks.onPeerDisconnected(peerId);
      }
    }
  }

  disconnect() {
    this.peers.forEach((pc) => pc.close());
    this.peers.clear();
    this.senders.clear();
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
