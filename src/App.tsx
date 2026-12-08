import { useEffect } from "react";
import { initSupabase } from "@/lib/supabase";
import { getConnectionConfig } from "@/services/connection/connectionConfig";
import Room from "@/components/Room/Room";

export default function App() {
  useEffect(() => {
    const cfg = getConnectionConfig();
    if (cfg.mode === "supabase" && cfg.supabaseUrl && cfg.supabaseKey) {
      initSupabase(cfg.supabaseUrl, cfg.supabaseKey);
    }
  }, []);

  return <Room />;
}
