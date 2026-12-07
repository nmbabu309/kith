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

export function getSharedAudioContext(): AudioContext | null {
  if (typeof window === "undefined") return null;
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtx) return null;
  if (!sharedCtx) {
    sharedCtx = new AudioCtx();
  }
  if (sharedCtx.state === "suspended") {
    sharedCtx.resume().catch(() => {});
  }
  return sharedCtx;
}

function getCtx(): AudioContext | null {
  return getSharedAudioContext();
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

// ============================================
// Procedural Ambient Soundscape Mixer (Zero Bandwidth)
// ============================================

export type AmbientId = "rain" | "fireplace" | "cafe" | "lofi";

export interface AmbientTrackMeta {
  id: AmbientId;
  label: string;
  emoji: string;
}

export const AMBIENT_TRACKS: AmbientTrackMeta[] = [
  { id: "rain", label: "Soft Rain", emoji: "🌧️" },
  { id: "fireplace", label: "Fireplace", emoji: "🔥" },
  { id: "cafe", label: "Warm Cafe", emoji: "☕" },
  { id: "lofi", label: "Focus Drone", emoji: "🎧" },
];

interface ActiveAmbientNode {
  gain: GainNode;
  stop: () => void;
}

const activeAmbient = new Map<AmbientId, ActiveAmbientNode>();
const ambientLevels: Record<AmbientId, number> = {
  rain: 0,
  fireplace: 0,
  cafe: 0,
  lofi: 0,
};

function createPinkNoiseBuffer(ctx: AudioContext, seconds = 4): AudioBuffer {
  const sampleRate = ctx.sampleRate;
  const length = sampleRate * seconds;
  const buf = ctx.createBuffer(2, length, sampleRate);
  for (let ch = 0; ch < 2; ch++) {
    const out = buf.getChannelData(ch);
    let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
    for (let i = 0; i < length; i++) {
      const white = Math.random() * 2 - 1;
      b0 = 0.99886 * b0 + white * 0.0555179;
      b1 = 0.99332 * b1 + white * 0.0750759;
      b2 = 0.96900 * b2 + white * 0.1538520;
      b3 = 0.86650 * b3 + white * 0.3104856;
      b4 = 0.55000 * b4 + white * 0.5329522;
      b5 = -0.7616 * b5 - white * 0.0168980;
      out[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362) * 0.04;
      b6 = white * 0.115926;
    }
  }
  return buf;
}

function startAmbientNode(id: AmbientId, ctx: AudioContext, initialLevel: number): ActiveAmbientNode {
  const masterGain = ctx.createGain();
  masterGain.gain.setValueAtTime(0.0001, ctx.currentTime);
  masterGain.gain.linearRampToValueAtTime(initialLevel * 0.35, ctx.currentTime + 0.18);
  masterGain.connect(ctx.destination);

  const cleanups: (() => void)[] = [];

  if (id === "lofi") {
    // Warm Fmaj7 low-passed ambient focus pad
    const filter = ctx.createBiquadFilter();
    filter.type = "lowpass";
    filter.frequency.value = 340;
    filter.connect(masterGain);

    const freqs = [174.61, 220.0, 261.63, 329.63];
    const oscs = freqs.map((f, idx) => {
      const osc = ctx.createOscillator();
      osc.type = idx % 2 === 0 ? "sine" : "triangle";
      osc.frequency.value = f;
      osc.detune.value = (idx - 1.5) * 4;
      const g = ctx.createGain();
      g.gain.value = 0.05;
      osc.connect(g);
      g.connect(filter);
      osc.start();
      return osc;
    });
    cleanups.push(() => oscs.forEach((o) => { try { o.stop(); o.disconnect(); } catch {} }));
  } else {
    const src = ctx.createBufferSource();
    src.buffer = createPinkNoiseBuffer(ctx, 4);
    src.loop = true;

    const filter = ctx.createBiquadFilter();
    if (id === "rain") {
      filter.type = "bandpass";
      filter.frequency.value = 1100;
      filter.Q.value = 0.55;
    } else if (id === "fireplace") {
      filter.type = "lowpass";
      filter.frequency.value = 260;
      filter.Q.value = 0.9;
    } else {
      filter.type = "bandpass";
      filter.frequency.value = 520;
      filter.Q.value = 0.7;
    }

    src.connect(filter);
    filter.connect(masterGain);
    src.start();
    cleanups.push(() => { try { src.stop(); src.disconnect(); } catch {} });
  }

  return {
    gain: masterGain,
    stop: () => {
      cleanups.forEach((fn) => fn());
      try { masterGain.disconnect(); } catch {}
    },
  };
}

export function setAmbientLevel(id: AmbientId, level: number) {
  const clamped = Math.max(0, Math.min(1, level));
  ambientLevels[id] = clamped;
  const ctx = getCtx();
  if (!ctx) return;

  const existing = activeAmbient.get(id);
  if (clamped <= 0.01) {
    if (existing) {
      existing.stop();
      activeAmbient.delete(id);
    }
    return;
  }

  if (existing) {
    existing.gain.gain.setTargetAtTime(clamped * 0.35, ctx.currentTime, 0.06);
  } else {
    activeAmbient.set(id, startAmbientNode(id, ctx, clamped));
  }
}

export function getAmbientLevels(): Record<AmbientId, number> {
  return { ...ambientLevels };
}

export function stopAllAmbient() {
  (Object.keys(ambientLevels) as AmbientId[]).forEach((k) => {
    ambientLevels[k] = 0;
  });
  activeAmbient.forEach((node) => node.stop());
  activeAmbient.clear();
}
