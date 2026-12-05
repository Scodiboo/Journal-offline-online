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
  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now();

CREATE INDEX IF NOT EXISTS idx_profiles_username ON public.profiles (username);
CREATE INDEX IF NOT EXISTS idx_profiles_company ON public.profiles (company);
CREATE INDEX IF NOT EXISTS idx_profiles_school ON public.profiles (school_course);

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
