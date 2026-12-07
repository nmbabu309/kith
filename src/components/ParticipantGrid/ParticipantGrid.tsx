import { useEffect, useRef, useState } from "react";
import type { Participant } from "@/types";
import { Video, MicOff, MonitorUp, Mic, Crown, Volume2, VolumeX } from "lucide-react";
import { useSpeakingDetector } from "@/hooks/useSpeakingDetector";
import { useRoomStore } from "@/stores/roomStore";
import { getSharedAudioContext } from "@/utils/audioFx";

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
  volume = 1,
  pan = 0,
}: {
  track: MediaStreamTrack;
  audioOutputId?: string;
  volume?: number;
  pan?: number;
}) {
  const audioRef = useRef<HTMLAudioElement>(null);
  const gainRef = useRef<GainNode | null>(null);
  const pannerRef = useRef<StereoPannerNode | null>(null);

  const needsWebAudio = Math.abs(volume - 1) > 0.01 || Math.abs(pan) > 0.01;

  useEffect(() => {
    const el = audioRef.current;
    if (!el) return;
    const stream = new MediaStream([track]);
    el.srcObject = stream;
    el.play().catch((e) => {
      console.warn("Autoplay blocked", e);
      window.dispatchEvent(new CustomEvent("audio_blocked"));
    });
  }, [track]);

  useEffect(() => {
    const el = audioRef.current as
      | (HTMLAudioElement & { setSinkId?: (id: string) => Promise<void> })
      | null;
    if (el && audioOutputId && el.setSinkId) {
      el.setSinkId(audioOutputId).catch(() => {});
    }
    const ctx = getSharedAudioContext() as
      | (AudioContext & { setSinkId?: (id: string) => Promise<void> })
      | null;
    if (ctx && audioOutputId && typeof ctx.setSinkId === "function") {
      ctx.setSinkId(audioOutputId).catch(() => {});
    }
  }, [audioOutputId]);

  useEffect(() => {
    const el = audioRef.current;
    if (!el) return;

    if (!needsWebAudio) {
      el.muted = false;
      el.volume = 1;
      return;
    }

    const ctx = getSharedAudioContext();
    if (!ctx) {
      el.muted = false;
      el.volume = Math.min(1, volume);
      return;
    }

    const stream = new MediaStream([track]);
    const source = ctx.createMediaStreamSource(stream);
    const gainNode = ctx.createGain();
    gainNode.gain.value = volume;

    let lastNode: AudioNode = gainNode;
    if (typeof ctx.createStereoPanner === "function") {
      const panner = ctx.createStereoPanner();
      panner.pan.value = pan;
      gainNode.connect(panner);
      pannerRef.current = panner;
      lastNode = panner;
    }
    lastNode.connect(ctx.destination);
    source.connect(gainNode);
    gainRef.current = gainNode;

    const syncMute = () => {
      if (ctx.state === "running") {
        el.muted = true;
      } else {
        el.muted = false;
        el.volume = Math.min(1, volume);
      }
    };
    syncMute();
    ctx.addEventListener("statechange", syncMute);

    return () => {
      ctx.removeEventListener("statechange", syncMute);
      try { source.disconnect(); } catch {}
      try { gainNode.disconnect(); } catch {}
      try { pannerRef.current?.disconnect(); } catch {}
      gainRef.current = null;
      pannerRef.current = null;
      el.muted = false;
      el.volume = 1;
    };
  }, [track, needsWebAudio]);

  useEffect(() => {
    const el = audioRef.current;
    const ctx = getSharedAudioContext();
    if (gainRef.current && ctx) {
      gainRef.current.gain.setTargetAtTime(volume, ctx.currentTime, 0.03);
    } else if (el) {
      el.volume = Math.min(1, volume);
    }
  }, [volume]);

  useEffect(() => {
    const ctx = getSharedAudioContext();
    if (pannerRef.current && ctx) {
      pannerRef.current.pan.setTargetAtTime(pan, ctx.currentTime, 0.04);
    }
  }, [pan]);

  return <audio ref={audioRef} autoPlay playsInline style={{ display: "none" }} />;
}

