import type { ScreenShareOptions, ScreenShareQuality } from "@/types";

export const DEFAULT_SCREEN_SHARE_OPTIONS: ScreenShareOptions = {
  quality: "original",
  fps: 60,
  audio: true,
  contentMode: "detail",
};

export interface QualityPreset {
  label: string;
  shortLabel: string;
  maxWidth?: number;
  maxHeight?: number;
  maxBitrate: number; // bps
}

export const SCREEN_QUALITY_PRESETS: Record<ScreenShareQuality, QualityPreset> = {
  "720p": {
    label: "720p (Data Saver)",
    shortLabel: "720p",
    maxWidth: 1280,
    maxHeight: 720,
    maxBitrate: 2_500_000,
  },
  "1080p": {
    label: "1080p (Full HD)",
    shortLabel: "1080p",
    maxWidth: 1920,
    maxHeight: 1080,
    maxBitrate: 6_000_000,
  },
  original: {
    label: "Original (Source)",
    shortLabel: "Source",
    maxBitrate: 15_000_000,
  },
};

export function loadSavedScreenShareOptions(): ScreenShareOptions {
  try {
    const raw = localStorage.getItem("kith-screen-share-options");
    if (!raw) return DEFAULT_SCREEN_SHARE_OPTIONS;
    const parsed = JSON.parse(raw);
    return {
      quality:
        parsed.quality === "720p" || parsed.quality === "1080p" || parsed.quality === "original"
          ? parsed.quality
          : DEFAULT_SCREEN_SHARE_OPTIONS.quality,
      fps: parsed.fps === 30 || parsed.fps === 60 ? parsed.fps : DEFAULT_SCREEN_SHARE_OPTIONS.fps,
      audio: typeof parsed.audio === "boolean" ? parsed.audio : DEFAULT_SCREEN_SHARE_OPTIONS.audio,
      contentMode:
        parsed.contentMode === "detail" || parsed.contentMode === "motion"
          ? parsed.contentMode
          : DEFAULT_SCREEN_SHARE_OPTIONS.contentMode,
    };
  } catch {
    return DEFAULT_SCREEN_SHARE_OPTIONS;
  }
}

export function saveScreenShareOptions(options: ScreenShareOptions): void {
  try {
    localStorage.setItem("kith-screen-share-options", JSON.stringify(options));
  } catch {
    /* ignore storage errors */
  }
}

export function buildDisplayVideoConstraints(options: ScreenShareOptions): MediaTrackConstraints {
  const preset = SCREEN_QUALITY_PRESETS[options.quality];
  const constraints: MediaTrackConstraints = {
    frameRate: { ideal: options.fps, max: options.fps },
  };
  if (preset.maxWidth && preset.maxHeight) {
    constraints.width = { ideal: preset.maxWidth, max: preset.maxWidth };
    constraints.height = { ideal: preset.maxHeight, max: preset.maxHeight };
  }
  return constraints;
}
