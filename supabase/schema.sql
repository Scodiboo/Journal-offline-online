-- ============================================================================
-- OJT DIGITAL JOURNAL — SUPABASE POSTGRES SCHEMA, RLS POLICIES & STORAGE
-- Paste this entire file into your Supabase Dashboard -> SQL Editor -> Run.
-- ============================================================================

-- 1. EXTENSIONS
CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- 2. PROFILES TABLE (Owner-only raw access; peers read via masked RPC below)
-- Note: Email addresses live strictly in auth.users and are NEVER stored here.
CREATE TABLE IF NOT EXISTS public.profiles (
  id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  username text UNIQUE NOT NULL CHECK (username ~ '^[a-z0-9_]{3,24}$'),
  display_name text NOT NULL DEFAULT '',
  avatar_type text NOT NULL DEFAULT 'emoji' CHECK (avatar_type IN ('emoji', 'image')),
  avatar_value text NOT NULL DEFAULT '🎓',
  school_course text NOT NULL DEFAULT '',
  company text NOT NULL DEFAULT '',
  supervisor_name text NOT NULL DEFAULT '',
  bio text NOT NULL DEFAULT '',
  privacy_settings jsonb NOT NULL DEFAULT '{
    "show_hours": true,
    "show_days": true,
    "show_attendance": true,
    "show_skills": true,
    "show_company": true,
    "hide_online": false,
    "opt_in_leaderboard": true
  }'::jsonb,
  -- Pre-computed summary metrics (so journal entries remain 100% private)
  required_hours numeric(7,2) NOT NULL DEFAULT 486,
  start_date date,
  hours_rendered numeric(8,2) NOT NULL DEFAULT 0,
  days_worked integer NOT NULL DEFAULT 0,
  attendance_rate numeric(5,2) NOT NULL DEFAULT 100,
  current_streak integer NOT NULL DEFAULT 0,
  longest_streak integer NOT NULL DEFAULT 0,
  top_skills jsonb NOT NULL DEFAULT '[]'::jsonb,
  badges jsonb NOT NULL DEFAULT '[]'::jsonb,
  -- Presence & heartbeat
  is_online boolean NOT NULL DEFAULT false,
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  -- Admin-controlled entitlement & no-ads access
  access_tier text NOT NULL DEFAULT 'free' CHECK (access_tier IN ('free', 'pro', 'lifetime')),
  access_granted_at timestamptz,
  access_expires_at timestamptz,
  granted_by text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Ensure columns exist even if an older public.profiles table already existed in this project
ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS username text,
  ADD COLUMN IF NOT EXISTS display_name text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS avatar_type text NOT NULL DEFAULT 'emoji',
  ADD COLUMN IF NOT EXISTS avatar_value text NOT NULL DEFAULT '🎓',
  ADD COLUMN IF NOT EXISTS school_course text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS company text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS supervisor_name text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS bio text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS privacy_settings jsonb NOT NULL DEFAULT '{
    "show_hours": true,
    "show_days": true,
    "show_attendance": true,
    "show_skills": true,
    "show_company": true,
    "hide_online": false,
    "opt_in_leaderboard": true
  }'::jsonb,
  ADD COLUMN IF NOT EXISTS required_hours numeric(7,2) NOT NULL DEFAULT 486,
  ADD COLUMN IF NOT EXISTS start_date date,
  ADD COLUMN IF NOT EXISTS hours_rendered numeric(8,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS days_worked integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS attendance_rate numeric(5,2) NOT NULL DEFAULT 100,
  ADD COLUMN IF NOT EXISTS current_streak integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS longest_streak integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS top_skills jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS badges jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS is_online boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS last_seen_at timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN IF NOT EXISTS access_tier text NOT NULL DEFAULT 'free',
  ADD COLUMN IF NOT EXISTS access_granted_at timestamptz,
  ADD COLUMN IF NOT EXISTS access_expires_at timestamptz,
  ADD COLUMN IF NOT EXISTS granted_by text,
  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now();

CREATE INDEX IF NOT EXISTS idx_profiles_username ON public.profiles (username);
CREATE INDEX IF NOT EXISTS idx_profiles_company ON public.profiles (company);
CREATE INDEX IF NOT EXISTS idx_profiles_school ON public.profiles (school_course);
CREATE INDEX IF NOT EXISTS idx_profiles_access_tier ON public.profiles (access_tier);

-- 2B. ADMIN USERS & SINGLE-OWNER ADMIN CREDENTIALS (Controlled via SQL Editor or one-time setup RPC)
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

-- Prevent student clients from self-granting Pro or Lifetime access via normal profile upserts
CREATE OR REPLACE FUNCTION public.protect_profile_entitlement_fields()
RETURNS trigger
LANGUAGE plpgsql
AS $$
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
$$;

DROP TRIGGER IF EXISTS trg_protect_profile_entitlement ON public.profiles;
CREATE TRIGGER trg_protect_profile_entitlement
  BEFORE INSERT OR UPDATE ON public.profiles
  FOR EACH ROW
  EXECUTE FUNCTION public.protect_profile_entitlement_fields();

-- 3. OJT SETTINGS TABLE (Strictly private to the student)
CREATE TABLE IF NOT EXISTS public.ojt_settings (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  required_hours numeric(7,2) NOT NULL DEFAULT 486 CHECK (required_hours > 0),
  start_date date,
  target_end_date date,
  time_in text NOT NULL DEFAULT '08:00',
  time_out text NOT NULL DEFAULT '17:00',
  lunch_minutes integer NOT NULL DEFAULT 60 CHECK (lunch_minutes >= 0 AND lunch_minutes <= 240),
  working_days jsonb NOT NULL DEFAULT '[1,2,3,4,5]'::jsonb,
  holidays jsonb NOT NULL DEFAULT '[]'::jsonb,
  reminder_time text NOT NULL DEFAULT '16:45',
  reminder_enabled boolean NOT NULL DEFAULT false,
  setup_completed boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.ojt_settings
  ADD COLUMN IF NOT EXISTS required_hours numeric(7,2) NOT NULL DEFAULT 486,
  ADD COLUMN IF NOT EXISTS start_date date,
  ADD COLUMN IF NOT EXISTS target_end_date date,
  ADD COLUMN IF NOT EXISTS time_in text NOT NULL DEFAULT '08:00',
  ADD COLUMN IF NOT EXISTS time_out text NOT NULL DEFAULT '17:00',
  ADD COLUMN IF NOT EXISTS lunch_minutes integer NOT NULL DEFAULT 60,
  ADD COLUMN IF NOT EXISTS working_days jsonb NOT NULL DEFAULT '[1,2,3,4,5]'::jsonb,
  ADD COLUMN IF NOT EXISTS holidays jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS reminder_time text NOT NULL DEFAULT '16:45',
  ADD COLUMN IF NOT EXISTS reminder_enabled boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS setup_completed boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

-- 4. JOURNAL ENTRIES TABLE (Private by default; never readable by peers unless explicitly shared)
CREATE TABLE IF NOT EXISTS public.journal_entries (
  id text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  entry_date date NOT NULL,
  time_in text DEFAULT '',
  time_out text DEFAULT '',
  break_minutes integer NOT NULL DEFAULT 60 CHECK (break_minutes >= 0),
  hours_worked numeric(6,2) NOT NULL DEFAULT 0 CHECK (hours_worked >= 0),
  overtime_hours numeric(6,2) NOT NULL DEFAULT 0 CHECK (overtime_hours >= 0),
  undertime_hours numeric(6,2) NOT NULL DEFAULT 0 CHECK (undertime_hours >= 0),
  attendance_type text NOT NULL DEFAULT 'Present'
    CHECK (attendance_type IN ('Present', 'Late', 'Absent', 'Half-day', 'Remote', 'Holiday')),
  tasks jsonb NOT NULL DEFAULT '[]'::jsonb,
  skills jsonb NOT NULL DEFAULT '[]'::jsonb,
  tools jsonb NOT NULL DEFAULT '[]'::jsonb,
  problems text NOT NULL DEFAULT '',
  solutions text NOT NULL DEFAULT '',
  learnings text NOT NULL DEFAULT '',
  plans_tomorrow text NOT NULL DEFAULT '',
  mood text NOT NULL DEFAULT '😊',
  energy integer NOT NULL DEFAULT 3 CHECK (energy BETWEEN 1 AND 5),
  photo_path text,
  supervisor_remarks text NOT NULL DEFAULT '',
  is_shared boolean NOT NULL DEFAULT false,
  deleted_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Ensure columns exist even if an older public.journal_entries table already existed
ALTER TABLE public.journal_entries
  ADD COLUMN IF NOT EXISTS user_id uuid REFERENCES auth.users(id) ON DELETE CASCADE,
  ADD COLUMN IF NOT EXISTS entry_date date,
  ADD COLUMN IF NOT EXISTS time_in text DEFAULT '',
  ADD COLUMN IF NOT EXISTS time_out text DEFAULT '',
  ADD COLUMN IF NOT EXISTS break_minutes integer NOT NULL DEFAULT 60,
  ADD COLUMN IF NOT EXISTS hours_worked numeric(6,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS overtime_hours numeric(6,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS undertime_hours numeric(6,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS attendance_type text NOT NULL DEFAULT 'Present',
  ADD COLUMN IF NOT EXISTS tasks jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS skills jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS tools jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS problems text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS solutions text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS learnings text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS plans_tomorrow text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS mood text NOT NULL DEFAULT '😊',
  ADD COLUMN IF NOT EXISTS energy integer NOT NULL DEFAULT 3,
  ADD COLUMN IF NOT EXISTS photo_path text,
  ADD COLUMN IF NOT EXISTS supervisor_remarks text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS is_shared boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS deleted_at timestamptz,
  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now();

-- Prevent duplicate active entries for the same student and date
CREATE UNIQUE INDEX IF NOT EXISTS uniq_journal_user_date_active
  ON public.journal_entries (user_id, entry_date)
  WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_journal_user_updated
  ON public.journal_entries (user_id, updated_at DESC);

-- 5. TO-DO LIST TABLE (Strictly private)
CREATE TABLE IF NOT EXISTS public.todos (
  id text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  title text NOT NULL,
  priority text NOT NULL DEFAULT 'Medium' CHECK (priority IN ('Low', 'Medium', 'High')),
  due_date date,
  done boolean NOT NULL DEFAULT false,
  deleted_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.todos
  ADD COLUMN IF NOT EXISTS user_id uuid REFERENCES auth.users(id) ON DELETE CASCADE,
  ADD COLUMN IF NOT EXISTS title text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS priority text NOT NULL DEFAULT 'Medium',
  ADD COLUMN IF NOT EXISTS due_date date,
  ADD COLUMN IF NOT EXISTS done boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS deleted_at timestamptz,
  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now();

CREATE INDEX IF NOT EXISTS idx_todos_user_updated ON public.todos (user_id, updated_at DESC);

-- 6. CONTACTS TABLE (Supervisors & colleagues — strictly private)
CREATE TABLE IF NOT EXISTS public.contacts (
  id text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  name text NOT NULL,
  role text NOT NULL DEFAULT 'Colleague',
  company text NOT NULL DEFAULT '',
  email text NOT NULL DEFAULT '',
  phone text NOT NULL DEFAULT '',
  notes text NOT NULL DEFAULT '',
  deleted_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.contacts
  ADD COLUMN IF NOT EXISTS user_id uuid REFERENCES auth.users(id) ON DELETE CASCADE,
  ADD COLUMN IF NOT EXISTS name text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS role text NOT NULL DEFAULT 'Colleague',
  ADD COLUMN IF NOT EXISTS company text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS email text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS phone text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS notes text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS deleted_at timestamptz,
  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now();

CREATE INDEX IF NOT EXISTS idx_contacts_user_updated ON public.contacts (user_id, updated_at DESC);

-- 7. COMMUNITY CONNECTIONS (Follow / Friend list)
CREATE TABLE IF NOT EXISTS public.connections (
  id text PRIMARY KEY,
  follower_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  following_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  deleted_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (follower_id, following_id)
);

ALTER TABLE public.connections
  ADD COLUMN IF NOT EXISTS follower_id uuid REFERENCES auth.users(id) ON DELETE CASCADE,
  ADD COLUMN IF NOT EXISTS following_id uuid REFERENCES public.profiles(id) ON DELETE CASCADE,
  ADD COLUMN IF NOT EXISTS deleted_at timestamptz,
  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now();

-- ============================================================================
-- 8. ROW LEVEL SECURITY (RLS) POLICIES
-- ============================================================================

ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ojt_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.journal_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.todos ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.contacts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.connections ENABLE ROW LEVEL SECURITY;

-- Profiles: Owner-only direct read/write. Peers MUST use get_student_directory()
-- so privacy_settings masking is strictly enforced on the server.
DROP POLICY IF EXISTS "profiles_owner_select" ON public.profiles;
CREATE POLICY "profiles_owner_select" ON public.profiles
  FOR SELECT USING (auth.uid() = id);

DROP POLICY IF EXISTS "profiles_owner_insert" ON public.profiles;
CREATE POLICY "profiles_owner_insert" ON public.profiles
  FOR INSERT WITH CHECK (auth.uid() = id);

DROP POLICY IF EXISTS "profiles_owner_update" ON public.profiles;
CREATE POLICY "profiles_owner_update" ON public.profiles
  FOR UPDATE USING (auth.uid() = id) WITH CHECK (auth.uid() = id);

-- OJT Settings: Strictly private to owner
DROP POLICY IF EXISTS "settings_owner_all" ON public.ojt_settings;
CREATE POLICY "settings_owner_all" ON public.ojt_settings
  FOR ALL USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

-- Journal Entries: Private by default; owner has full access.
-- Authenticated peers may ONLY read entries explicitly marked is_shared = true AND not deleted.
DROP POLICY IF EXISTS "journal_owner_all" ON public.journal_entries;
CREATE POLICY "journal_owner_all" ON public.journal_entries
  FOR ALL USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "journal_shared_read" ON public.journal_entries;
CREATE POLICY "journal_shared_read" ON public.journal_entries
  FOR SELECT USING (auth.role() = 'authenticated' AND is_shared = true AND deleted_at IS NULL);

-- Todos: Strictly private to owner
DROP POLICY IF EXISTS "todos_owner_all" ON public.todos;
CREATE POLICY "todos_owner_all" ON public.todos
  FOR ALL USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

-- Contacts: Strictly private to owner
DROP POLICY IF EXISTS "contacts_owner_all" ON public.contacts;
CREATE POLICY "contacts_owner_all" ON public.contacts
  FOR ALL USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

-- Connections: Owner manages their own following list
DROP POLICY IF EXISTS "connections_owner_all" ON public.connections;
CREATE POLICY "connections_owner_all" ON public.connections
  FOR ALL USING (auth.uid() = follower_id) WITH CHECK (auth.uid() = follower_id);

-- ============================================================================
-- 9. PRIVACY-MASKED COMMUNITY RPC & AUTH HELPERS
-- ============================================================================

-- Check if a username is free before signup without exposing user records
CREATE OR REPLACE FUNCTION public.check_username_available(p_username text)
RETURNS boolean
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT NOT EXISTS (
    SELECT 1 FROM public.profiles WHERE username = lower(trim(p_username))
  );
$$;

REVOKE ALL ON FUNCTION public.check_username_available(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.check_username_available(text) TO anon, authenticated;

-- Resolve login email from username for username+password login
CREATE OR REPLACE FUNCTION public.get_login_email_by_username(p_username text)
RETURNS text
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, auth
AS $$
  SELECT u.email
  FROM auth.users u
  JOIN public.profiles p ON p.id = u.id
  WHERE p.username = lower(trim(p_username))
  LIMIT 1;
$$;

REVOKE ALL ON FUNCTION public.get_login_email_by_username(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_login_email_by_username(text) TO anon, authenticated;

-- Privacy-enforcing Student Directory RPC (masks fields based on each student's privacy_settings)
DROP FUNCTION IF EXISTS public.get_student_directory();
CREATE OR REPLACE FUNCTION public.get_student_directory()
RETURNS TABLE (
  id uuid,
  username text,
  display_name text,
  avatar_type text,
  avatar_value text,
  school_course text,
  bio text,
  company text,
  start_date date,
  required_hours numeric,
  hours_rendered numeric,
  days_worked integer,
  attendance_rate numeric,
  current_streak integer,
  longest_streak integer,
  top_skills jsonb,
  badges jsonb,
  is_online boolean,
  last_seen_at timestamptz,
  opt_in_leaderboard boolean,
  privacy_settings jsonb
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT
    p.id,
    p.username,
    p.display_name,
    p.avatar_type,
    p.avatar_value,
    p.school_course,
    p.bio,
    CASE WHEN COALESCE((p.privacy_settings->>'show_company')::boolean, true)
      THEN p.company ELSE NULL END AS company,
    p.start_date,
    CASE WHEN COALESCE((p.privacy_settings->>'show_hours')::boolean, true)
      THEN p.required_hours ELSE NULL END AS required_hours,
    CASE WHEN COALESCE((p.privacy_settings->>'show_hours')::boolean, true)
      THEN p.hours_rendered ELSE NULL END AS hours_rendered,
    CASE WHEN COALESCE((p.privacy_settings->>'show_days')::boolean, true)
      THEN p.days_worked ELSE NULL END AS days_worked,
    CASE WHEN COALESCE((p.privacy_settings->>'show_attendance')::boolean, true)
      THEN p.attendance_rate ELSE NULL END AS attendance_rate,
    CASE WHEN COALESCE((p.privacy_settings->>'show_attendance')::boolean, true)
      THEN p.current_streak ELSE NULL END AS current_streak,
    CASE WHEN COALESCE((p.privacy_settings->>'show_attendance')::boolean, true)
      THEN p.longest_streak ELSE NULL END AS longest_streak,
    CASE WHEN COALESCE((p.privacy_settings->>'show_skills')::boolean, true)
      THEN p.top_skills ELSE '[]'::jsonb END AS top_skills,
    CASE WHEN COALESCE((p.privacy_settings->>'show_skills')::boolean, true)
      THEN p.badges ELSE '[]'::jsonb END AS badges,
    CASE WHEN COALESCE((p.privacy_settings->>'hide_online')::boolean, false)
      THEN false ELSE p.is_online END AS is_online,
    CASE WHEN COALESCE((p.privacy_settings->>'hide_online')::boolean, false)
      THEN NULL ELSE p.last_seen_at END AS last_seen_at,
    COALESCE((p.privacy_settings->>'opt_in_leaderboard')::boolean, true) AS opt_in_leaderboard,
    p.privacy_settings
  FROM public.profiles p
  WHERE auth.role() = 'authenticated'
  ORDER BY p.last_seen_at DESC;
$$;

REVOKE ALL ON FUNCTION public.get_student_directory() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_student_directory() TO authenticated;

-- ============================================================================
-- 9B. PRESENCE HEARTBEAT, ENTITLEMENT LOOKUP & ADMIN CONSOLE RPCS
-- ============================================================================

-- Updates current user's live online heartbeat
CREATE OR REPLACE FUNCTION public.heartbeat_presence(p_is_online boolean DEFAULT true)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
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
$$;

REVOKE ALL ON FUNCTION public.heartbeat_presence(boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.heartbeat_presence(boolean) TO authenticated;

-- Returns caller's effective access tier and no-ads entitlement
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
AS $$
  SELECT
    p.access_tier,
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
$$;

REVOKE ALL ON FUNCTION public.get_my_entitlement() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_my_entitlement() TO authenticated;

-- Single-Owner Admin Auth RPCs (server-side bcrypt + SHA-256 session tokens)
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

-- Lists all student users with live online status and access tier (Admin only)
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

-- Grants or revokes Free / Pro / Lifetime access for a student (Admin only)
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

-- ============================================================================
-- 10. STORAGE BUCKET FOR PRIVATE JOURNAL PROOF PHOTOS
-- ============================================================================

INSERT INTO storage.buckets (id, name, public)
VALUES ('journal-proofs', 'journal-proofs', false)
ON CONFLICT (id) DO NOTHING;

DROP POLICY IF EXISTS "proofs_owner_read" ON storage.objects;
CREATE POLICY "proofs_owner_read" ON storage.objects
  FOR SELECT USING (
    bucket_id = 'journal-proofs'
    AND auth.uid()::text = (storage.foldername(name))[1]
  );

DROP POLICY IF EXISTS "proofs_owner_insert" ON storage.objects;
CREATE POLICY "proofs_owner_insert" ON storage.objects
  FOR INSERT WITH CHECK (
    bucket_id = 'journal-proofs'
    AND auth.uid()::text = (storage.foldername(name))[1]
  );

DROP POLICY IF EXISTS "proofs_owner_delete" ON storage.objects;
CREATE POLICY "proofs_owner_delete" ON storage.objects
  FOR DELETE USING (
    bucket_id = 'journal-proofs'
    AND auth.uid()::text = (storage.foldername(name))[1]
  );

-- ============================================================================
-- 11. REALTIME PUBLICATION FOR PRESENCE HEARTBEAT
-- ============================================================================
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'profiles'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.profiles;
  END IF;
EXCEPTION WHEN OTHERS THEN
  NULL;
END $$;

-- 12. REFRESH POSTGREST SCHEMA CACHE
NOTIFY pgrst, 'reload schema';
