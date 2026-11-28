import { createClient, type SupabaseClient } from "@supabase/supabase-js";

/** A Supabase client for the standalone catalogue database. Nothing is created at import time. */
export function createSupabaseClient(url: string, serviceRoleKey: string): SupabaseClient {
  return createClient(url, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

/** For scripts and experiments, which read the database settings straight from .env. */
export function supabaseFromEnv(env: NodeJS.ProcessEnv = process.env): SupabaseClient {
  const url = env.SUPABASE_URL;
  const key = env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) {
    throw new Error(
      "Configure SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY for the standalone learning database."
    );
  }
  return createSupabaseClient(url, key);
}