function ParticipantTile({
  participant,
  isLocal,
  stream,
  streamVersion,
  audioOutputId,
  pan = 0,
  onRequestRemoteControl,
}: {
  participant: Participant;
  isLocal: boolean;
  stream?: MediaStream | null;
  streamVersion?: number;
  audioOutputId?: string;
  pan?: number;
  onRequestRemoteControl?: () => void;
}) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const volumePopoverRef = useRef<HTMLDivElement>(null);
  const [showVol, setShowVol] = useState(false);
  const volume = useRoomStore((s) => s.participantVolumes[participant.id] ?? 1);
  const setParticipantVolume = useRoomStore((s) => s.setParticipantVolume);
  const isSpeaking = useSpeakingDetector(stream, !participant.isMuted, streamVersion);

  useEffect(() => {
    if (!showVol) return;
    const onDown = (e: MouseEvent) => {
      if (volumePopoverRef.current && !volumePopoverRef.current.contains(e.target as Node)) {
        setShowVol(false);
      }
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [showVol]);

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
          <AudioTrackPlayer
            key={track.id}
            track={track}
            audioOutputId={audioOutputId}
            volume={volume}
            pan={pan}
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
          {!isLocal && (
            <div className="tile-volume-wrap" ref={volumePopoverRef}>
              <button
                type="button"
                className={`tile-control-btn ${volume !== 1 ? "adjusted" : ""}`}
                onClick={() => setShowVol((s) => !s)}
                title={`Adjust ${participant.displayName}'s volume (${Math.round(volume * 100)}%)`}
              >
                {volume === 0 ? <VolumeX size={12} /> : <Volume2 size={12} />}
              </button>
              {showVol && (
                <div className="tile-volume-popover" onClick={(e) => e.stopPropagation()}>
                  <div className="tile-volume-head">
                    <span>Volume</span>
                    <strong>{Math.round(volume * 100)}%</strong>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={2}
                    step={0.05}
                    value={volume}
                    onChange={(e) =>
                      setParticipantVolume(participant.id, parseFloat(e.target.value))
                    }
                  />
                  <div className="tile-volume-presets">
                    <button type="button" onClick={() => setParticipantVolume(participant.id, 0)}>
                      Mute
                    </button>
                    <button type="button" onClick={() => setParticipantVolume(participant.id, 1)}>
                      100%
                    </button>
                    <button type="button" onClick={() => setParticipantVolume(participant.id, 1.5)}>
                      150%
                    </button>
                    <button type="button" onClick={() => setParticipantVolume(participant.id, 2)}>
                      200%
                    </button>
                  </div>
                </div>
              )}
            </div>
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
  const spatialAudioEnabled = useRoomStore((s) => s.spatialAudioEnabled);

  if (participants.length === 0) {
    return (
      <div className="participant-grid empty">
        <p>No participants yet. Share the room code to invite friends!</p>
      </div>
    );
  }

  const remoteList = participants.filter((p) => p.id !== localParticipant?.id);

  return (
    <div className="participant-grid">
      {participants.map((p) => {
        const isLocal = p.id === localParticipant?.id;
        const stream = isLocal ? localStream : remoteStreams?.get(p.id);
        let pan = 0;
        if (!isLocal && spatialAudioEnabled && remoteList.length > 1) {
          const rIdx = remoteList.findIndex((rp) => rp.id === p.id);
          if (rIdx >= 0) {
            pan = (rIdx / (remoteList.length - 1)) * 1.3 - 0.65;
          }
        }
        return (
          <ParticipantTile
            key={p.id}
            participant={p}
            isLocal={isLocal}
            stream={stream}
            streamVersion={isLocal ? localStreamVersion : 0}
            audioOutputId={audioOutputId}
            pan={pan}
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
