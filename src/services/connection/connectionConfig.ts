export type BackendMode = "p2p" | "supabase" | "firebase" | "ws";

export interface TurnConfig {
  urls: string;
  username?: string;
  credential?: string;
}

export interface ConnectionConfig {
  mode: BackendMode;
  supabaseUrl?: string;
  supabaseKey?: string;
  firebaseUrl?: string;
  wsUrl?: string;
  turn?: TurnConfig;
}

export interface DecodedInviteToken {
  roomId: string;
  roomName?: string;
  config?: ConnectionConfig;
}

const STORAGE_KEY = "kith-connection-config";
const LEGACY_SB_URL = "kith-supabase-url";
const LEGACY_SB_KEY = "kith-supabase-key";

export const BACKEND_META: Record<
  BackendMode,
  { label: string; shortLabel: string; badge: string; desc: string }
> = {
  p2p: {
    label: "Instant Free (Zero Setup)",
    shortLabel: "Instant P2P",
    badge: "Default • Free",
    desc: "Works immediately with no accounts, servers, or keys.",
  },
  supabase: {
    label: "BYO Supabase",
    shortLabel: "Supabase",
    badge: "Team Link",
    desc: "Use your own free Supabase project and share 1-tap invites.",
  },
  firebase: {
    label: "Firebase Realtime DB",
    shortLabel: "Firebase",
    badge: "Google • No SQL",
    desc: "Paste 1 free Firebase Realtime Database URL—no SQL setup needed.",
  },
  ws: {
    label: "Custom WebSocket / Cloudflare",
    shortLabel: "Custom WS",
    badge: "Edge / Self-Host",
    desc: "Connect to your own Cloudflare Worker or wss:// signaling URL.",
  },
};

export function normalizeFirebaseUrl(raw: string): string {
  let u = raw.trim().replace(/\/+$/, "");
  if (u && !u.startsWith("http://") && !u.startsWith("https://")) {
    u = `https://${u}`;
  }
  return u;
}

export function getConnectionConfig(): ConnectionConfig {
  const envUrl = import.meta.env.VITE_SUPABASE_URL as string | undefined;
  const envKey = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined;

  if (typeof localStorage !== "undefined") {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as ConnectionConfig;
        if (parsed && parsed.mode) {
          // Fall back to env Supabase credentials if user selected supabase without custom creds
          if (parsed.mode === "supabase" && (!parsed.supabaseUrl || !parsed.supabaseKey)) {
            const legUrl = localStorage.getItem(LEGACY_SB_URL) || envUrl;
            const legKey = localStorage.getItem(LEGACY_SB_KEY) || envKey;
            return { ...parsed, supabaseUrl: legUrl || "", supabaseKey: legKey || "" };
          }
          return parsed;
        }
      }
    } catch {
      /* ignore corrupt storage */
    }

    const legacyUrl = localStorage.getItem(LEGACY_SB_URL);
    const legacyKey = localStorage.getItem(LEGACY_SB_KEY);
    if (legacyUrl && legacyKey) {
      return { mode: "supabase", supabaseUrl: legacyUrl, supabaseKey: legacyKey };
    }
  }

  if (envUrl && envKey) {
    return { mode: "supabase", supabaseUrl: envUrl, supabaseKey: envKey };
  }

  return { mode: "p2p" };
}

export function saveConnectionConfig(cfg: ConnectionConfig) {
  if (typeof localStorage === "undefined") return;
  localStorage.setItem(STORAGE_KEY, JSON.stringify(cfg));
  if (cfg.mode === "supabase" && cfg.supabaseUrl && cfg.supabaseKey) {
    localStorage.setItem(LEGACY_SB_URL, cfg.supabaseUrl);
    localStorage.setItem(LEGACY_SB_KEY, cfg.supabaseKey);
  }
}

export function isConfigReady(cfg: ConnectionConfig): boolean {
  switch (cfg.mode) {
    case "p2p":
      return true;
    case "supabase":
      return Boolean(cfg.supabaseUrl?.trim() && cfg.supabaseKey?.trim());
    case "firebase":
      return Boolean(cfg.firebaseUrl?.trim());
    case "ws":
      return Boolean(cfg.wsUrl?.trim());
  }
}

function toBase64Url(str: string): string {
  const bytes = new TextEncoder().encode(str);
  let bin = "";
  bytes.forEach((b) => {
    bin += String.fromCharCode(b);
  });
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(b64: string): string {
  const pad = b64.length % 4 === 0 ? "" : "=".repeat(4 - (b64.length % 4));
  const std = b64.replace(/-/g, "+").replace(/_/g, "/") + pad;
  const bin = atob(std);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

interface CompactToken {
  m: BackendMode;
  r: string;
  n?: string;
  u?: string;
  k?: string;
  f?: string;
  w?: string;
  t?: TurnConfig;
}

export function encodeJoinToken(roomId: string, roomName?: string, cfg?: ConnectionConfig): string {
  const active = cfg || getConnectionConfig();
  const payload: CompactToken = { m: active.mode, r: roomId };
  if (roomName) payload.n = roomName;
  if (active.mode === "supabase" && active.supabaseUrl && active.supabaseKey) {
    payload.u = active.supabaseUrl;
    payload.k = active.supabaseKey;
  } else if (active.mode === "firebase" && active.firebaseUrl) {
    payload.f = active.firebaseUrl;
  } else if (active.mode === "ws" && active.wsUrl) {
    payload.w = active.wsUrl;
  }
  if (active.turn?.urls) {
    payload.t = active.turn;
  }
  return toBase64Url(JSON.stringify(payload));
}

export function buildInviteUrl(roomId: string, roomName?: string): string {
  const origin = typeof window !== "undefined" ? window.location.origin : "";
  const cfg = getConnectionConfig();
  const token = encodeJoinToken(roomId, roomName, cfg);
  return `${origin}/?join=${token}`;
}

export function buildShareableRoomCode(roomId: string, roomName?: string): string {
  const cfg = getConnectionConfig();
  if (cfg.mode === "supabase" || cfg.mode === "firebase" || cfg.mode === "ws") {
    return `kith:${encodeJoinToken(roomId, roomName, cfg)}`;
  }
  return roomId;
}

export function parseInviteInput(rawInput: string): DecodedInviteToken {
  const trimmed = rawInput.trim();
  if (!trimmed) return { roomId: "" };

  // Handle full URL pasted into "Join with Code" box
  if (trimmed.startsWith("http://") || trimmed.startsWith("https://")) {
    try {
      const u = new URL(trimmed);
      const joinParam = u.searchParams.get("join");
      if (joinParam) {
        return parseInviteInput(`kith:${joinParam}`);
      }
      const roomParam = u.searchParams.get("room");
      const modeParam = u.searchParams.get("m") as BackendMode | null;
      if (roomParam) {
        return {
          roomId: roomParam,
          config: modeParam ? { mode: modeParam } : undefined,
        };
      }
    } catch {
      /* fall through */
    }
  }

  if (trimmed.startsWith("kith:")) {
    const token = trimmed.slice(5).trim();
    try {
      const parsed = JSON.parse(fromBase64Url(token)) as CompactToken;
      if (parsed?.r && parsed?.m) {
        const cfg: ConnectionConfig = {
          mode: parsed.m,
          supabaseUrl: parsed.u,
          supabaseKey: parsed.k,
          firebaseUrl: parsed.f,
          wsUrl: parsed.w,
          turn: parsed.t,
        };
        return {
          roomId: parsed.r,
          roomName: parsed.n,
          config: cfg,
        };
      }
    } catch {
      /* invalid token fallback */
    }
  }

  return { roomId: trimmed };
}
