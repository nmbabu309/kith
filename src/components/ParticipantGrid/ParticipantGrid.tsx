import { useEffect, useRef } from "react";
import type { Participant } from "@/types";
import { Video, MicOff, MonitorUp, Mic } from "lucide-react";

interface ParticipantGridProps {
  participants: Participant[];
  localParticipant: Participant | undefined;
  localStream?: MediaStream | null;
  remoteStreams?: Map<string, MediaStream>;
  onRequestRemoteControl?: (targetId: string) => void;
}

function ParticipantTile({
  participant,
  isLocal,
  stream,
  onRequestRemoteControl,
}: {
  participant: Participant;
  isLocal: boolean;
  stream?: MediaStream | null;
  onRequestRemoteControl?: () => void;
}) {
  const videoRef = useRef<HTMLVideoElement>(null);

  // Attach video stream
  useEffect(() => {
    if (videoRef.current && stream) {
      videoRef.current.srcObject = stream;
    }
  }, [stream]);

  const showVideo = stream && (participant.isVideoOn || participant.isScreenSharing) && stream.getVideoTracks().length > 0;

  return (
    <div className={`participant-tile ${isLocal ? "local" : ""}`}>
      {/* Dynamic audio elements — one for each audio track (e.g. mic + music) */}
      {!isLocal && stream && stream.getAudioTracks().map((track) => (
        <audio
          key={track.id}
          autoPlay
          playsInline
          style={{ display: "none" }}
          ref={(el) => {
            if (el && !el.srcObject) {
              const newStream = new MediaStream([track]);
              el.srcObject = newStream;
              el.play().catch(e => {
                console.warn("Autoplay blocked", e);
                window.dispatchEvent(new CustomEvent("audio_blocked"));
              });
            }
          }}
        />
      ))}

      {showVideo ? (
        <video
          ref={videoRef}
          autoPlay
          playsInline
          muted={true}
          className="tile-video"
        />
      ) : (
        <div className="tile-avatar" style={{ backgroundColor: participant.color }}>
          {participant.displayName[0]?.toUpperCase()}
        </div>
      )}

      <div className="tile-info">
        <span className="tile-name">
          {participant.displayName}
          {isLocal && " (You)"}
        </span>
        <div className="tile-status">
          {participant.isMuted ? (
            <span className="tile-status-item muted" title="Muted">
              <MicOff size={14} />
            </span>
          ) : (
            <span className="tile-status-item speaking" title="Mic on">
              <Mic size={14} />
            </span>
          )}
          {participant.isVideoOn && (
            <span className="tile-status-item video" title="Video on">
              <Video size={14} />
            </span>
          )}
          {participant.isScreenSharing && (
            <span className="tile-status-item screen" title="Sharing screen">
              <MonitorUp size={14} />
            </span>
          )}
          {!isLocal && onRequestRemoteControl && (
            <button
              className="tile-control-btn"
              onClick={onRequestRemoteControl}
              title="Request remote control"
            >
              <MonitorUp size={12} />
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

export default function ParticipantGrid({
  participants,
  localParticipant,
  localStream,
  remoteStreams,
  onRequestRemoteControl,
}: ParticipantGridProps) {
  if (participants.length === 0) {
    return (
      <div className="participant-grid empty">
        <p>No participants yet. Share the room code to invite friends!</p>
      </div>
    );
  }

  return (
    <div className="participant-grid">
      {participants.map((p) => {
        const isLocal = p.id === localParticipant?.id;
        const stream = isLocal ? localStream : remoteStreams?.get(p.id);
        return (
          <ParticipantTile
            key={p.id}
            participant={p}
            isLocal={isLocal}
            stream={stream}
            onRequestRemoteControl={
              !isLocal && onRequestRemoteControl
                ? () => onRequestRemoteControl(p.id)
                : undefined
            }
          />
        );
      })}
    </div>
  );
}
