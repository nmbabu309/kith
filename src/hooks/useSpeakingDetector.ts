import { useEffect, useState } from "react";

let sharedAnalyserCtx: AudioContext | null = null;

function getSharedAnalyserContext(): AudioContext | null {
  if (typeof window === "undefined") return null;
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtx) return null;
  if (!sharedAnalyserCtx || sharedAnalyserCtx.state === "closed") {
    sharedAnalyserCtx = new AudioCtx();
  }
  if (sharedAnalyserCtx.state === "suspended") {
    sharedAnalyserCtx.resume().catch(() => {});
  }
  return sharedAnalyserCtx;
}

/**
 * Monitors the first live audio track in a MediaStream using a shared singleton
 * Web Audio AnalyserNode and returns true when voice energy crosses threshold.
 */
export function useSpeakingDetector(
  stream: MediaStream | null | undefined,
  enabled: boolean,
  streamVersion = 0
): boolean {
  const [isSpeaking, setIsSpeaking] = useState(false);

  useEffect(() => {
    if (!enabled || !stream) {
      setIsSpeaking(false);
      return;
    }

    const audioTrack = stream.getAudioTracks()[0];
    if (!audioTrack || audioTrack.readyState !== "live") {
      setIsSpeaking(false);
      return;
    }

    const ctx = getSharedAnalyserContext();
    if (!ctx) return;

    let source: MediaStreamAudioSourceNode | null = null;
    let analyser: AnalyserNode | null = null;
    let timer: ReturnType<typeof setInterval> | null = null;

    try {
      source = ctx.createMediaStreamSource(new MediaStream([audioTrack]));
      analyser = ctx.createAnalyser();
      analyser.fftSize = 128;
      analyser.smoothingTimeConstant = 0.45;
      source.connect(analyser);

      const bins = new Uint8Array(analyser.frequencyBinCount);
      let holdFrames = 0;

      timer = setInterval(() => {
        if (!audioTrack.enabled || !analyser) {
          setIsSpeaking(false);
          return;
        }
        analyser.getByteFrequencyData(bins);
        let sum = 0;
        for (let i = 0; i < bins.length; i++) sum += bins[i];
        const avg = sum / bins.length;

        if (avg > 14) {
          holdFrames = 3;
          setIsSpeaking(true);
        } else if (holdFrames > 0) {
          holdFrames -= 1;
        } else {
          setIsSpeaking(false);
        }
      }, 80);
    } catch {
      setIsSpeaking(false);
    }

    return () => {
      if (timer) clearInterval(timer);
      try {
        source?.disconnect();
        analyser?.disconnect();
      } catch {
        /* already disconnected */
      }
      setIsSpeaking(false);
    };
  }, [stream, enabled, streamVersion]);

  return isSpeaking;
}
