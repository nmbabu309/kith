import { useState } from "react";
import { createClient } from "@supabase/supabase-js";
import {
  X,
  Wifi,
  Database,
  Flame,
  Globe,
  Copy,
  Check,
  Shield,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  Sparkles,
  CheckCircle2,
  AlertCircle,
  Loader2,
  Wand2,
} from "lucide-react";
import {
  BACKEND_META,
  getConnectionConfig,
  saveConnectionConfig,
  normalizeFirebaseUrl,
  parseTurnShortcut,
  isConfigReady,
  type BackendMode,
  type ConnectionConfig,
} from "@/services/connection/connectionConfig";
import { initSupabase, resetSupabaseClient } from "@/lib/supabase";
import schemaSql from "../../../supabase/schema.sql?raw";

interface ConnectionSettingsModalProps {
  open: boolean;
  inRoom?: boolean;
  onClose: () => void;
  onSaved?: (config: ConnectionConfig) => void;
}

// Keep the main picker dead-simple: only 3 clear options upfront.
// Custom WebSocket / Self-host + TURN live cleanly inside "Advanced".
const PRIMARY_MODES: BackendMode[] = ["p2p", "firebase", "supabase"];

const MODE_DETAILS: Record<
  BackendMode,
  {
    bestFor: string;
    setupTime: string;
    pros: string[];
    cons: string[];
  }
> = {
  p2p: {
    bestFor: "Instant calls & watch parties",
    setupTime: "0 sec • Ready now",
    pros: [
      "Zero accounts, API keys, or SQL setup",
      "Encrypted per-room P2P signaling ($0 forever)",
    ],
    cons: [
      "1–2s extra peer discovery on public relays",
      "Rooms reset once everyone leaves",
    ],
  },
  firebase: {
    bestFor: "5–10 friends (No SQL)",
    setupTime: "~30 sec • 1 URL",
    pros: [
      "Only 1 Google URL — zero SQL or tables",
      "Fast mobile/Wi-Fi sync + 1-tap Team Invites",
    ],
    cons: [
      "1 teammate needs a Google account once",
      "Paste the 1-click Rules JSON so test mode never expires",
    ],
  },
  supabase: {
    bestFor: "Persistent rooms & host lock",
    setupTime: "~2 min • SQL + Key",
    pros: [
      "Persistent rooms, host lock & capacity limits",
      "Row-Level Security + 1-tap Team Invites",
    ],
    cons: [
      "Run the 1-click SQL once",
      "Turn on Anonymous Sign-Ins in Auth settings",
    ],
  },
  ws: {
    bestFor: "Self-hosted Cloudflare Worker",
    setupTime: "~2 min • Advanced",
    pros: [
      "<50ms global edge WebSocket signaling",
      "Full infrastructure ownership + Team Invites",
    ],
    cons: [
      "Requires deploying a tiny Worker script once",
      "No built-in DB history",
    ],
  },
};

const FIREBASE_RULES_JSON = `{
  "rules": {
    "kith": {
      ".read": true,
      ".write": true
    }
  }
}`;

const CLOUDFLARE_WORKER_JS = `// Deploy as a Cloudflare Worker with Durable Object binding "KITH_ROOM"
import { DurableObject } from "cloudflare:workers";

export class KithRoom extends DurableObject {
  async fetch(request) {
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    this.ctx.acceptWebSocket(server);
    return new Response(null, { status: 101, webSocket: client });
  }
  async webSocketMessage(ws, message) {
    try {
      const data = JSON.parse(message);
      if (data.type === "ping") {
        ws.send(JSON.stringify({ type: "pong" }));
        return;
      }
    } catch {}
    for (const peer of this.ctx.getWebSockets()) {
      if (peer !== ws) {
        try { peer.send(message); } catch {}
      }
    }
  }
}

export default {
  async fetch(request, env) {
    if (request.headers.get("Upgrade") !== "websocket") {
      return new Response("Kith WS Relay OK", { status: 200 });
    }
    const url = new URL(request.url);
    const room = url.searchParams.get("room") || "lobby";
    const stub = env.KITH_ROOM.get(env.KITH_ROOM.idFromName(room));
    return stub.fetch(request);
  },
};`;

