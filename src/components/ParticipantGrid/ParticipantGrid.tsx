import { useEffect, useRef } from "react";
import type { Participant } from "@/types";
import { Video, MicOff, MonitorUp, Mic, Crown } from "lucide-react";
import { useSpeakingDetector } from "@/hooks/useSpeakingDetector";

interface ParticipantGridProps {
  participants: Participant[];
  localParticipant: Participant | undefined;
  localStream?: MediaStream | null;
  localStreamVersion?: number;
  remoteStreams?: Map<string, MediaStream>;
  audioOutputId?: string;
  onRequestRemoteControl?: (targetId: string) => void;
}

function AudioTrackPlayer({
  track,
  audioOutputId,
}: {
  track: MediaStreamTrack;
  audioOutputId?: string;
}) {
  const audioRef = useRef<HTMLAudioElement>(null);

  useEffect(() => {
    const el = audioRef.current;
    if (!el) return;
    el.srcObject = new MediaStream([track]);
    el.play().catch((e) => {
      console.warn("Autoplay blocked", e);
      window.dispatchEvent(new CustomEvent("audio_blocked"));
    });
  }, [track]);

  useEffect(() => {
    const el = audioRef.current as (HTMLAudioElement & { setSinkId?: (id: string) => Promise<void> }) | null;
    if (el && audioOutputId && el.setSinkId) {
      el.setSinkId(audioOutputId).catch(() => {});
    }
  }, [audioOutputId]);

  return <audio ref={audioRef} autoPlay playsInline style={{ display: "none" }} />;
}

function ParticipantTile({
  participant,
  isLocal,
  stream,
  streamVersion,
  audioOutputId,
  onRequestRemoteControl,
}: {
  participant: Participant;
  isLocal: boolean;
  stream?: MediaStream | null;
  streamVersion?: number;
  audioOutputId?: string;
  onRequestRemoteControl?: () => void;
}) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const isSpeaking = useSpeakingDetector(stream, !participant.isMuted, streamVersion);

  const showVideo = Boolean(
    stream && participant.isVideoOn && stream.getVideoTracks().length > 0
  );

  // Attach video stream whenever stream, showVideo, or streamVersion changes
  useEffect(() => {
    if (videoRef.current && stream && showVideo) {
      videoRef.current.srcObject = stream;
    }
  }, [stream, showVideo, streamVersion]);

  return (
    <div
      className={`participant-tile ${isLocal ? "local" : ""} ${isSpeaking ? "speaking" : ""}`}
      style={{ ["--tile-accent" as string]: participant.color } as React.CSSProperties}
    >
      {/* Dynamic audio elements — one for each audio track (e.g. mic + music) */}
      {!isLocal &&
        stream &&
        stream.getAudioTracks().map((track) => (
          <AudioTrackPlayer key={track.id} track={track} audioOutputId={audioOutputId} />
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
        <div className="tile-stage">
          <div className="tile-aura" aria-hidden="true" />
          <div
            className={`tile-avatar-circle ${isSpeaking ? "speaking" : ""}`}
            style={{ backgroundColor: participant.color }}
          >
            {participant.displayName[0]?.toUpperCase()}
          </div>
        </div>
      )}

      <div className="tile-info">
        <span className="tile-name">
          {participant.displayName}
          {isLocal && <span className="you-tag">you</span>}
          {participant.role === "owner" && (
            <span className="owner-crown" title="Host">
              <Crown size={11} />
            </span>
          )}
        </span>
        <div className="tile-status">
          {isSpeaking && !participant.isMuted && (
            <span className="eq-bars" aria-hidden="true">
              <span />
              <span />
              <span />
            </span>
          )}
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
  localStreamVersion = 0,
  remoteStreams,
  audioOutputId,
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
            streamVersion={isLocal ? localStreamVersion : 0}
            audioOutputId={audioOutputId}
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
