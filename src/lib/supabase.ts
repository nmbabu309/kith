import { createClient, SupabaseClient, RealtimeChannel } from "@supabase/supabase-js";

// Lazy-initialized client
let client: SupabaseClient | null = null;

export function initSupabase(url: string, key: string) {
  if (client) return client;
  client = createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
    realtime: { params: { broadcast: { ack: false } } },
  });
  return client;
}

export function getSupabaseClient(): SupabaseClient {
  if (!client) throw new Error("Supabase not initialized. Call initSupabase(url, key) first.");
  return client;
}

export function isSupabaseReady(): boolean {
  return client !== null;
}
