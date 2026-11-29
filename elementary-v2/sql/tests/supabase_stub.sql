-- 로컬 검증용 Supabase 흉내 (운영에 적용하지 않는다).
-- SQL 33·45를 맨 Postgres에서 돌려 보려고 auth 스키마·역할·학교·학원 공개 테이블의 최소 모양만 만든다.
--   psql -v ON_ERROR_STOP=1 -f sql/tests/supabase_stub.sql -f sql/33_create_frontyard.sql \
--        -f sql/45_create_partner_submissions.sql -f sql/tests/45_partner_submissions_test.sql
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon NOLOGIN; END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN CREATE ROLE service_role NOLOGIN BYPASSRLS; END IF;
END;
$$;

CREATE SCHEMA IF NOT EXISTS auth;
GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role;
GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;

CREATE TABLE IF NOT EXISTS auth.users (
    id UUID PRIMARY KEY,
    is_anonymous BOOLEAN NOT NULL DEFAULT FALSE
);

-- 테스트는 SET LOCAL request.jwt.claim.sub = '<uuid>' 로 사용자를 바꾼다.
CREATE OR REPLACE FUNCTION auth.uid() RETURNS UUID LANGUAGE sql STABLE AS $$
    SELECT NULLIF(current_setting('request.jwt.claim.sub', TRUE), '')::UUID;
$$;
CREATE OR REPLACE FUNCTION auth.role() RETURNS TEXT LANGUAGE sql STABLE AS $$
    SELECT NULLIF(current_setting('request.jwt.claim.role', TRUE), '');
$$;
CREATE OR REPLACE FUNCTION auth.jwt() RETURNS JSONB LANGUAGE sql STABLE AS $$
    SELECT jsonb_build_object('is_anonymous',
        COALESCE((SELECT is_anonymous FROM auth.users WHERE id = auth.uid()), FALSE));
$$;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA auth TO anon, authenticated, service_role;

CREATE TABLE IF NOT EXISTS etl_admin_users (user_id UUID PRIMARY KEY);
GRANT SELECT ON etl_admin_users TO authenticated;
CREATE OR REPLACE FUNCTION is_etl_admin() RETURNS BOOLEAN LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp AS $$
    SELECT EXISTS (SELECT 1 FROM etl_admin_users WHERE user_id = auth.uid());
$$;
GRANT EXECUTE ON FUNCTION is_etl_admin() TO authenticated, service_role;

CREATE TABLE IF NOT EXISTS school_master (
    school_id TEXT PRIMARY KEY,
    school_name TEXT NOT NULL,
    region TEXT,
    latitude DOUBLE PRECISION,
    longitude DOUBLE PRECISION
);
GRANT SELECT ON school_master TO anon, authenticated;

CREATE TABLE IF NOT EXISTS academy_address_serving (
    address_id TEXT PRIMARY KEY,
    region TEXT NOT NULL,
    district TEXT,
    latitude DOUBLE PRECISION NOT NULL,
    longitude DOUBLE PRECISION NOT NULL,
    institutions JSONB NOT NULL DEFAULT '[]'::JSONB
);
GRANT SELECT ON academy_address_serving TO anon, authenticated;
