import { useCallback, useRef, useEffect } from "react";
import { useRoomStore } from "@/stores/roomStore";
import { updateParticipantStatusWithBackend as updateParticipantStatus } from "@/services/connection/roomBackend";
import type { ScreenShareOptions } from "@/types";
import {
  buildDisplayVideoConstraints,
  DEFAULT_SCREEN_SHARE_OPTIONS,
} from "@/services/webrtc/screenShareConfig";
import { waitForPermissionPrime } from "@/utils/permissions";

/**
 * Centralized media stream management hook.
 * Handles getUserMedia, getDisplayMedia, track enable/disable, and cleanup.
 */
export function useMedia() {
  const localStreamRef = useRef<MediaStream | null>(null);
  const screenStreamRef = useRef<MediaStream | null>(null);

  const {
    isMuted,
    isVideoOn,
    isScreenSharing,
    participant,
    setMuted,
    setVideoOn,
    setScreenSharing,
  } = useRoomStore();

  // ---- Initialize audio ----

  const initAudio = useCallback(async (deviceId?: string): Promise<MediaStream | null> => {
    try {
      await waitForPermissionPrime();
      const audioConstraints: any = {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      };
      if (deviceId) {
        audioConstraints.deviceId = { exact: deviceId };
      }

      const stream = await navigator.mediaDevices.getUserMedia({
        audio: audioConstraints,
        video: false,
      });
      localStreamRef.current = stream;
      window.dispatchEvent(new CustomEvent("kith_permissions_updated"));
      return stream;
    } catch {
      console.warn("[useMedia] Microphone access denied");
      return null;
    }
  }, []);

  // ---- Toggle mute ----

  const toggleMute = useCallback(async (deviceId?: string) => {
    const newMuted = !isMuted;
    setMuted(newMuted);

    if (localStreamRef.current) {
      localStreamRef.current.getAudioTracks().forEach((t) => {
        t.enabled = !newMuted;
      });
    } else if (!newMuted) {
      // First unmute — need to get mic access
      const stream = await initAudio(deviceId);
      if (!stream) {
        setMuted(true);
        return null;
      }
    }

    if (participant) {
      updateParticipantStatus(participant.id, { is_muted: newMuted });
    }

    return localStreamRef.current;
  }, [isMuted, participant, setMuted, initAudio]);

  // ---- Toggle video ----

  const toggleVideo = useCallback(async (deviceId?: string) => {
    const newVideoOn = !isVideoOn;
    setVideoOn(newVideoOn);

    if (newVideoOn) {
      try {
        const videoConstraints: MediaTrackConstraints | boolean = deviceId
          ? { deviceId: { exact: deviceId } }
          : true;
        const videoStream = await navigator.mediaDevices.getUserMedia({
          video: videoConstraints,
        });
        const videoTrack = videoStream.getVideoTracks()[0];

        if (localStreamRef.current) {
          // Stop any stale video tracks before adding the new one
          localStreamRef.current.getVideoTracks().forEach((t) => {
            t.stop();
            localStreamRef.current!.removeTrack(t);
          });
          localStreamRef.current.addTrack(videoTrack);
        } else {
          localStreamRef.current = videoStream;
        }
      } catch {
        setVideoOn(false);
        return localStreamRef.current;
      }
    } else {
      // Stop and remove video tracks
      if (localStreamRef.current) {
        localStreamRef.current.getVideoTracks().forEach((t) => {
          t.stop();
          localStreamRef.current!.removeTrack(t);
        });
      }
    }

    if (participant) {
      updateParticipantStatus(participant.id, { is_video_on: newVideoOn });
    }

    return localStreamRef.current;
  }, [isVideoOn, participant, setVideoOn]);

  // ---- Toggle screen share ----

  const toggleScreenShare = useCallback(async (options: ScreenShareOptions = DEFAULT_SCREEN_SHARE_OPTIONS) => {
    if (!isScreenSharing) {
      try {
        const videoConstraints = buildDisplayVideoConstraints(options);
        let stream: MediaStream;
        try {
          stream = await navigator.mediaDevices.getDisplayMedia({
            video: videoConstraints,
            audio: options.audio
              ? {
                  echoCancellation: false,
                  noiseSuppression: false,
                  autoGainControl: false,
                }
              : false,
          });
        } catch (err) {
          // Some environments reject audio constraints on getDisplayMedia; retry video-only.
          if (options.audio) {
            stream = await navigator.mediaDevices.getDisplayMedia({
              video: videoConstraints,
              audio: false,
            });
          } else {
            throw err;
          }
        }

        const videoTrack = stream.getVideoTracks()[0];
        if (videoTrack && "contentHint" in videoTrack) {
          videoTrack.contentHint = options.contentMode;
        }

        screenStreamRef.current = stream;
        setScreenSharing(true);

        if (participant) {
          updateParticipantStatus(participant.id, {
            is_screen_sharing: true,
          });
        }

        // Auto-stop when user clicks browser's "Stop sharing" button
        videoTrack?.addEventListener("ended", () => {
          screenStreamRef.current = null;
          setScreenSharing(false);
          if (participant) {
            updateParticipantStatus(participant.id, {
              is_screen_sharing: false,
            });
          }
        });

        return stream;
      } catch {
        console.warn("[useMedia] Screen share cancelled");
        return null;
      }
    } else {
      // Stop screen share
      screenStreamRef.current?.getTracks().forEach((t) => t.stop());
      screenStreamRef.current = null;
      setScreenSharing(false);

      if (participant) {
        updateParticipantStatus(participant.id, {
          is_screen_sharing: false,
        });
      }

      return null;
    }
  }, [isScreenSharing, participant, setScreenSharing]);

  const updateScreenShareQuality = useCallback(async (options: ScreenShareOptions) => {
    const stream = screenStreamRef.current;
    if (!stream) return;
    const videoTrack = stream.getVideoTracks()[0];
    if (!videoTrack) return;

    if ("contentHint" in videoTrack) {
      videoTrack.contentHint = options.contentMode;
    }

    try {
      await videoTrack.applyConstraints(buildDisplayVideoConstraints(options));
    } catch {
      // Some capture sources ignore live constraint updates; bitrate tuning still applies.
    }
  }, []);

  // ---- Cleanup all streams ----

  const cleanup = useCallback(() => {
    if (localStreamRef.current) {
      localStreamRef.current.getTracks().forEach((t) => t.stop());
      localStreamRef.current = null;
    }
    if (screenStreamRef.current) {
      screenStreamRef.current.getTracks().forEach((t) => t.stop());
      screenStreamRef.current = null;
    }
  }, []);

  // Auto-cleanup on unmount
  useEffect(() => {
    return () => {
      cleanup();
    };
  }, [cleanup]);

  return {
    localStreamRef,
    screenStreamRef,
    initAudio,
    toggleMute,
    toggleVideo,
    toggleScreenShare,
    updateScreenShareQuality,
    cleanup,
  };
}
