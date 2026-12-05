-- ============================================================================
-- OJT DIGITAL JOURNAL — ADMIN & NO-ADS MIGRATION (RUN ON EXISTING DATABASE)
-- Copy this ENTIRE file into a new Supabase SQL Editor query and click Run.
-- ============================================================================

-- 1. Add Pro / Lifetime entitlement columns to existing profiles table
ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS access_tier text NOT NULL DEFAULT 'free',
  ADD COLUMN IF NOT EXISTS access_granted_at timestamptz,
  ADD COLUMN IF NOT EXISTS access_expires_at timestamptz,
  ADD COLUMN IF NOT EXISTS granted_by text;

CREATE INDEX IF NOT EXISTS idx_profiles_access_tier ON public.profiles (access_tier);

-- 2. Admin users table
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

-- 4. Presence heartbeat RPC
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

-- 5. Student entitlement check RPC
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

-- 6. Admin status check RPC
CREATE OR REPLACE FUNCTION public.admin_check_status()
RETURNS TABLE (
  is_admin boolean,
  admin_count integer,
  email text,
  user_id uuid
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, auth
AS $fn$
  SELECT
    EXISTS (SELECT 1 FROM public.admin_users a WHERE a.user_id = auth.uid()) AS is_admin,
    (SELECT count(*)::integer FROM public.admin_users) AS admin_count,
    COALESCE((SELECT u.email::text FROM auth.users u WHERE u.id = auth.uid()), '') AS email,
    auth.uid() AS user_id;
$fn$;

REVOKE ALL ON FUNCTION public.admin_check_status() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.admin_check_status() TO authenticated;

-- 7. One-time first-run admin bootstrap RPC
CREATE OR REPLACE FUNCTION public.bootstrap_first_admin()
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $fn$
DECLARE
  v_uid uuid := auth.uid();
  v_count integer;
  v_email text;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Sign in first before claiming admin access.';
  END IF;

  LOCK TABLE public.admin_users IN EXCLUSIVE MODE;

  SELECT count(*)::integer INTO v_count FROM public.admin_users;
  IF v_count > 0 THEN
    IF EXISTS (SELECT 1 FROM public.admin_users WHERE user_id = v_uid) THEN
      RETURN true;
    END IF;
    RAISE EXCEPTION 'An admin is already configured. Add additional admins directly in Supabase SQL.';
  END IF;

  SELECT COALESCE(u.email::text, '') INTO v_email FROM auth.users u WHERE u.id = v_uid;

  INSERT INTO public.admin_users (user_id, email, role)
  VALUES (v_uid, v_email, 'owner');

  RETURN true;
END;
$fn$;

REVOKE ALL ON FUNCTION public.bootstrap_first_admin() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.bootstrap_first_admin() TO authenticated;

-- 8. Admin live user list RPC
DROP FUNCTION IF EXISTS public.admin_list_users();
CREATE OR REPLACE FUNCTION public.admin_list_users()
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
SET search_path = public, auth
AS $fn$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.admin_users a WHERE a.user_id = auth.uid()) THEN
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

REVOKE ALL ON FUNCTION public.admin_list_users() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.admin_list_users() TO authenticated;

-- 9. Admin grant/revoke Pro & Lifetime RPC
CREATE OR REPLACE FUNCTION public.admin_set_user_access(
  p_target_user_id uuid,
  p_tier text,
  p_duration_days integer DEFAULT NULL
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
SET search_path = public, auth
AS $fn$
DECLARE
  v_admin_email text;
  v_tier text := lower(trim(COALESCE(p_tier, '')));
  v_expires timestamptz := NULL;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.admin_users a WHERE a.user_id = auth.uid()) THEN
    RAISE EXCEPTION 'Unauthorized: Admin access required.';
  END IF;

  IF v_tier NOT IN ('free', 'pro', 'lifetime') THEN
    RAISE EXCEPTION 'Invalid access tier: %. Allowed: free, pro, lifetime.', p_tier;
  END IF;

  SELECT COALESCE(u.email::text, 'admin') INTO v_admin_email FROM auth.users u WHERE u.id = auth.uid();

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
      granted_by = v_admin_email,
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

REVOKE ALL ON FUNCTION public.admin_set_user_access(uuid, text, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.admin_set_user_access(uuid, text, integer) TO authenticated;

-- 10. Enable realtime on profiles & reload API schema cache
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
