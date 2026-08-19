import { initSupabase, getSupabaseClient } from "@/lib/supabase";

export function initSupabaseClient() {
  const url = import.meta.env.VITE_SUPABASE_URL;
  const key = import.meta.env.VITE_SUPABASE_ANON_KEY;
  if (!url || !key) {
    throw new Error("Missing VITE_SUPABASE_URL or VITE_SUPABASE_ANON_KEY in .env");
  }
  initSupabase(url, key);
}

export function getClient() {
  return getSupabaseClient();
}
