import { ensureAuthSession, initSupabase } from "@/lib/supabase";
import { primeAppPermissions } from "@/utils/permissions";
import Room from "@/components/Room/Room";
import { useEffect, useState } from "react";

export default function App() {
  const envUrl = import.meta.env.VITE_SUPABASE_URL;
  const envKey = import.meta.env.VITE_SUPABASE_ANON_KEY;
  const localUrl = typeof localStorage !== "undefined" ? localStorage.getItem("kith-supabase-url") : null;
  const localKey = typeof localStorage !== "undefined" ? localStorage.getItem("kith-supabase-key") : null;

  const url = envUrl || localUrl;
  const key = envKey || localKey;

  const initialized = (() => {
    if (!url || !key) return false;
    try {
      initSupabase(url, key);
      return true;
    } catch {
      return false;
    }
  })();

  // Pre-warm anonymous auth and browser media/notification permissions on startup
  useEffect(() => {
    void primeAppPermissions();
    if (initialized) {
      ensureAuthSession().catch(() => {});
    }
  }, [initialized]);

  if (!initialized) {
    return <SupabaseSetup />;
  }

  return <Room />;
}

function SupabaseSetup() {
  const [inputUrl, setInputUrl] = useState("");
  const [inputKey, setInputKey] = useState("");
  const [saved, setSaved] = useState(false);

  const handleSave = () => {
    if (!inputUrl.trim() || !inputKey.trim()) return;
    localStorage.setItem("kith-supabase-url", inputUrl.trim());
    localStorage.setItem("kith-supabase-key", inputKey.trim());
    setSaved(true);
    setTimeout(() => window.location.reload(), 600);
  };

  return (
    <div className="landing">
      <div className="landing-card" style={{ maxWidth: 460 }}>
        <div className="landing-logo">
          <h1>Kith</h1>
          <p>A persistent digital room for people to feel together.</p>
        </div>
        <div style={{ marginTop: 24 }}>
          <p style={{ color: "var(--text-secondary)", fontSize: 14, lineHeight: 1.6 }}>
            Connect to Supabase to enable room creation, presence, and real-time signaling.
            <br />
            <a href="https://app.supabase.com" target="_blank" rel="noopener noreferrer" style={{ color: "var(--accent)" }}>
              Open Supabase Dashboard
            </a>{" "}
            to find your project URL and anon key.
          </p>
          <div style={{ marginTop: 16, display: "flex", flexDirection: "column", gap: 10 }}>
            <input
              type="text"
              placeholder="Supabase Project URL (https://xxxxx.supabase.co)"
              value={inputUrl}
              onChange={(e) => setInputUrl(e.target.value)}
              style={{ width: "100%" }}
            />
            <input
              type="text"
              placeholder="Supabase Anon / Public Key"
              value={inputKey}
              onChange={(e) => setInputKey(e.target.value)}
              style={{ width: "100%" }}
            />
            <button className="landing-btn primary" onClick={handleSave} style={{ width: "100%" }}>
              {saved ? "Saved! Reloading..." : "Connect & Continue"}
            </button>
          </div>
          <p style={{ marginTop: 12, fontSize: 11, color: "var(--text-tertiary)" }}>
            Your credentials are stored locally in this browser only.
            <br />
            Run the SQL schema from <code>supabase/schema.sql</code> in your Supabase SQL Editor first.
          </p>
        </div>
      </div>
    </div>
  );
}
