import { useState } from "react";
import { X, Wifi, Database, Flame, Globe, Copy, Check, Shield, ChevronDown, ChevronRight } from "lucide-react";
import {
  BACKEND_META,
  getConnectionConfig,
  saveConnectionConfig,
  normalizeFirebaseUrl,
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

const MODE_ORDER: BackendMode[] = ["p2p", "supabase", "firebase", "ws"];

function modeIcon(mode: BackendMode) {
  switch (mode) {
    case "p2p":
      return <Wifi size={16} />;
    case "supabase":
      return <Database size={16} />;
    case "firebase":
      return <Flame size={16} />;
    case "ws":
      return <Globe size={16} />;
  }
}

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
  const [firebaseUrl, setFirebaseUrl] = useState(initial.firebaseUrl || "");
  const [wsUrl, setWsUrl] = useState(initial.wsUrl || "");
  const [showTurn, setShowTurn] = useState(Boolean(initial.turn?.urls));
  const [turnUrls, setTurnUrls] = useState(initial.turn?.urls || "");
  const [turnUser, setTurnUser] = useState(initial.turn?.username || "");
  const [turnCred, setTurnCred] = useState(initial.turn?.credential || "");
  const [copiedSql, setCopiedSql] = useState(false);
  const [error, setError] = useState("");

  if (!open) return null;

  const handleCopySql = async () => {
    try {
      await navigator.clipboard.writeText(schemaSql);
      setCopiedSql(true);
      setTimeout(() => setCopiedSql(false), 2000);
    } catch {
      setError("Could not access clipboard. Check supabase/schema.sql in the project.");
    }
  };

  const applyAndSave = (nextConfig: ConnectionConfig) => {
    if (!isConfigReady(nextConfig)) {
      if (nextConfig.mode === "supabase") {
        setError("Enter both your Supabase Project URL and Anon Public Key.");
      } else if (nextConfig.mode === "firebase") {
        setError("Enter your Firebase Realtime Database URL.");
      } else if (nextConfig.mode === "ws") {
        setError("Enter a wss:// or ws:// WebSocket signaling URL.");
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

  const handleSave = () => {
    const cleanTurn = turnUrls.trim()
      ? {
          urls: turnUrls.trim(),
          username: turnUser.trim() || undefined,
          credential: turnCred.trim() || undefined,
        }
      : undefined;

    const next: ConnectionConfig = {
      mode,
      supabaseUrl: supabaseUrl.trim() || undefined,
      supabaseKey: supabaseKey.trim() || undefined,
      firebaseUrl: firebaseUrl.trim() ? normalizeFirebaseUrl(firebaseUrl) : undefined,
      wsUrl: wsUrl.trim() || undefined,
      turn: cleanTurn,
    };

    applyAndSave(next);
  };

  const handleQuickP2P = () => {
    setMode("p2p");
    applyAndSave({
      mode: "p2p",
      supabaseUrl: supabaseUrl.trim() || undefined,
      supabaseKey: supabaseKey.trim() || undefined,
      firebaseUrl: firebaseUrl.trim() ? normalizeFirebaseUrl(firebaseUrl) : undefined,
      wsUrl: wsUrl.trim() || undefined,
      turn: turnUrls.trim()
        ? {
            urls: turnUrls.trim(),
            username: turnUser.trim() || undefined,
            credential: turnCred.trim() || undefined,
          }
        : undefined,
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
            <h3>Connection Options</h3>
            <p className="conn-subtitle">
              Choose how Kith connects rooms. Teammates can join via 1-tap Team Invite Link.
            </p>
          </div>
          <button type="button" className="header-icon-btn" onClick={onClose} title="Close">
            <X size={16} />
          </button>
        </div>

        {inRoom && (
          <div className="conn-notice">
            Switching connection mode applies when creating or joining your next room.
          </div>
        )}

        <div className="conn-mode-grid">
          {MODE_ORDER.map((m) => {
            const meta = BACKEND_META[m];
            const active = mode === m;
            return (
              <button
                key={m}
                type="button"
                className={`conn-mode-card ${active ? "active" : ""}`}
                onClick={() => {
                  setMode(m);
                  setError("");
                }}
              >
                <div className="conn-mode-top">
                  <span className="conn-mode-icon">{modeIcon(m)}</span>
                  <span className="conn-mode-badge">{meta.badge}</span>
                </div>
                <strong className="conn-mode-title">{meta.label}</strong>
                <span className="conn-mode-desc">{meta.desc}</span>
              </button>
            );
          })}
        </div>

        <div className="conn-config-panel">
          {mode === "p2p" && (
            <div className="conn-info-box">
              <strong>Ready to go out of the box</strong>
              <span>
                No sign-ups, databases, or API keys needed. Create a room and share the code with
                anyone.
              </span>
            </div>
          )}

          {mode === "supabase" && (
            <div className="conn-fields">
              <label className="conn-field">
                <span>Supabase Project URL</span>
                <input
                  type="url"
                  placeholder="https://your-project.supabase.co"
                  value={supabaseUrl}
                  onChange={(e) => setSupabaseUrl(e.target.value)}
                />
              </label>
              <label className="conn-field">
                <span>Anon Public Key</span>
                <input
                  type="text"
                  placeholder="eyJhbGciOiJIUzI1NiIs..."
                  value={supabaseKey}
                  onChange={(e) => setSupabaseKey(e.target.value)}
                />
              </label>
              <div className="conn-helper-row">
                <span className="conn-helper-text">
                  1-time setup: enable Anonymous Auth &amp; run the SQL schema. Friends don&apos;t need an account.
                </span>
                <button
                  type="button"
                  className="conn-copy-sql-btn"
                  onClick={handleCopySql}
                >
                  {copiedSql ? <Check size={13} /> : <Copy size={13} />}
                  <span>{copiedSql ? "SQL Copied" : "Copy Setup SQL"}</span>
                </button>
              </div>
            </div>
          )}

          {mode === "firebase" && (
            <div className="conn-fields">
              <label className="conn-field">
                <span>Firebase Realtime Database URL</span>
                <input
                  type="url"
                  placeholder="https://your-project-default-rtdb.firebaseio.com"
                  value={firebaseUrl}
                  onChange={(e) => setFirebaseUrl(e.target.value)}
                />
              </label>
              <div className="conn-helper-text">
                100% free tier on Google Firebase with zero SQL setup. Enable Realtime Database in
                the Firebase Console and paste its URL here.
              </div>
            </div>
          )}

          {mode === "ws" && (
            <div className="conn-fields">
              <label className="conn-field">
                <span>WebSocket Signaling URL</span>
                <input
                  type="url"
                  placeholder="wss://kith-relay.your-subdomain.workers.dev"
                  value={wsUrl}
                  onChange={(e) => setWsUrl(e.target.value)}
                />
              </label>
              <div className="conn-helper-text">
                Use a Cloudflare Worker Durable Object or any self-hosted JSON WebSocket relay.
              </div>
            </div>
          )}
        </div>

        <div className="conn-turn-wrap">
          <button
            type="button"
            className="conn-turn-toggle"
            onClick={() => setShowTurn((v) => !v)}
          >
            {showTurn ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
            <Shield size={13} />
            <span>Custom TURN Relay (Optional — helps strict 4G/CGNAT networks)</span>
          </button>

          {showTurn && (
            <div className="conn-turn-fields">
              <label className="conn-field">
                <span>TURN URL(s)</span>
                <input
                  type="text"
                  placeholder="turn:global.turn.metered.ca:80,turns:global.turn.metered.ca:443"
                  value={turnUrls}
                  onChange={(e) => setTurnUrls(e.target.value)}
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
            </div>
          )}
        </div>

        {error && <p className="conn-error">{error}</p>}

        <div className="conn-footer">
          {mode !== "p2p" ? (
            <button type="button" className="landing-btn secondary" onClick={handleQuickP2P}>
              Switch to Instant P2P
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
