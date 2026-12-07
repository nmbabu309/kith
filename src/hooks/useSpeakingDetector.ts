import { useEffect, useState } from "react";

/**
 * Monitors the first live audio track in a MediaStream using Web Audio AnalyserNode
 * and returns true when voice energy crosses a speech threshold.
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

    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    let ctx: AudioContext | null = null;
    let timer: ReturnType<typeof setInterval> | null = null;

    try {
      ctx = new AudioCtx();
      const source = ctx.createMediaStreamSource(new MediaStream([audioTrack]));
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      analyser.smoothingTimeConstant = 0.5;
      source.connect(analyser);

      const bins = new Uint8Array(analyser.frequencyBinCount);
      let holdFrames = 0;

      timer = setInterval(() => {
        if (!audioTrack.enabled) {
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
      }, 90);
    } catch {
      setIsSpeaking(false);
    }

    return () => {
      if (timer) clearInterval(timer);
      if (ctx && ctx.state !== "closed") {
        ctx.close().catch(() => {});
      }
      setIsSpeaking(false);
    };
  }, [stream, enabled, streamVersion]);

  return isSpeaking;
}
