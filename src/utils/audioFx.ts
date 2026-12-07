/**
 * Zero-asset Web Audio synthesizer for UI feedback, soundboard SFX, and easter eggs.
 * Runs 100% locally in the browser/WebView with sub-millisecond latency.
 */

export type SoundboardId = "airhorn" | "rimshot" | "pop" | "chime" | "sad" | "fanfare";

export interface SoundboardItem {
  id: SoundboardId;
  label: string;
  emoji: string;
}

export const SOUNDBOARD_ITEMS: SoundboardItem[] = [
  { id: "pop", label: "Pop", emoji: "🫧" },
  { id: "chime", label: "Chime", emoji: "✨" },
  { id: "rimshot", label: "Ba-dum-tss", emoji: "🥁" },
  { id: "airhorn", label: "Airhorn", emoji: "📣" },
  { id: "sad", label: "Sad Trombone", emoji: "🎺" },
];

let sharedCtx: AudioContext | null = null;

function getCtx(): AudioContext | null {
  if (typeof window === "undefined") return null;
  const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtx) return null;
  if (!sharedCtx) {
    sharedCtx = new AudioCtx();
  }
  if (sharedCtx.state === "suspended") {
    sharedCtx.resume().catch(() => {});
  }
  return sharedCtx;
}

function tone(
  ctx: AudioContext,
  freq: number,
  startOffset: number,
  duration: number,
  type: OscillatorType = "sine",
  gainPeak = 0.14,
  endFreq?: number
) {
  const now = ctx.currentTime + startOffset;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, now);
  if (endFreq !== undefined) {
    osc.frequency.exponentialRampToValueAtTime(Math.max(20, endFreq), now + duration);
  }
  gain.gain.setValueAtTime(0.0001, now);
  gain.gain.exponentialRampToValueAtTime(gainPeak, now + 0.015);
  gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);
  osc.connect(gain);
  gain.connect(ctx.destination);
  osc.start(now);
  osc.stop(now + duration + 0.02);
}

export function playSoundboard(id: SoundboardId) {
  const ctx = getCtx();
  if (!ctx) return;

  try {
    switch (id) {
      case "pop":
        tone(ctx, 320, 0, 0.09, "sine", 0.16, 780);
        break;
      case "chime":
        tone(ctx, 587.33, 0, 0.25, "triangle", 0.12);
        tone(ctx, 880, 0.08, 0.35, "triangle", 0.12);
        tone(ctx, 1174.66, 0.16, 0.45, "sine", 0.1);
        break;
      case "rimshot":
        tone(ctx, 180, 0, 0.08, "triangle", 0.18, 90);
        tone(ctx, 220, 0.11, 0.08, "triangle", 0.18, 110);
        tone(ctx, 900, 0.24, 0.28, "sawtooth", 0.07, 450);
        break;
      case "airhorn":
        tone(ctx, 440, 0, 0.14, "sawtooth", 0.1);
        tone(ctx, 554.37, 0, 0.14, "sawtooth", 0.09);
        tone(ctx, 440, 0.17, 0.42, "sawtooth", 0.11);
        tone(ctx, 554.37, 0.17, 0.42, "sawtooth", 0.1);
        break;
      case "sad":
        tone(ctx, 311.13, 0, 0.24, "sawtooth", 0.09);
        tone(ctx, 293.66, 0.26, 0.24, "sawtooth", 0.09);
        tone(ctx, 277.18, 0.52, 0.24, "sawtooth", 0.09);
        tone(ctx, 261.63, 0.78, 0.55, "sawtooth", 0.1, 220);
        break;
      case "fanfare":
        tone(ctx, 523.25, 0, 0.14, "triangle", 0.13);
        tone(ctx, 659.25, 0.11, 0.14, "triangle", 0.13);
        tone(ctx, 783.99, 0.22, 0.14, "triangle", 0.13);
        tone(ctx, 1046.5, 0.34, 0.48, "triangle", 0.16);
        break;
    }
  } catch {
    /* ignore audio context restrictions */
  }
}

export function playUiCue(kind: "join" | "leave" | "mute" | "unmute" | "message") {
  const ctx = getCtx();
  if (!ctx) return;
  try {
    switch (kind) {
      case "join":
        tone(ctx, 523.25, 0, 0.1, "sine", 0.07);
        tone(ctx, 783.99, 0.08, 0.16, "sine", 0.08);
        break;
      case "leave":
        tone(ctx, 523.25, 0, 0.1, "sine", 0.07);
        tone(ctx, 349.23, 0.08, 0.16, "sine", 0.07);
        break;
      case "mute":
        tone(ctx, 420, 0, 0.07, "sine", 0.06, 280);
        break;
      case "unmute":
        tone(ctx, 320, 0, 0.07, "sine", 0.06, 520);
        break;
      case "message":
        tone(ctx, 740, 0, 0.06, "sine", 0.04);
        break;
    }
  } catch {
    /* ignore */
  }
}
