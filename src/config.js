/**
 * ============================================================================
 * OJT DIGITAL JOURNAL — CLOUD CONFIGURATION
 * ============================================================================
 * Paste your Supabase Project URL and public Anon Key below before deploying,
 * OR configure them right inside the app under Profile/Settings -> Cloud Sync.
 *
 * Security note: The Supabase Anon Key is a public client key meant to be used
 * with Row Level Security (RLS). Never put your `service_role` key here.
 */

export const SUPABASE_CONFIG = {
  // Replace with your Supabase Project URL (e.g., "https://xyzcompany.supabase.co")
  url: (typeof import.meta !== 'undefined' && import.meta.env && import.meta.env.VITE_SUPABASE_URL) || 'https://xbfqnpxhtvyvzkstfcuu.supabase.co',
  // Replace with your Supabase Anon / Public Key
  anonKey: (typeof import.meta !== 'undefined' && import.meta.env && import.meta.env.VITE_SUPABASE_ANON_KEY) || 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InhiZnFucHhodHZ5dnprc3RmY3V1Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTYzOTMwMzksImV4cCI6MjExMTk2OTAzOX0.HiUW7VIXZPK6fRB-w73zqJJbB8AVMGm3EtJyVHc7UuY'
};

const CONFIG_STORAGE_KEY = 'ojt_supabase_runtime_config';

/**
 * Reads runtime Supabase credentials (saved via in-app Settings or SUPABASE_CONFIG).
 */
export function getSupabaseConfig() {
  try {
    const raw = localStorage.getItem(CONFIG_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && parsed.url && parsed.anonKey) {
        return { url: String(parsed.url).trim(), anonKey: String(parsed.anonKey).trim() };
      }
    }
  } catch {
    // Ignore storage read errors in restricted contexts
  }
  return {
    url: String(SUPABASE_CONFIG.url || '').trim(),
    anonKey: String(SUPABASE_CONFIG.anonKey || '').trim()
  };
}

/**
 * Persists user-entered Supabase URL and Anon Key in localStorage.
 */
export function saveSupabaseConfig(url, anonKey) {
  try {
    if (!url || !anonKey) {
      localStorage.removeItem(CONFIG_STORAGE_KEY);
      return;
    }
    localStorage.setItem(
      CONFIG_STORAGE_KEY,
      JSON.stringify({ url: String(url).trim(), anonKey: String(anonKey).trim() })
    );
  } catch {
    // Ignore storage write errors
  }
}
