import { createClient, SupabaseClient, Session } from "@supabase/supabase-js";

// Lazy-initialized client
let client: SupabaseClient | null = null;
let authPromise: Promise<Session> | null = null;

export function initSupabase(url: string, key: string) {
  if (client) return client;
  client = createClient(url, key, {
    auth: { persistSession: true, autoRefreshToken: true },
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

/**
 * Ensures the client has a valid Supabase session (silently signs in anonymously
 * when no session exists so RLS can verify ownership without a login screen).
 */
export async function ensureAuthSession(): Promise<Session> {
  const sb = getSupabaseClient();
  const { data: sessionData, error: sessionErr } = await sb.auth.getSession();
  if (!sessionErr && sessionData.session) {
    return sessionData.session;
  }

  if (!authPromise) {
    authPromise = (async () => {
      const { data, error } = await sb.auth.signInAnonymously();
      if (error || !data.session) {
        const msg = error?.message || "Anonymous sign-in failed";
        if (msg.toLowerCase().includes("anonymous")) {
          throw new Error(
            "Anonymous sign-ins are disabled in Supabase. Enable them under Authentication -> Providers -> Anonymous Sign-Ins."
          );
        }
        throw error ?? new Error(msg);
      }
      return data.session;
    })().finally(() => {
      authPromise = null;
    });
  }

  return authPromise;
}

export async function getAccessToken(): Promise<string | null> {
  if (!client) return null;
  const { data } = await client.auth.getSession();
  return data.session?.access_token ?? null;
}