function modeIcon(mode: BackendMode) {
  switch (mode) {
    case "p2p":
      return <Wifi size={16} />;
    case "firebase":
      return <Flame size={16} />;
    case "supabase":
      return <Database size={16} />;
    case "ws":
      return <Globe size={16} />;
  }
}

function parseSupabaseSnippet(text: string): { url?: string; key?: string } {
  const urlMatch = text.match(/https:\/\/[a-z0-9-]+\.supabase\.(?:co|in)/i);
  const jwtMatch = text.match(/eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/);
  const pubMatch = text.match(/sb_publishable_[A-Za-z0-9_-]{10,}/);
  return {
    url: urlMatch?.[0],
    key: jwtMatch?.[0] || pubMatch?.[0],
  };
}

function parseFirebaseSnippet(text: string): string | null {
  const match = text.match(
    /https:\/\/[a-z0-9-]+(?:-default-rtdb)?\.[a-z0-9.-]*(?:firebaseio\.com|firebasedatabase\.app)/i
  );
  return match?.[0] || null;
}

type TestStatus = {
  state: "idle" | "testing" | "ok" | "error";
  message?: string;
};

export default function ConnectionSettingsModal({
  open,
  inRoom = false,
  onClose,
  onSaved,
}: ConnectionSettingsModalProps) {
  const initial = getConnectionConfig();
  const [mode, setMode] = useState<BackendMode>(initial.mode);
  const [supabaseUrl, setSupabaseUrl] = useState(initial.supabaseUrl || "");
  const [supabaseKey, setSupabaseKey] = useState(initial.supabaseKey || "");
  const [smartPasteSb, setSmartPasteSb] = useState("");
  const [firebaseUrl, setFirebaseUrl] = useState(initial.firebaseUrl || "");
  const [wsUrl, setWsUrl] = useState(initial.wsUrl || "");
  const [showAdvanced, setShowAdvanced] = useState(
    Boolean(initial.mode === "ws" || initial.turn?.urls)
  );
  const [turnUrls, setTurnUrls] = useState(initial.turn?.urls || "");
  const [turnUser, setTurnUser] = useState(initial.turn?.username || "");
  const [turnCred, setTurnCred] = useState(initial.turn?.credential || "");
  const [copiedId, setCopiedId] = useState<"sql" | "rules" | "worker" | null>(null);
  const [testStatus, setTestStatus] = useState<TestStatus>({ state: "idle" });
  const [error, setError] = useState("");

  if (!open) return null;

  const details = MODE_DETAILS[mode];

  const copySnippet = async (kind: "sql" | "rules" | "worker", text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(kind);
      setTimeout(() => setCopiedId((prev) => (prev === kind ? null : prev)), 2000);
    } catch {
      setError("Could not access clipboard.");
    }
  };

  const handleSmartSupabaseChange = (raw: string) => {
    setSmartPasteSb(raw);
    const parsed = parseSupabaseSnippet(raw);
    if (parsed.url) setSupabaseUrl(parsed.url);
    if (parsed.key) setSupabaseKey(parsed.key);
    setTestStatus({ state: "idle" });
    setError("");
  };

  const handleFirebaseInputChange = (raw: string) => {
    const extracted = parseFirebaseSnippet(raw);
    setFirebaseUrl(extracted || raw);
    setTestStatus({ state: "idle" });
    setError("");
  };

  const handleTurnUrlChange = (raw: string) => {
    if (raw.includes(";") || /^turns?:[^:@]+:[^@]+@/i.test(raw.trim())) {
      const parsed = parseTurnShortcut(raw);
      if (parsed) {
        setTurnUrls(parsed.urls);
        if (parsed.username) setTurnUser(parsed.username);
        if (parsed.credential) setTurnCred(parsed.credential);
        return;
      }
    }
    setTurnUrls(raw);
  };

  const handleTestConnection = async () => {
    setError("");
    setTestStatus({ state: "testing", message: "Checking connection..." });

    try {
      if (mode === "firebase") {
        const base = normalizeFirebaseUrl(firebaseUrl);
        if (!base) {
          setTestStatus({ state: "error", message: "Paste your Firebase Realtime Database URL first." });
          return;
        }
        const res = await fetch(`${base}/kith.json?shallow=true`);
        if (res.status === 401 || res.status === 403) {
          setTestStatus({
            state: "error",
            message: "Permission denied — click 'Copy Rules JSON' and paste into Firebase Rules tab.",
          });
          return;
        }
        if (!res.ok) {
          setTestStatus({
            state: "error",
            message: `HTTP ${res.status} — double-check your Firebase RTDB URL.`,
          });
          return;
        }
        setTestStatus({ state: "ok", message: "Connected! Firebase Realtime DB is ready." });
      } else if (mode === "supabase") {
        const cleanUrl = supabaseUrl.trim().replace(/\/+$/, "");
        const cleanKey = supabaseKey.trim();
        if (!cleanUrl || !cleanKey) {
          setTestStatus({ state: "error", message: "Enter both Project URL and Anon Key first." });
          return;
        }
        const headers: Record<string, string> = { apikey: cleanKey };
        if (cleanKey.startsWith("eyJ")) {
          headers.Authorization = `Bearer ${cleanKey}`;
        }

        const authRes = await fetch(`${cleanUrl}/auth/v1/settings`, { headers });
        if (authRes.status === 401 || authRes.status === 403) {
          setTestStatus({ state: "error", message: "Invalid Anon / Publishable Key." });
          return;
        }
        if (!authRes.ok) {
          setTestStatus({ state: "error", message: `Supabase auth check returned HTTP ${authRes.status}.` });
          return;
        }
        const authSettings = (await authRes.json().catch(() => ({}))) as {
          external?: { anonymous_users?: boolean };
        };
        if (authSettings.external && authSettings.external.anonymous_users === false) {
          setTestStatus({
            state: "error",
            message: "Key valid, but enable Anonymous Sign-Ins in Supabase Authentication → Providers.",
          });
          return;
        }

        const probeClient = createClient(cleanUrl, cleanKey, {
          auth: { persistSession: false, autoRefreshToken: false },
        });
        try {
          const { error: signErr } = await probeClient.auth.signInAnonymously();
          if (signErr) {
            setTestStatus({
              state: "error",
              message: signErr.message || "Anonymous Sign-In failed — check Auth Providers.",
            });
            return;
          }
          const { error: tableErr } = await probeClient.from("rooms").select("id").limit(1);
          if (tableErr) {
            const msg = tableErr.message || "";
            if (tableErr.code === "PGRST205" || msg.includes("Could not find the table") || msg.includes("does not exist")) {
              setTestStatus({
                state: "error",
                message: "Connected & Anonymous Auth ON, but tables aren't created yet — run 'Copy Setup SQL'.",
              });
              return;
            }
            setTestStatus({ state: "error", message: `Supabase check failed: ${msg}` });
            return;
          }
          setTestStatus({
            state: "ok",
            message: "Connected! Supabase project, Anonymous Auth & tables verified.",
          });
        } finally {
          await probeClient.auth.signOut().catch(() => {});
        }
      } else if (mode === "ws") {
        const cleanWs = wsUrl.trim();
        if (!cleanWs.startsWith("ws://") && !cleanWs.startsWith("wss://")) {
          setTestStatus({ state: "error", message: "URL must start with wss:// or ws://." });
          return;
        }
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(() => {
            try { sock.close(); } catch {}
            reject(new Error("Timed out waiting for WebSocket server"));
          }, 4000);
          const sock = new WebSocket(cleanWs);
          sock.onopen = () => {
            clearTimeout(timer);
            sock.close();
            resolve();
          };
          sock.onerror = () => {
            clearTimeout(timer);
            reject(new Error("WebSocket handshake failed — check URL & Worker deployment"));
          };
        });
        setTestStatus({ state: "ok", message: "Connected! WebSocket relay is reachable." });
      }
    } catch (err: any) {
      setTestStatus({
        state: "error",
        message: err?.message || "Connection check failed. Verify URL and network.",
      });
    }
  };

  const applyAndSave = (nextConfig: ConnectionConfig) => {
    if (!isConfigReady(nextConfig)) {
      if (nextConfig.mode === "supabase") {
        setError("Enter both your Supabase Project URL and Anon Public Key.");
      } else if (nextConfig.mode === "firebase") {
        setError("Enter your Firebase Realtime Database URL.");
      } else if (nextConfig.mode === "ws") {
        setError("Enter a wss:// or ws:// WebSocket signaling URL inside Advanced.");
      }
      return;
    }

    if (nextConfig.mode === "supabase" && nextConfig.supabaseUrl && nextConfig.supabaseKey) {
      initSupabase(nextConfig.supabaseUrl, nextConfig.supabaseKey);
    } else {
      resetSupabaseClient();
    }

    saveConnectionConfig(nextConfig);
    setError("");
    onSaved?.(nextConfig);
    onClose();
  };

  const buildTurnObj = () =>
    turnUrls.trim()
      ? {
          urls: turnUrls.trim(),
          username: turnUser.trim() || undefined,
          credential: turnCred.trim() || undefined,
        }
      : undefined;

  const handleSave = () => {
    applyAndSave({
      mode,
      supabaseUrl: supabaseUrl.trim() || undefined,
      supabaseKey: supabaseKey.trim() || undefined,
      firebaseUrl: firebaseUrl.trim() ? normalizeFirebaseUrl(firebaseUrl) : undefined,
      wsUrl: wsUrl.trim() || undefined,
      turn: buildTurnObj(),
    });
  };

  const handleQuickP2P = () => {
    setMode("p2p");
    applyAndSave({
      mode: "p2p",
      supabaseUrl: supabaseUrl.trim() || undefined,
      supabaseKey: supabaseKey.trim() || undefined,
      firebaseUrl: firebaseUrl.trim() ? normalizeFirebaseUrl(firebaseUrl) : undefined,
      wsUrl: wsUrl.trim() || undefined,
      turn: buildTurnObj(),
    });
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal-card conn-modal-card"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label="Connection Options"
      >
        <div className="modal-head">
          <div>
            <h3>Choose How Kith Connects</h3>
            <p className="conn-subtitle">
              Only <strong>1 teammate</strong> configures a cloud option — everyone else joins with a{" "}
              <strong>1-tap link or QR scan</strong>.
            </p>
          </div>
          <button type="button" className="header-icon-btn" onClick={onClose} title="Close">
            <X size={16} />
          </button>
        </div>

        <div className="conn-guide-banner">
          <Sparkles size={14} />
          <span>
            <strong>Simplest rule:</strong> Use <strong>Instant Free</strong> to jump straight in, or{" "}
            <strong>Firebase Cloud</strong> (1 URL, no SQL) for reliable 5–10 person team rooms.
          </span>
        </div>

        {inRoom && (
          <div className="conn-notice">
            Switching connection mode applies when creating or joining your next room.
          </div>
        )}

        <div className="conn-mode-grid conn-mode-grid-3">
          {PRIMARY_MODES.map((m) => {
            const meta = BACKEND_META[m];
            const info = MODE_DETAILS[m];
            const active = mode === m;
            return (
              <button
                key={m}
                type="button"
                className={`conn-mode-card ${active ? "active" : ""}`}
                onClick={() => {
                  setMode(m);
                  setError("");
                  setTestStatus({ state: "idle" });
                }}
              >
                <div className="conn-mode-top">
                  <span className="conn-mode-icon">{modeIcon(m)}</span>
                  <span className="conn-mode-badge">{meta.badge}</span>
                </div>
                <strong className="conn-mode-title">{meta.label}</strong>
                <span className="conn-mode-desc">{info.bestFor}</span>
                <span className="conn-mode-time">{info.setupTime}</span>
              </button>
            );
          })}
        </div>

        <div className="conn-config-panel">
          <div className="conn-pros-cons">
            <div className="conn-pc-col pros">
              <div className="conn-pc-title">Why pick {BACKEND_META[mode].shortLabel}</div>
              <ul>
                {details.pros.map((item) => (
                  <li key={item}>✓ {item}</li>
                ))}
              </ul>
            </div>
            <div className="conn-pc-col cons">
              <div className="conn-pc-title">Keep in mind</div>
              <ul>
                {details.cons.map((item) => (
                  <li key={item}>− {item}</li>
                ))}
              </ul>
            </div>
          </div>

          {mode === "p2p" && (
            <div className="conn-info-box">
              <strong>Zero steps required</strong>
              <span>
                Click <strong>Save &amp; Use Instant Free</strong> below, create a room, and share your link or QR code.
              </span>
            </div>
          )}

          {mode === "firebase" && (
            <div className="conn-fields">
              <div className="conn-steps-strip">
                <span>
                  <strong>1.</strong> Open{" "}
                  <a
                    href="https://console.firebase.google.com/"
                    target="_blank"
                    rel="noreferrer"
                    className="conn-ext-link"
                  >
                    Firebase Console <ExternalLink size={11} />
                  </a>{" "}
                  → Build → Realtime Database → Create
                </span>
                <span>
                  <strong>2.</strong> Paste the 1-click Rules JSON below into Firebase Rules (never expires)
                </span>
                <span>
                  <strong>3.</strong> Paste your Database URL or <code>firebaseConfig</code> snippet
                </span>
              </div>

              <label className="conn-field">
                <span>Firebase Realtime Database URL (auto-extracted from config snippets)</span>
                <div className="conn-input-with-btn">
                  <input
                    type="text"
                    placeholder="https://your-project-default-rtdb.firebaseio.com"
                    value={firebaseUrl}
                    onChange={(e) => handleFirebaseInputChange(e.target.value)}
                  />
                  <button
                    type="button"
                    className="conn-test-btn"
                    onClick={handleTestConnection}
                    disabled={testStatus.state === "testing"}
                  >
                    {testStatus.state === "testing" ? <Loader2 size={13} className="spin" /> : "Test"}
                  </button>
                </div>
              </label>

              <div className="conn-helper-row">
                <span className="conn-helper-text">Recommended Firebase security rule (scopes access to /kith):</span>
                <button
                  type="button"
                  className="conn-copy-sql-btn"
                  onClick={() => copySnippet("rules", FIREBASE_RULES_JSON)}
                >
                  {copiedId === "rules" ? <Check size={13} /> : <Copy size={13} />}
                  <span>{copiedId === "rules" ? "Rules Copied" : "Copy Rules JSON"}</span>
                </button>
              </div>
            </div>
          )}

          {mode === "supabase" && (
            <div className="conn-fields">
              <div className="conn-steps-strip">
                <span>
                  <strong>1.</strong> Open{" "}
                  <a
                    href="https://supabase.com/dashboard"
                    target="_blank"
                    rel="noreferrer"
                    className="conn-ext-link"
                  >
                    Supabase Dashboard <ExternalLink size={11} />
                  </a>{" "}
                  → Auth → Enable <strong>Anonymous Sign-Ins</strong>
                </span>
                <span>
                  <strong>2.</strong> Click <strong>Copy Setup SQL</strong> and run in SQL Editor
                </span>
                <span>
                  <strong>3.</strong> Paste URL &amp; Key below (or paste both together)
                </span>
              </div>

              <label className="conn-field conn-smart-paste">
                <span>
                  <Wand2 size={12} /> Quick Auto-Fill (paste URL + Key or .env snippet at once)
                </span>
                <input
                  type="text"
                  placeholder="Paste VITE_SUPABASE_URL + VITE_SUPABASE_ANON_KEY together"
                  value={smartPasteSb}
                  onChange={(e) => handleSmartSupabaseChange(e.target.value)}
                />
              </label>

              <div className="conn-two-col">
                <label className="conn-field">
                  <span>Supabase Project URL</span>
                  <input
                    type="url"
                    placeholder="https://your-project.supabase.co"
                    value={supabaseUrl}
                    onChange={(e) => {
                      setSupabaseUrl(e.target.value);
                      setTestStatus({ state: "idle" });
                    }}
                  />
                </label>
                <label className="conn-field">
                  <span>Anon Public Key</span>
                  <input
                    type="text"
                    placeholder="eyJhbGci... or sb_publishable_..."
                    value={supabaseKey}
                    onChange={(e) => {
                      setSupabaseKey(e.target.value);
                      setTestStatus({ state: "idle" });
                    }}
                  />
                </label>
              </div>

              <div className="conn-helper-row">
                <button
                  type="button"
                  className="conn-copy-sql-btn"
                  onClick={() => copySnippet("sql", schemaSql)}
                >
                  {copiedId === "sql" ? <Check size={13} /> : <Copy size={13} />}
                  <span>{copiedId === "sql" ? "Setup SQL Copied" : "Copy Setup SQL"}</span>
                </button>
                <button
                  type="button"
                  className="conn-test-btn"
                  onClick={handleTestConnection}
                  disabled={testStatus.state === "testing"}
                >
                  {testStatus.state === "testing" ? <Loader2 size={13} className="spin" /> : "Test Connection"}
                </button>
              </div>
            </div>
          )}

          {mode === "ws" && (
            <div className="conn-fields">
              <div className="conn-steps-strip">
                <span>
                  <strong>1.</strong> Open{" "}
                  <a
                    href="https://dash.cloudflare.com/"
                    target="_blank"
                    rel="noreferrer"
                    className="conn-ext-link"
                  >
                    Cloudflare Dashboard <ExternalLink size={11} />
                  </a>{" "}
                  → Worker + Durable Object binding <code>KITH_ROOM</code>
                </span>
                <span>
                  <strong>2.</strong> Paste the Worker relay script &amp; deploy
                </span>
                <span>
                  <strong>3.</strong> Paste your <code>wss://</code> URL below
                </span>
              </div>

              <label className="conn-field">
                <span>WebSocket Signaling URL</span>
                <div className="conn-input-with-btn">
                  <input
                    type="url"
                    placeholder="wss://kith-relay.your-subdomain.workers.dev"
                    value={wsUrl}
                    onChange={(e) => {
                      setWsUrl(e.target.value);
                      setTestStatus({ state: "idle" });
                    }}
                  />
                  <button
                    type="button"
                    className="conn-test-btn"
                    onClick={handleTestConnection}
                    disabled={testStatus.state === "testing"}
                  >
                    {testStatus.state === "testing" ? <Loader2 size={13} className="spin" /> : "Test"}
                  </button>
                </div>
              </label>

              <div className="conn-helper-row">
                <span className="conn-helper-text">Ready-to-deploy Cloudflare Worker template:</span>
                <button
                  type="button"
                  className="conn-copy-sql-btn"
                  onClick={() => copySnippet("worker", CLOUDFLARE_WORKER_JS)}
                >
                  {copiedId === "worker" ? <Check size={13} /> : <Copy size={13} />}
                  <span>{copiedId === "worker" ? "Worker Code Copied" : "Copy Worker Script"}</span>
                </button>
              </div>
            </div>
          )}

          {testStatus.state !== "idle" && testStatus.message && (
            <div className={`conn-test-status ${testStatus.state}`}>
              {testStatus.state === "ok" && <CheckCircle2 size={14} />}
              {testStatus.state === "error" && <AlertCircle size={14} />}
              {testStatus.state === "testing" && <Loader2 size={14} className="spin" />}
              <span>{testStatus.message}</span>
            </div>
          )}
        </div>

        <div className="conn-turn-wrap">
          <button
            type="button"
            className="conn-turn-toggle"
            onClick={() => setShowAdvanced((v) => !v)}
          >
            {showAdvanced ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
            <Shield size={13} />
            <span>Advanced: Self-Host WebSocket &amp; Mobile 4G/5G TURN Relay</span>
          </button>

          {showAdvanced && (
            <div className="conn-turn-fields">
              <div className="conn-adv-row">
                <div>
                  <strong>Self-Hosted WebSocket / Cloudflare Worker</strong>
                  <span className="conn-helper-text">
                    For developers deploying their own edge relay instead of P2P/Firebase/Supabase.
                  </span>
                </div>
                <button
                  type="button"
                  className={`conn-copy-sql-btn ${mode === "ws" ? "active" : ""}`}
                  onClick={() => {
                    setMode("ws");
                    setError("");
                    setTestStatus({ state: "idle" });
                  }}
                >
                  <Globe size={13} />
                  <span>{mode === "ws" ? "Selected" : "Use Custom WS"}</span>
                </button>
              </div>

              <div className="conn-adv-divider" />

              <label className="conn-field">
                <span>
                  TURN Relay URL (Optional — helps calls on strict 4G/5G carrier data; supports{" "}
                  <code>turn:user:pass@host</code> or Metered/Cloudflare free TURN)
                </span>
                <input
                  type="text"
                  placeholder="turn:global.turn.metered.ca:80 or user;pass;turn:host:3478"
                  value={turnUrls}
                  onChange={(e) => handleTurnUrlChange(e.target.value)}
                />
              </label>
              <div className="conn-turn-creds">
                <label className="conn-field">
                  <span>Username</span>
                  <input
                    type="text"
                    placeholder="Optional"
                    value={turnUser}
                    onChange={(e) => setTurnUser(e.target.value)}
                  />
                </label>
                <label className="conn-field">
                  <span>Credential</span>
                  <input
                    type="password"
                    placeholder="Optional"
                    value={turnCred}
                    onChange={(e) => setTurnCred(e.target.value)}
                  />
                </label>
              </div>
              <div className="conn-helper-text">
                Need free mobile TURN? Grab free credentials from{" "}
                <a
                  href="https://www.metered.ca/tools/openrelay/"
                  target="_blank"
                  rel="noreferrer"
                  className="conn-ext-link"
                >
                  Metered Open Relay <ExternalLink size={10} />
                </a>{" "}
                or{" "}
                <a
                  href="https://dash.cloudflare.com/"
                  target="_blank"
                  rel="noreferrer"
                  className="conn-ext-link"
                >
                  Cloudflare TURN <ExternalLink size={10} />
                </a>{" "}
                and paste once — team invite links forward TURN automatically.
              </div>
            </div>
          )}
        </div>

        {error && <p className="conn-error">{error}</p>}

        <div className="conn-footer">
          {mode !== "p2p" ? (
            <button type="button" className="landing-btn secondary" onClick={handleQuickP2P}>
              Switch to Instant Free
            </button>
          ) : (
            <span />
          )}
          <div className="conn-footer-right">
            <button type="button" className="landing-btn secondary" onClick={onClose}>
              Cancel
            </button>
            <button type="button" className="landing-btn primary" onClick={handleSave}>
              Save &amp; Use {BACKEND_META[mode].shortLabel}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
