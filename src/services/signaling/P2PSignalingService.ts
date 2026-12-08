import { joinRoom, type Room as TrysteroRoom } from "trystero";
import { useRoomStore } from "@/stores/roomStore";
import type { Participant } from "@/types";
import type { ISignalingService, SignalingMessageHandler } from "./types";

const P2P_APP_ID = "kith-rooms-v1";

interface SignalAction {
  send: (data: any, options?: { target?: string | string[] | null }) => Promise<void>;
  onMessage: (
    handler: (data: any, context: { peerId: string; userId: string }) => unknown
  ) => () => void;
}

/**
 * Zero-setup decentralized WebRTC signaling powered by Trystero over public Nostr relays.
 * Exchanges participant presence directly between peers via an encrypted room channel.
 */
export class P2PSignalingService implements ISignalingService {
  readonly id: string;
  name = "";
  isConnected = false;
  currentRoomId: string | null = null;

  private room: TrysteroRoom | null = null;
  private signalAction: SignalAction | null = null;
  private presenceAction: SignalAction | null = null;
  private peerToParticipant = new Map<string, string>();
  private handlers = new Set<SignalingMessageHandler>();

  constructor(participantId: string) {
    this.id = participantId;
  }

  async joinRoom(roomId: string, participantId: string, displayName: string): Promise<void> {
    if (this.room) {
      this.disconnect();
    }

    this.currentRoomId = roomId;
    this.name = displayName;

    const room = joinRoom(
      {
        appId: P2P_APP_ID,
        // Encrypts SDP/ICE/chat signaling payloads over public Nostr relays per room
        password: `kith-p2p-${roomId}`,
      },
      roomId
    );
    this.room = room;

    const signalAction = room.makeAction<any>("kith-sig") as SignalAction;
    const presenceAction = room.makeAction<any>("kith-pres") as SignalAction;
    this.signalAction = signalAction;
    this.presenceAction = presenceAction;

    signalAction.onMessage((payload) => {
      if (!payload || typeof payload !== "object") return;
      if (payload.fromId === participantId) return;
      if (payload.targetId && payload.targetId !== participantId) return;
      this.emit(payload);
    });

    presenceAction.onMessage((payload, { peerId }) => {
      if (!payload || typeof payload !== "object") return;
      if (payload.kind === "hello" && payload.participant?.id) {
        const remote = payload.participant as Participant;
        if (remote.id === participantId) return;
        this.peerToParticipant.set(peerId, remote.id);
        this.emit({
          type: "participant_joined",
          participantId: remote.id,
          participant: remote,
        });
      } else if (payload.kind === "bye" && payload.participantId) {
        this.peerToParticipant.delete(peerId);
        this.emit({
          type: "participant_left",
          participantId: payload.participantId,
        });
      }
    });

    room.onPeerJoin(({ peerId }) => {
      const me = this.buildSelfParticipant(participantId, displayName);
      void presenceAction.send({ kind: "hello", participant: me }, { target: peerId }).catch(() => {});
    });

    room.onPeerLeave(({ peerId }) => {
      const leftId = this.peerToParticipant.get(peerId);
      if (leftId) {
        this.peerToParticipant.delete(peerId);
        this.emit({
          type: "participant_left",
          participantId: leftId,
        });
      }
    });

    this.isConnected = true;

    // Broadcast our profile immediately in case relays already surfaced peers
    const me = this.buildSelfParticipant(participantId, displayName);
    void presenceAction.send({ kind: "hello", participant: me }).catch(() => {});
  }

  send(data: any): boolean {
    if (!this.signalAction || !this.isConnected) return false;

    const envelope = {
      ...data,
      fromId: this.id,
      fromName: this.name,
    };

    let targetPeerId: string | null = null;
    if (data?.targetId) {
      for (const [peerId, partId] of this.peerToParticipant.entries()) {
        if (partId === data.targetId) {
          targetPeerId = peerId;
          break;
        }
      }
    }

    void this.signalAction
      .send(envelope, targetPeerId ? { target: targetPeerId } : undefined)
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
    if (this.presenceAction && this.isConnected) {
      void this.presenceAction
        .send({ kind: "bye", participantId: this.id })
        .catch(() => {});
    }
    this.isConnected = false;
    this.currentRoomId = null;
    this.signalAction = null;
    this.presenceAction = null;
    this.peerToParticipant.clear();

    if (this.room) {
      const r = this.room;
      this.room = null;
      void r.leave().catch(() => {});
    }
  }

  private emit(msg: any) {
    this.handlers.forEach((h) => {
      try {
        h(msg);
      } catch (err) {
        console.error("[P2PSignaling] Handler error:", err);
      }
    });
  }

  private buildSelfParticipant(id: string, displayName: string): Participant {
    const storeSelf = useRoomStore.getState().participant;
    if (storeSelf && storeSelf.id === id) {
      return storeSelf;
    }
    return {
      id,
      displayName,
      color: "#6366f1",
      joinedAt: Date.now(),
      isMuted: false,
      isVideoOn: false,
      isScreenSharing: false,
      role: "member",
    };
  }
}
