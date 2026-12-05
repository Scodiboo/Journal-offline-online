-- ============================================================================
-- OJT DIGITAL JOURNAL — ADMIN & NO-ADS MIGRATION (SINGLE-OWNER ADMIN AUTH)
-- Copy this ENTIRE file into a new Supabase SQL Editor query and click Run.
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- 1. Add Pro / Lifetime entitlement columns to existing profiles table
ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS access_tier text NOT NULL DEFAULT 'free',
  ADD COLUMN IF NOT EXISTS access_granted_at timestamptz,
  ADD COLUMN IF NOT EXISTS access_expires_at timestamptz,
  ADD COLUMN IF NOT EXISTS granted_by text;

CREATE INDEX IF NOT EXISTS idx_profiles_access_tier ON public.profiles (access_tier);

-- 2. Legacy admin_users table (optional) + Single-Owner Admin Credentials & Sessions
CREATE TABLE IF NOT EXISTS public.admin_users (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  email text NOT NULL DEFAULT '',
  role text NOT NULL DEFAULT 'admin',
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.admin_users ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "admin_users_self_read" ON public.admin_users;
CREATE POLICY "admin_users_self_read" ON public.admin_users
  FOR SELECT USING (auth.uid() = user_id);

-- Single-row owner credential table (RLS locked: no direct client access)
CREATE TABLE IF NOT EXISTS public.admin_settings (
  id integer PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  admin_username text UNIQUE NOT NULL CHECK (admin_username ~ '^[a-z0-9_]{3,32}$'),
  password_hash text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.admin_settings ENABLE ROW LEVEL SECURITY;

-- Server-verified opaque session tokens (SHA-256 hashed at rest; RLS locked)
CREATE TABLE IF NOT EXISTS public.admin_sessions (
  token_hash text PRIMARY KEY,
  admin_username text NOT NULL,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.admin_sessions ENABLE ROW LEVEL SECURITY;

-- 3. Protect entitlement columns from student self-escalation
CREATE OR REPLACE FUNCTION public.protect_profile_entitlement_fields()
RETURNS trigger
LANGUAGE plpgsql
AS $fn$
BEGIN
  IF current_setting('app.bypass_tier_lock', true) IS DISTINCT FROM 'on' AND auth.uid() IS NOT NULL THEN
    IF TG_OP = 'INSERT' THEN
      NEW.access_tier := 'free';
      NEW.access_granted_at := NULL;
      NEW.access_expires_at := NULL;
      NEW.granted_by := NULL;
    ELSE
      NEW.access_tier := OLD.access_tier;
      NEW.access_granted_at := OLD.access_granted_at;
      NEW.access_expires_at := OLD.access_expires_at;
      NEW.granted_by := OLD.granted_by;
    END IF;
  END IF;
  RETURN NEW;
END;
$fn$;

DROP TRIGGER IF EXISTS trg_protect_profile_entitlement ON public.profiles;
CREATE TRIGGER trg_protect_profile_entitlement
  BEFORE INSERT OR UPDATE ON public.profiles
  FOR EACH ROW
  EXECUTE FUNCTION public.protect_profile_entitlement_fields();

-- 4. Presence heartbeat & entitlement RPCs for the Student APK
CREATE OR REPLACE FUNCTION public.heartbeat_presence(p_is_online boolean DEFAULT true)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $fn$
DECLARE
  v_uid uuid := auth.uid();
BEGIN
  IF v_uid IS NULL THEN
    RETURN;
  END IF;
  UPDATE public.profiles
  SET
    is_online = COALESCE(p_is_online, true),
    last_seen_at = now()
  WHERE id = v_uid;
END;
$fn$;

REVOKE ALL ON FUNCTION public.heartbeat_presence(boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.heartbeat_presence(boolean) TO authenticated;

CREATE OR REPLACE FUNCTION public.get_my_entitlement()
RETURNS TABLE (
  access_tier text,
  effective_tier text,
  access_granted_at timestamptz,
  access_expires_at timestamptz,
  no_ads boolean
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $fn$
  SELECT
    COALESCE(p.access_tier, 'free'),
    CASE
      WHEN p.access_tier = 'lifetime' THEN 'lifetime'
      WHEN p.access_tier = 'pro' AND (p.access_expires_at IS NULL OR p.access_expires_at > now()) THEN 'pro'
      ELSE 'free'
    END AS effective_tier,
    p.access_granted_at,
    p.access_expires_at,
    (
      p.access_tier = 'lifetime'
      OR (p.access_tier = 'pro' AND (p.access_expires_at IS NULL OR p.access_expires_at > now()))
    ) AS no_ads
  FROM public.profiles p
  WHERE p.id = auth.uid();
$fn$;

REVOKE ALL ON FUNCTION public.get_my_entitlement() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_my_entitlement() TO authenticated;

-- 5. Single-Owner Admin Auth RPCs (server-side bcrypt + SHA-256 session tokens)

-- Internal helper: validates session token OR Supabase admin_users row
CREATE OR REPLACE FUNCTION public.is_valid_admin_caller(p_session_token text DEFAULT NULL)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, auth
AS $fn$
DECLARE
  v_username text;
  v_token_hash text;
BEGIN
  IF p_session_token IS NOT NULL AND length(trim(p_session_token)) > 16 THEN
    v_token_hash := encode(digest(trim(p_session_token), 'sha256'), 'hex');
    SELECT s.admin_username
    INTO v_username
    FROM public.admin_sessions s
    WHERE s.token_hash = v_token_hash
      AND s.expires_at > now()
    LIMIT 1;

    IF v_username IS NOT NULL THEN
      RETURN v_username;
    END IF;
  END IF;

  IF auth.uid() IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.admin_users a WHERE a.user_id = auth.uid()
  ) THEN
    SELECT COALESCE(u.email::text, 'admin') INTO v_username
    FROM auth.users u WHERE u.id = auth.uid();
    RETURN COALESCE(v_username, 'admin');
  END IF;

  RETURN NULL;
END;
$fn$;

REVOKE ALL ON FUNCTION public.is_valid_admin_caller(text) FROM PUBLIC;

-- Tells the Admin login screen whether initial owner password setup is still needed
CREATE OR REPLACE FUNCTION public.admin_needs_setup()
RETURNS boolean
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $fn$
  SELECT NOT EXISTS (SELECT 1 FROM public.admin_settings WHERE id = 1);
$fn$;

REVOKE ALL ON FUNCTION public.admin_needs_setup() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.admin_needs_setup() TO anon, authenticated;

-- One-time first-run setup: locks permanently once the single owner sets username + password
CREATE OR REPLACE FUNCTION public.admin_setup_owner(
  p_username text,
  p_password text
)
RETURNS TABLE (
  token text,
  username text,
  expires_at timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $fn$
DECLARE
  v_user text := lower(trim(COALESCE(p_username, '')));
  v_pass text := COALESCE(p_password, '');
  v_raw_token text;
  v_hash text;
  v_exp timestamptz := now() + interval '12 hours';
BEGIN
  IF v_user !~ '^[a-z0-9_]{3,32}$' THEN
    RAISE EXCEPTION 'Username must be 3 to 32 lowercase letters, numbers, or underscores.';
  END IF;
  IF length(v_pass) < 6 THEN
    RAISE EXCEPTION 'Password must be at least 6 characters.';
  END IF;

  LOCK TABLE public.admin_settings IN EXCLUSIVE MODE;

  IF EXISTS (SELECT 1 FROM public.admin_settings WHERE id = 1) THEN
    RAISE EXCEPTION 'Owner admin account is already configured. Please sign in.';
  END IF;

  INSERT INTO public.admin_settings (id, admin_username, password_hash)
  VALUES (1, v_user, crypt(v_pass, gen_salt('bf', 10)));

  v_raw_token := encode(gen_random_bytes(32), 'hex');
  v_hash := encode(digest(v_raw_token, 'sha256'), 'hex');

  INSERT INTO public.admin_sessions (token_hash, admin_username, expires_at)
  VALUES (v_hash, v_user, v_exp);

  RETURN QUERY SELECT v_raw_token, v_user, v_exp;
END;
$fn$;

REVOKE ALL ON FUNCTION public.admin_setup_owner(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.admin_setup_owner(text, text) TO anon, authenticated;

-- Authenticates the single owner admin with username + password
CREATE OR REPLACE FUNCTION public.admin_login_with_password(
  p_username text,
  p_password text
)
RETURNS TABLE (
  token text,
  username text,
  expires_at timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $fn$
DECLARE
  v_user text := lower(trim(COALESCE(p_username, '')));
  v_pass text := COALESCE(p_password, '');
  v_row public.admin_settings%ROWTYPE;
  v_raw_token text;
  v_hash text;
  v_exp timestamptz := now() + interval '12 hours';
BEGIN
  SELECT * INTO v_row FROM public.admin_settings WHERE id = 1;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Admin credentials are not set up yet.';
  END IF;

  IF v_row.admin_username <> v_user OR v_row.password_hash <> crypt(v_pass, v_row.password_hash) THEN
    RAISE EXCEPTION 'Invalid admin username or password.';
  END IF;

  DELETE FROM public.admin_sessions WHERE public.admin_sessions.expires_at < now();

  v_raw_token := encode(gen_random_bytes(32), 'hex');
  v_hash := encode(digest(v_raw_token, 'sha256'), 'hex');

  INSERT INTO public.admin_sessions (token_hash, admin_username, expires_at)
  VALUES (v_hash, v_row.admin_username, v_exp);

  RETURN QUERY SELECT v_raw_token, v_row.admin_username, v_exp;
END;
$fn$;

REVOKE ALL ON FUNCTION public.admin_login_with_password(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.admin_login_with_password(text, text) TO anon, authenticated;

-- Changes the owner admin password (and optional username) from Admin Settings
CREATE OR REPLACE FUNCTION public.admin_change_password(
  p_session_token text,
  p_current_password text,
  p_new_password text,
  p_new_username text DEFAULT NULL
)
RETURNS TABLE (
  token text,
  username text,
  expires_at timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $fn$
DECLARE
  v_caller text;
  v_row public.admin_settings%ROWTYPE;
  v_next_user text;
  v_raw_token text;
  v_hash text;
  v_exp timestamptz := now() + interval '12 hours';
BEGIN
  v_caller := public.is_valid_admin_caller(p_session_token);
  IF v_caller IS NULL THEN
    RAISE EXCEPTION 'Unauthorized: Please sign in as admin.';
  END IF;

  IF length(COALESCE(p_new_password, '')) < 6 THEN
    RAISE EXCEPTION 'New password must be at least 6 characters.';
  END IF;

  SELECT * INTO v_row FROM public.admin_settings WHERE id = 1;
  IF NOT FOUND OR v_row.password_hash <> crypt(COALESCE(p_current_password, ''), v_row.password_hash) THEN
    RAISE EXCEPTION 'Current password is incorrect.';
  END IF;

  v_next_user := CASE
    WHEN p_new_username IS NOT NULL AND length(trim(p_new_username)) > 0
      THEN lower(trim(p_new_username))
    ELSE v_row.admin_username
  END;

  IF v_next_user !~ '^[a-z0-9_]{3,32}$' THEN
    RAISE EXCEPTION 'Username must be 3 to 32 lowercase letters, numbers, or underscores.';
  END IF;

  UPDATE public.admin_settings
  SET
    admin_username = v_next_user,
    password_hash = crypt(p_new_password, gen_salt('bf', 10)),
    updated_at = now()
  WHERE id = 1;

  DELETE FROM public.admin_sessions;

  v_raw_token := encode(gen_random_bytes(32), 'hex');
  v_hash := encode(digest(v_raw_token, 'sha256'), 'hex');
  INSERT INTO public.admin_sessions (token_hash, admin_username, expires_at)
  VALUES (v_hash, v_next_user, v_exp);

  RETURN QUERY SELECT v_raw_token, v_next_user, v_exp;
END;
$fn$;

REVOKE ALL ON FUNCTION public.admin_change_password(text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.admin_change_password(text, text, text, text) TO anon, authenticated;

-- Signs out an admin session cleanly on the server
CREATE OR REPLACE FUNCTION public.admin_logout(p_session_token text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $fn$
BEGIN
  IF p_session_token IS NOT NULL AND length(trim(p_session_token)) > 16 THEN
    DELETE FROM public.admin_sessions
    WHERE token_hash = encode(digest(trim(p_session_token), 'sha256'), 'hex');
  END IF;
END;
$fn$;

REVOKE ALL ON FUNCTION public.admin_logout(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.admin_logout(text) TO anon, authenticated;

-- 6. Admin live user list & Pro/Lifetime access controls
DROP FUNCTION IF EXISTS public.admin_list_users();
DROP FUNCTION IF EXISTS public.admin_list_users(text);
CREATE OR REPLACE FUNCTION public.admin_list_users(p_session_token text DEFAULT NULL)
RETURNS TABLE (
  id uuid,
  username text,
  display_name text,
  email text,
  school_course text,
  company text,
  required_hours numeric,
  hours_rendered numeric,
  days_worked integer,
  attendance_rate numeric,
  is_online boolean,
  online_now boolean,
  last_seen_at timestamptz,
  access_tier text,
  effective_tier text,
  access_granted_at timestamptz,
  access_expires_at timestamptz,
  granted_by text,
  created_at timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, auth
AS $fn$
DECLARE
  v_caller text;
BEGIN
  v_caller := public.is_valid_admin_caller(p_session_token);
  IF v_caller IS NULL THEN
    RAISE EXCEPTION 'Unauthorized: Admin access required.';
  END IF;

  RETURN QUERY
  SELECT
    p.id,
    p.username,
    p.display_name,
    COALESCE(u.email::text, '') AS email,
    p.school_course,
    p.company,
    p.required_hours,
    p.hours_rendered,
    p.days_worked,
    p.attendance_rate,
    p.is_online,
    (p.is_online = true AND p.last_seen_at > (now() - interval '90 seconds')) AS online_now,
    p.last_seen_at,
    COALESCE(p.access_tier, 'free') AS access_tier,
    CASE
      WHEN p.access_tier = 'lifetime' THEN 'lifetime'
      WHEN p.access_tier = 'pro' AND (p.access_expires_at IS NULL OR p.access_expires_at > now()) THEN 'pro'
      ELSE 'free'
    END AS effective_tier,
    p.access_granted_at,
    p.access_expires_at,
    p.granted_by,
    p.created_at
  FROM public.profiles p
  LEFT JOIN auth.users u ON u.id = p.id
  ORDER BY
    (p.is_online = true AND p.last_seen_at > (now() - interval '90 seconds')) DESC,
    p.last_seen_at DESC NULLS LAST,
    p.created_at DESC;
END;
$fn$;

REVOKE ALL ON FUNCTION public.admin_list_users(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.admin_list_users(text) TO anon, authenticated;

DROP FUNCTION IF EXISTS public.admin_set_user_access(uuid, text, integer);
DROP FUNCTION IF EXISTS public.admin_set_user_access(uuid, text, integer, text);
CREATE OR REPLACE FUNCTION public.admin_set_user_access(
  p_target_user_id uuid,
  p_tier text,
  p_duration_days integer DEFAULT NULL,
  p_session_token text DEFAULT NULL
)
RETURNS TABLE (
  id uuid,
  access_tier text,
  access_granted_at timestamptz,
  access_expires_at timestamptz,
  granted_by text
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, auth
AS $fn$
DECLARE
  v_caller text;
  v_tier text := lower(trim(COALESCE(p_tier, '')));
  v_expires timestamptz := NULL;
BEGIN
  v_caller := public.is_valid_admin_caller(p_session_token);
  IF v_caller IS NULL THEN
    RAISE EXCEPTION 'Unauthorized: Admin access required.';
  END IF;

  IF v_tier NOT IN ('free', 'pro', 'lifetime') THEN
    RAISE EXCEPTION 'Invalid access tier: %. Allowed: free, pro, lifetime.', p_tier;
  END IF;

  IF v_tier = 'pro' AND p_duration_days IS NOT NULL AND p_duration_days > 0 THEN
    v_expires := now() + make_interval(days => p_duration_days);
  END IF;

  PERFORM set_config('app.bypass_tier_lock', 'on', true);

  IF v_tier = 'free' THEN
    UPDATE public.profiles
    SET
      access_tier = 'free',
      access_granted_at = NULL,
      access_expires_at = NULL,
      granted_by = NULL,
      updated_at = now()
    WHERE public.profiles.id = p_target_user_id;
  ELSE
    UPDATE public.profiles
    SET
      access_tier = v_tier,
      access_granted_at = now(),
      access_expires_at = v_expires,
      granted_by = v_caller,
      updated_at = now()
    WHERE public.profiles.id = p_target_user_id;
  END IF;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Target user profile not found.';
  END IF;

  RETURN QUERY
  SELECT p.id, p.access_tier, p.access_granted_at, p.access_expires_at, p.granted_by
  FROM public.profiles p
  WHERE p.id = p_target_user_id;
END;
$fn$;

REVOKE ALL ON FUNCTION public.admin_set_user_access(uuid, text, integer, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.admin_set_user_access(uuid, text, integer, text) TO anon, authenticated;

-- 7. Enable realtime on profiles & reload API schema cache
DO $do$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'profiles'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.profiles;
  END IF;
EXCEPTION WHEN OTHERS THEN
  NULL;
END $do$;

NOTIFY pgrst, 'reload schema';
