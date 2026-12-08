export type SignalingMessageHandler = (msg: any) => void;

export interface ISignalingService {
  readonly id: string;
  readonly name: string;
  readonly isConnected: boolean;
  readonly currentRoomId: string | null;
  joinRoom(roomId: string, participantId: string, displayName: string): Promise<void>;
  send(data: any): boolean;
  onMessage(handler: SignalingMessageHandler): () => void;
  disconnect(): void;
}
