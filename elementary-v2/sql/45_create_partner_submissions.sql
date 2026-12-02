-- 45: 학원 정보 입력 1차(강비서 #39, 2026-11-29 대표님 결정) — 초안 · 운영 미적용
--
-- 1차는 인증 없이 받는다. 학원이 /partner에서 초1 반 시간·셔틀·대상 학년을 넣고 연락처(전화·이메일·
-- 인스타그램 중 하나 이상)를 남기면, 운영자가 직접 연락해 확인한 뒤 /admin/partner에서 [반영]한다.
-- 사업자 진위확인·SMS 인증·학원 계정은 후속(기획 #34의 provider_accounts·members 등은 여기 없다).
--
-- 데이터 흐름
--   partner_submissions   제출 원본 + 연락처(비공개). 운영자만 읽는다. 상태 pending → contacted → published | rejected
--   [반영]                 partner_admin_publish가 SQL 33의 providers / provider_programs(+sessions, school_targets)와
--                          이 파일의 provider_transport / provider_pickup_stops에 공개 값을 쓴다
--   provider_change_log    반영·상태 변경·내리기마다 전후 스냅숏(운영자만)
--   부모 화면               partner_profiles_near_school(school_id) 하나로 읽는다
--
-- academy_address_serving(SQL 14)은 월간 학원 갱신이 통째로 바꾸므로 여기 값을 넣지 않는다. 화면이
-- 기관 키(neis:…, dojo:…)로 합친다. 목록에 없는 학원은 other:{제출 ID} 키를 받는다.
--
-- 쓰기는 전부 SECURITY DEFINER 함수다(SQL 33 원칙). 제출은 Supabase 익명 로그인(authenticated)이 필요하고,
-- 익명 로그인에 Turnstile 캡차를 켜 두는 것이 스팸 방지의 첫 단계다. 함수는 사용자당 하루 3건,
-- 전체 하루 200건을 넘으면 받지 않는다.
--
-- 선행: 12(is_etl_admin), 33(providers 계열, 2026-10-24 운영 적용), 36(pg_cron).
-- 되돌리기: sql/45_rollback_partner_submissions.sql (33은 그대로 둔다).

BEGIN;

-- ---------------------------------------------------------------------------
-- 1. SQL 33 보강
-- ---------------------------------------------------------------------------

-- 목록에 없는 학원을 학원 제출로 만든 경우.
ALTER TABLE providers DROP CONSTRAINT IF EXISTS providers_source_check;
ALTER TABLE providers ADD CONSTRAINT providers_source_check
    CHECK (source IN ('public_registry', 'admin_verified', 'provider_submitted'));

-- 운영자가 학원에 연락해 확인한 날. 부모 화면의 '학원 제공 · 어디초 확인 · M월 D일'. NULL이면 공개하지 않는다.
ALTER TABLE providers ADD COLUMN IF NOT EXISTS partner_confirmed_on DATE;

-- 대상 학년을 7세(0)와 중학(7)까지. 1~6은 초1~초6.
ALTER TABLE provider_programs DROP CONSTRAINT IF EXISTS provider_programs_grade_min_check;
ALTER TABLE provider_programs DROP CONSTRAINT IF EXISTS provider_programs_grade_max_check;
ALTER TABLE provider_programs ADD CONSTRAINT provider_programs_grade_min_check CHECK (grade_min BETWEEN 0 AND 7);
ALTER TABLE provider_programs ADD CONSTRAINT provider_programs_grade_max_check CHECK (grade_max BETWEEN 0 AND 7);

-- ---------------------------------------------------------------------------
-- 2. 셔틀 (학원 단위, 공개)
-- ---------------------------------------------------------------------------

-- 노선·경유 단지·실시간 위치는 받지 않는다(아이 동선). '어느 학교 앞, 몇 시'만.
CREATE TABLE IF NOT EXISTS provider_transport (
    provider_key TEXT PRIMARY KEY REFERENCES providers(provider_key) ON UPDATE CASCADE ON DELETE CASCADE,
    mode TEXT NOT NULL CHECK (mode IN ('none', 'walk_escort', 'vehicle')),
    source TEXT NOT NULL DEFAULT 'provider_submitted' CHECK (source IN ('provider_submitted', 'admin_verified')),
    last_confirmed_at DATE NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS provider_pickup_stops (
    provider_key TEXT NOT NULL REFERENCES provider_transport(provider_key) ON UPDATE CASCADE ON DELETE CASCADE,
    school_id TEXT NOT NULL REFERENCES school_master(school_id) ON UPDATE CASCADE ON DELETE CASCADE,
    weekday SMALLINT NOT NULL CHECK (weekday BETWEEN 1 AND 7),
    pickup_time TIME NOT NULL,
    PRIMARY KEY (provider_key, school_id, weekday)
);
CREATE INDEX IF NOT EXISTS provider_pickup_stops_school_idx ON provider_pickup_stops (school_id);

-- ---------------------------------------------------------------------------
-- 3. 제출과 검토 기록 (비공개)
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS partner_submissions (
    submission_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    submitter_user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    -- 고른 기관 키. NULL이면 '목록에 없어요'(새로 입력)
    provider_key TEXT CHECK (provider_key IS NULL OR provider_key ~ '^(neis|dojo|care|other):.+$'),
    provider_name TEXT NOT NULL CHECK (char_length(provider_name) BETWEEN 1 AND 80),
    -- 정규화한 입력(반·세션·대상 학년·셔틀·메모). 형식은 partner_clean_payload
    payload JSONB NOT NULL CHECK (jsonb_typeof(payload) = 'object'),
    -- 연락처: 하나 이상. 공개하지 않고 운영자 확인 연락에만 쓴다. 처리 1년 뒤 지운다(partner_purge_old_contacts)
    contact_phone TEXT CHECK (contact_phone IS NULL OR contact_phone ~ '^0[0-9]{8,10}$'),
    contact_email TEXT CHECK (contact_email IS NULL OR (char_length(contact_email) <= 120
        AND contact_email ~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$')),
    contact_instagram TEXT CHECK (contact_instagram IS NULL OR contact_instagram ~ '^[A-Za-z0-9._]{1,30}$'),
    contacts_purged_at TIMESTAMPTZ,
    submitter_role TEXT NOT NULL CHECK (submitter_role IN ('director', 'manager', 'teacher')),
    consent_version TEXT NOT NULL CHECK (char_length(consent_version) <= 20),
    consented_at TIMESTAMPTZ NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'contacted', 'published', 'rejected')),
    operator_note TEXT CHECK (char_length(operator_note) <= 1000),
    reviewed_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    reviewed_at TIMESTAMPTZ,
    published_provider_key TEXT REFERENCES providers(provider_key) ON UPDATE CASCADE ON DELETE SET NULL,
    -- 운영자가 확인 통화로 고친 뒤 실제로 반영한 값(원본 payload는 그대로 남긴다)
    published_payload JSONB,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CHECK (contacts_purged_at IS NOT NULL
        OR contact_phone IS NOT NULL OR contact_email IS NOT NULL OR contact_instagram IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS partner_submissions_status_idx ON partner_submissions (status, created_at DESC);
CREATE INDEX IF NOT EXISTS partner_submissions_submitter_idx ON partner_submissions (submitter_user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS provider_change_log (
    log_id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    provider_key TEXT,
    submission_id UUID REFERENCES partner_submissions(submission_id) ON DELETE SET NULL,
    actor_user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    action TEXT NOT NULL CHECK (action IN ('submit', 'status', 'publish', 'unpublish')),
    before JSONB,
    after JSONB,
    note TEXT CHECK (char_length(note) <= 1000),
    changed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS provider_change_log_provider_idx ON provider_change_log (provider_key, changed_at DESC);
CREATE INDEX IF NOT EXISTS provider_change_log_submission_idx ON provider_change_log (submission_id, changed_at DESC);

-- ---------------------------------------------------------------------------
-- 4. 권한과 RLS
-- ---------------------------------------------------------------------------

ALTER TABLE provider_transport ENABLE ROW LEVEL SECURITY;
ALTER TABLE provider_pickup_stops ENABLE ROW LEVEL SECURITY;
ALTER TABLE partner_submissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE provider_change_log ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE provider_transport, provider_pickup_stops, partner_submissions, provider_change_log
    FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE provider_transport, provider_pickup_stops, partner_submissions, provider_change_log TO service_role;

-- 셔틀은 반영된 값만 들어 있으므로 공개 읽기.
GRANT SELECT ON TABLE provider_transport, provider_pickup_stops TO anon, authenticated;
DROP POLICY IF EXISTS "public read provider transport" ON provider_transport;
CREATE POLICY "public read provider transport" ON provider_transport FOR SELECT TO anon, authenticated USING (TRUE);
DROP POLICY IF EXISTS "public read provider pickup stops" ON provider_pickup_stops;
CREATE POLICY "public read provider pickup stops" ON provider_pickup_stops FOR SELECT TO anon, authenticated USING (TRUE);

-- 제출·기록은 운영자만 읽는다. 쓰기는 함수만.
GRANT SELECT ON TABLE partner_submissions, provider_change_log TO authenticated;
DROP POLICY IF EXISTS "admin read partner submissions" ON partner_submissions;
CREATE POLICY "admin read partner submissions" ON partner_submissions
    FOR SELECT TO authenticated USING ((SELECT is_etl_admin()));
DROP POLICY IF EXISTS "admin read provider change log" ON provider_change_log;
CREATE POLICY "admin read provider change log" ON provider_change_log
    FOR SELECT TO authenticated USING ((SELECT is_etl_admin()));

-- ---------------------------------------------------------------------------
-- 5. 입력 검사
-- ---------------------------------------------------------------------------

-- 'HH:MM' → TIME. 06:00~22:00, 5분 단위만.
CREATE OR REPLACE FUNCTION partner_parse_time(p_value TEXT)
RETURNS TIME
LANGUAGE plpgsql
IMMUTABLE
SET search_path = public, pg_temp
AS $$
DECLARE
    v TIME;
BEGIN
    IF p_value IS NULL OR p_value !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' THEN
        RAISE EXCEPTION 'partner:bad_time' USING ERRCODE = '22023';
    END IF;
    v := p_value::TIME;
    IF v < TIME '06:00' OR v > TIME '22:00' OR EXTRACT(MINUTE FROM v)::INT % 5 <> 0 THEN
        RAISE EXCEPTION 'partner:bad_time' USING ERRCODE = '22023';
    END IF;
    RETURN v;
END;
$$;

-- 제출·반영 공통 검사. 통과하면 정규화한 payload를 돌려준다. 틀리면 'partner:<사유>' 예외.
--   {
--     "provider": {"key": "neis:J10-1234" | null, "name": "…", "address": "…", "realm": "…",
--                  "latitude": 37.3, "longitude": 127.1},      -- 좌표는 운영자 반영 때만
--     "school_id": "B000…",                                   -- 학원을 찾을 때 고른 근처 학교(선택)
--     "grade_min": 0..7, "grade_max": 0..7,                   -- 0 = 7세 이하, 7 = 중학
--     "no_grade1_class": false,                                -- "초1 반은 없어요"
--     "programs": [{"title": "…", "sessions": [{"weekday": 1, "start": "14:00", "end": "15:00"}]}],
--     "transport": {"mode": "none|walk_escort|vehicle",
--                   "stops": [{"school_id": "B000…", "weekday": 1, "time": "13:45"}]},
--     "note": "…"
--   }
CREATE OR REPLACE FUNCTION partner_clean_payload(p JSONB)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SET search_path = public, pg_temp
AS $$
DECLARE
    v_provider JSONB := COALESCE(p->'provider', '{}'::jsonb);
    v_key TEXT := NULLIF(btrim(v_provider->>'key'), '');
    v_name TEXT := btrim(COALESCE(v_provider->>'name', ''));
    v_address TEXT := NULLIF(btrim(COALESCE(v_provider->>'address', '')), '');
    v_realm TEXT := NULLIF(btrim(COALESCE(v_provider->>'realm', '')), '');
    v_lat DOUBLE PRECISION;
    v_lng DOUBLE PRECISION;
    v_school TEXT := NULLIF(btrim(COALESCE(p->>'school_id', '')), '');
    v_gmin INT;
    v_gmax INT;
    v_none BOOLEAN;
    v_programs JSONB := '[]'::jsonb;
    v_program JSONB;
    v_sessions JSONB;
    v_session JSONB;
    v_title TEXT;
    v_weekday INT;
    v_start TIME;
    v_end TIME;
    v_mode TEXT := COALESCE(p->'transport'->>'mode', '');
    v_stops JSONB := '[]'::jsonb;
    v_stop JSONB;
    v_note TEXT := NULLIF(btrim(COALESCE(p->>'note', '')), '');
BEGIN
    IF jsonb_typeof(p) <> 'object' THEN RAISE EXCEPTION 'partner:bad_payload' USING ERRCODE = '22023'; END IF;
    -- 형 변환은 본문에서 해야 아래 EXCEPTION이 잡는다
    v_lat := (v_provider->>'latitude')::DOUBLE PRECISION;
    v_lng := (v_provider->>'longitude')::DOUBLE PRECISION;
    v_gmin := (p->>'grade_min')::INT;
    v_gmax := (p->>'grade_max')::INT;
    v_none := COALESCE((p->>'no_grade1_class')::BOOLEAN, FALSE);

    IF v_key IS NOT NULL AND v_key !~ '^(neis|dojo|care|other):.+$' THEN
        RAISE EXCEPTION 'partner:bad_provider' USING ERRCODE = '22023';
    END IF;
    IF char_length(v_name) NOT BETWEEN 1 AND 80 THEN RAISE EXCEPTION 'partner:name_required' USING ERRCODE = '22023'; END IF;
    -- 목록에 없는 학원은 주소·분야가 있어야 운영자가 찾아간다
    IF v_key IS NULL AND (v_address IS NULL OR v_realm IS NULL) THEN
        RAISE EXCEPTION 'partner:new_provider_incomplete' USING ERRCODE = '22023';
    END IF;
    IF char_length(COALESCE(v_address, '')) > 160 OR char_length(COALESCE(v_realm, '')) > 40 THEN
        RAISE EXCEPTION 'partner:too_long' USING ERRCODE = '22023';
    END IF;
    IF (v_lat IS NULL) <> (v_lng IS NULL) OR (v_lat IS NOT NULL AND (v_lat NOT BETWEEN 33 AND 39 OR v_lng NOT BETWEEN 124 AND 132)) THEN
        RAISE EXCEPTION 'partner:bad_location' USING ERRCODE = '22023';
    END IF;
    IF v_school IS NOT NULL AND NOT EXISTS (SELECT 1 FROM school_master WHERE school_id = v_school) THEN
        RAISE EXCEPTION 'partner:bad_school' USING ERRCODE = '22023';
    END IF;

    IF v_gmin IS NULL OR v_gmax IS NULL OR v_gmin NOT BETWEEN 0 AND 7 OR v_gmax NOT BETWEEN 0 AND 7 OR v_gmin > v_gmax THEN
        RAISE EXCEPTION 'partner:grade_required' USING ERRCODE = '22023';
    END IF;

    IF jsonb_typeof(COALESCE(p->'programs', '[]'::jsonb)) <> 'array' OR jsonb_array_length(COALESCE(p->'programs', '[]'::jsonb)) > 10 THEN
        RAISE EXCEPTION 'partner:bad_programs' USING ERRCODE = '22023';
    END IF;
    FOR v_program IN SELECT value FROM jsonb_array_elements(COALESCE(p->'programs', '[]'::jsonb)) LOOP
        v_title := btrim(COALESCE(v_program->>'title', ''));
        IF char_length(v_title) NOT BETWEEN 2 AND 60 THEN RAISE EXCEPTION 'partner:program_title' USING ERRCODE = '22023'; END IF;
        IF jsonb_typeof(v_program->'sessions') <> 'array' OR jsonb_array_length(v_program->'sessions') NOT BETWEEN 1 AND 14 THEN
            RAISE EXCEPTION 'partner:program_sessions' USING ERRCODE = '22023';
        END IF;
        v_sessions := '[]'::jsonb;
        FOR v_session IN SELECT value FROM jsonb_array_elements(v_program->'sessions') LOOP
            v_weekday := (v_session->>'weekday')::INT;
            IF v_weekday IS NULL OR v_weekday NOT BETWEEN 1 AND 7 THEN RAISE EXCEPTION 'partner:bad_weekday' USING ERRCODE = '22023'; END IF;
            v_start := partner_parse_time(v_session->>'start');
            v_end := partner_parse_time(v_session->>'end');
            IF v_start >= v_end THEN RAISE EXCEPTION 'partner:bad_time' USING ERRCODE = '22023'; END IF;
            v_sessions := v_sessions || jsonb_build_object('weekday', v_weekday,
                'start', to_char(v_start, 'HH24:MI'), 'end', to_char(v_end, 'HH24:MI'));
        END LOOP;
        v_programs := v_programs || jsonb_build_object('title', v_title, 'sessions', v_sessions);
    END LOOP;
    -- 초1 반이 있다고 하면 반이 하나 이상, 없다고 하면 반을 받지 않는다
    IF v_none AND jsonb_array_length(v_programs) > 0 THEN RAISE EXCEPTION 'partner:bad_programs' USING ERRCODE = '22023'; END IF;
    IF NOT v_none AND jsonb_array_length(v_programs) = 0 THEN RAISE EXCEPTION 'partner:program_required' USING ERRCODE = '22023'; END IF;

    IF v_mode NOT IN ('none', 'walk_escort', 'vehicle') THEN RAISE EXCEPTION 'partner:transport_required' USING ERRCODE = '22023'; END IF;
    IF v_mode <> 'none' THEN
        IF jsonb_typeof(p->'transport'->'stops') <> 'array' OR jsonb_array_length(p->'transport'->'stops') NOT BETWEEN 1 AND 35 THEN
            RAISE EXCEPTION 'partner:stops_required' USING ERRCODE = '22023';
        END IF;
        FOR v_stop IN SELECT value FROM jsonb_array_elements(p->'transport'->'stops') LOOP
            v_weekday := (v_stop->>'weekday')::INT;
            IF v_weekday IS NULL OR v_weekday NOT BETWEEN 1 AND 7 THEN RAISE EXCEPTION 'partner:bad_weekday' USING ERRCODE = '22023'; END IF;
            IF NOT EXISTS (SELECT 1 FROM school_master WHERE school_id = v_stop->>'school_id') THEN
                RAISE EXCEPTION 'partner:bad_school' USING ERRCODE = '22023';
            END IF;
            IF v_stops @> jsonb_build_array(jsonb_build_object('school_id', v_stop->>'school_id', 'weekday', v_weekday)) THEN
                RAISE EXCEPTION 'partner:duplicate_stop' USING ERRCODE = '22023';
            END IF;
            v_stops := v_stops || jsonb_build_object('school_id', v_stop->>'school_id', 'weekday', v_weekday,
                'time', to_char(partner_parse_time(v_stop->>'time'), 'HH24:MI'));
        END LOOP;
    END IF;

    IF char_length(COALESCE(v_note, '')) > 300 THEN RAISE EXCEPTION 'partner:too_long' USING ERRCODE = '22023'; END IF;

    RETURN jsonb_strip_nulls(jsonb_build_object(
        'provider', jsonb_build_object('key', v_key, 'name', v_name, 'address', v_address, 'realm', v_realm,
            'latitude', v_lat, 'longitude', v_lng),
        'school_id', v_school,
        'grade_min', v_gmin, 'grade_max', v_gmax,
        'no_grade1_class', v_none,
        'programs', v_programs,
        'transport', jsonb_build_object('mode', v_mode, 'stops', v_stops),
        'note', v_note));
EXCEPTION
    -- 숫자·날짜 형 변환 실패만 바꾼다. 위에서 직접 던진 partner:* (22023)는 그대로 나간다
    WHEN invalid_text_representation OR numeric_value_out_of_range OR invalid_datetime_format
        OR datetime_field_overflow THEN
        RAISE EXCEPTION 'partner:bad_payload' USING ERRCODE = '22023';
END;
$$;

-- 지금 공개된 값의 스냅숏(변경 기록의 전후).
CREATE OR REPLACE FUNCTION partner_provider_snapshot(p_provider_key TEXT)
RETURNS JSONB
LANGUAGE sql
STABLE
SET search_path = public, pg_temp
AS $$
    SELECT CASE WHEN p.provider_key IS NULL THEN NULL ELSE jsonb_build_object(
        'name', p.name, 'status', p.status, 'confirmed_on', p.partner_confirmed_on,
        'programs', COALESCE((
            SELECT jsonb_agg(jsonb_build_object('title', pg.title, 'grade_min', pg.grade_min, 'grade_max', pg.grade_max,
                'sessions', COALESCE((SELECT jsonb_agg(jsonb_build_object('weekday', s.weekday,
                    'start', to_char(s.start_time, 'HH24:MI'), 'end', to_char(s.end_time, 'HH24:MI')) ORDER BY s.seq)
                    FROM provider_program_sessions s WHERE s.program_id = pg.program_id), '[]'::jsonb))
                ORDER BY pg.created_at, pg.title)
            FROM provider_programs pg WHERE pg.provider_key = p.provider_key AND pg.status = 'published'), '[]'::jsonb),
        'transport', (SELECT jsonb_build_object('mode', t.mode, 'stops', COALESCE((
                SELECT jsonb_agg(jsonb_build_object('school_id', st.school_id, 'weekday', st.weekday,
                    'time', to_char(st.pickup_time, 'HH24:MI')) ORDER BY st.school_id, st.weekday)
                FROM provider_pickup_stops st WHERE st.provider_key = t.provider_key), '[]'::jsonb))
            FROM provider_transport t WHERE t.provider_key = p.provider_key)
    ) END
    FROM (SELECT p_provider_key AS k) AS arg
    LEFT JOIN providers p ON p.provider_key = arg.k;
$$;

-- ---------------------------------------------------------------------------
-- 6. 제출 (학원, 익명 로그인)
-- ---------------------------------------------------------------------------

-- p_submission = partner_clean_payload의 입력 + "contact": {"phone", "email", "instagram", "role", "consent": true,
-- "consent_version": "2026-11-29"}. 돌려주는 값은 제출 ID.
CREATE OR REPLACE FUNCTION submit_partner_info(p_submission JSONB)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_payload JSONB;
    v_contact JSONB := COALESCE(p_submission->'contact', '{}'::jsonb);
    v_phone TEXT := NULLIF(regexp_replace(COALESCE(v_contact->>'phone', ''), '[^0-9]', '', 'g'), '');
    v_email TEXT := NULLIF(lower(btrim(COALESCE(v_contact->>'email', ''))), '');
    v_insta TEXT := NULLIF(btrim(COALESCE(v_contact->>'instagram', '')), '');
    v_role TEXT := v_contact->>'role';
    v_id UUID;
BEGIN
    IF v_uid IS NULL THEN RAISE EXCEPTION 'partner:sign_in_required' USING ERRCODE = '42501'; END IF;

    -- 인스타그램은 @아이디 또는 instagram.com/아이디 주소를 받아 아이디만 남긴다
    IF v_insta IS NOT NULL THEN
        v_insta := regexp_replace(v_insta, '^(https?://)?(www\.)?(instagram\.com/)?@?', '', 'i');
        v_insta := regexp_replace(v_insta, '[/?#].*$', '');
        IF v_insta !~ '^[A-Za-z0-9._]{1,30}$' THEN RAISE EXCEPTION 'partner:bad_instagram' USING ERRCODE = '22023'; END IF;
    END IF;
    IF v_phone IS NOT NULL AND v_phone !~ '^0[0-9]{8,10}$' THEN RAISE EXCEPTION 'partner:bad_phone' USING ERRCODE = '22023'; END IF;
    IF v_email IS NOT NULL AND (char_length(v_email) > 120 OR v_email !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$') THEN
        RAISE EXCEPTION 'partner:bad_email' USING ERRCODE = '22023';
    END IF;
    IF v_phone IS NULL AND v_email IS NULL AND v_insta IS NULL THEN RAISE EXCEPTION 'partner:contact_required' USING ERRCODE = '22023'; END IF;
    IF v_role IS NULL OR v_role NOT IN ('director', 'manager', 'teacher') THEN RAISE EXCEPTION 'partner:role_required' USING ERRCODE = '22023'; END IF;
    IF COALESCE((v_contact->>'consent')::BOOLEAN, FALSE) IS NOT TRUE OR NULLIF(v_contact->>'consent_version', '') IS NULL THEN
        RAISE EXCEPTION 'partner:consent_required' USING ERRCODE = '22023';
    END IF;

    v_payload := partner_clean_payload(p_submission - 'contact');
    -- 학원은 좌표를 넣지 않는다(운영자가 반영 때 정한다)
    v_payload := jsonb_set(v_payload, '{provider}', (v_payload->'provider') - 'latitude' - 'longitude');
    IF v_payload->'provider'->>'key' IS NOT NULL
        AND v_payload->'provider'->>'key' !~ '^(neis|dojo):' THEN
        RAISE EXCEPTION 'partner:bad_provider' USING ERRCODE = '22023';
    END IF;

    -- 도배 막기: 한 사람 하루 3건, 전체 하루 200건
    PERFORM pg_advisory_xact_lock(hashtext('submit_partner_info'));
    IF (SELECT COUNT(*) FROM partner_submissions
        WHERE submitter_user_id = v_uid AND created_at > NOW() - INTERVAL '1 day') >= 3 THEN
        RAISE EXCEPTION 'partner:rate_limited' USING ERRCODE = '54000';
    END IF;
    IF (SELECT COUNT(*) FROM partner_submissions WHERE created_at > NOW() - INTERVAL '1 day') >= 200 THEN
        RAISE EXCEPTION 'partner:busy' USING ERRCODE = '54000';
    END IF;

    INSERT INTO partner_submissions (submitter_user_id, provider_key, provider_name, payload,
        contact_phone, contact_email, contact_instagram, submitter_role, consent_version, consented_at)
    VALUES (v_uid, v_payload->'provider'->>'key', v_payload->'provider'->>'name', v_payload,
        v_phone, v_email, v_insta, v_role, left(v_contact->>'consent_version', 20), NOW())
    RETURNING submission_id INTO v_id;

    INSERT INTO provider_change_log (provider_key, submission_id, actor_user_id, action, after)
    VALUES (v_payload->'provider'->>'key', v_id, v_uid, 'submit', v_payload);
    RETURN v_id;
END;
$$;

-- ---------------------------------------------------------------------------
-- 7. 운영자 검토
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION partner_require_admin()
RETURNS VOID
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
    IF NOT is_etl_admin() THEN RAISE EXCEPTION 'partner:admin_required' USING ERRCODE = '42501'; END IF;
END;
$$;

-- 대기 → 연락함 → 반려, 메모. 반영은 partner_admin_publish만.
CREATE OR REPLACE FUNCTION partner_admin_set_status(p_submission_id UUID, p_status TEXT, p_note TEXT DEFAULT NULL)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_row partner_submissions%ROWTYPE;
BEGIN
    PERFORM partner_require_admin();
    IF p_status NOT IN ('pending', 'contacted', 'rejected') THEN RAISE EXCEPTION 'partner:bad_status' USING ERRCODE = '22023'; END IF;
    IF char_length(COALESCE(p_note, '')) > 1000 THEN RAISE EXCEPTION 'partner:too_long' USING ERRCODE = '22023'; END IF;
    SELECT * INTO v_row FROM partner_submissions WHERE submission_id = p_submission_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'partner:not_found' USING ERRCODE = 'P0002'; END IF;
    IF v_row.status = 'published' THEN RAISE EXCEPTION 'partner:already_published' USING ERRCODE = '22023'; END IF;

    UPDATE partner_submissions
    SET status = p_status, operator_note = COALESCE(p_note, operator_note),
        reviewed_by = auth.uid(), reviewed_at = NOW(), updated_at = NOW()
    WHERE submission_id = p_submission_id;

    INSERT INTO provider_change_log (provider_key, submission_id, actor_user_id, action, before, after, note)
    VALUES (v_row.provider_key, p_submission_id, auth.uid(), 'status',
        jsonb_build_object('status', v_row.status), jsonb_build_object('status', p_status), p_note);
END;
$$;

-- [반영]: 제출(또는 운영자가 고친 p_payload)을 공개 값으로 쓴다. 같은 학원의 이전 학원 제공 반은 closed로 내리고
-- (부모 일정의 연결 보존) 새 반을 연다. 셔틀은 통째로 바꾼다. 전후 스냅숏을 기록한다. 돌려주는 값은 기관 키.
CREATE OR REPLACE FUNCTION partner_admin_publish(p_submission_id UUID, p_payload JSONB DEFAULT NULL,
    p_confirmed_on DATE DEFAULT NULL, p_note TEXT DEFAULT NULL)
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_row partner_submissions%ROWTYPE;
    v_payload JSONB;
    v_key TEXT;
    v_type TEXT;
    v_on DATE := COALESCE(p_confirmed_on, (NOW() AT TIME ZONE 'Asia/Seoul')::DATE);
    v_lat DOUBLE PRECISION;
    v_lng DOUBLE PRECISION;
    v_district TEXT;
    v_before JSONB;
    v_after JSONB;
    v_program JSONB;
    v_program_id UUID;
    v_seq INT;
    v_session JSONB;
    v_targets TEXT[];
BEGIN
    PERFORM partner_require_admin();
    IF char_length(COALESCE(p_note, '')) > 1000 THEN RAISE EXCEPTION 'partner:too_long' USING ERRCODE = '22023'; END IF;
    SELECT * INTO v_row FROM partner_submissions WHERE submission_id = p_submission_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'partner:not_found' USING ERRCODE = 'P0002'; END IF;
    IF v_row.status IN ('published', 'rejected') THEN RAISE EXCEPTION 'partner:already_closed' USING ERRCODE = '22023'; END IF;
    IF v_on > (NOW() AT TIME ZONE 'Asia/Seoul')::DATE THEN RAISE EXCEPTION 'partner:bad_date' USING ERRCODE = '22023'; END IF;

    v_payload := partner_clean_payload(COALESCE(p_payload, v_row.payload));
    v_key := COALESCE(v_payload->'provider'->>'key', 'other:' || p_submission_id::TEXT);
    v_type := CASE split_part(v_key, ':', 1) WHEN 'neis' THEN 'academy' WHEN 'dojo' THEN 'dojo'
        WHEN 'care' THEN 'care_center' ELSE 'other' END;

    -- 좌표: 운영자가 넣은 값 > 학원 공개 목록(SQL 14)의 주소
    v_lat := (v_payload->'provider'->>'latitude')::DOUBLE PRECISION;
    v_lng := (v_payload->'provider'->>'longitude')::DOUBLE PRECISION;
    SELECT a.district,
           COALESCE(v_lat, a.latitude), COALESCE(v_lng, a.longitude)
    INTO v_district, v_lat, v_lng
    FROM (SELECT 1) AS one
    LEFT JOIN LATERAL (
        SELECT s.district, s.latitude, s.longitude FROM academy_address_serving s
        WHERE s.institutions @> jsonb_build_array(jsonb_build_object('key', v_key)) LIMIT 1
    ) AS a ON TRUE;

    v_before := partner_provider_snapshot(v_key);

    INSERT INTO providers (provider_key, name, provider_type, realm, region, road_address, latitude, longitude,
        status, source, partner_confirmed_on)
    VALUES (v_key, v_payload->'provider'->>'name', v_type, v_payload->'provider'->>'realm', v_district,
        v_payload->'provider'->>'address', v_lat, v_lng, 'active',
        CASE WHEN v_type = 'other' THEN 'provider_submitted' ELSE 'public_registry' END, v_on)
    ON CONFLICT (provider_key) DO UPDATE SET
        name = EXCLUDED.name,
        realm = COALESCE(EXCLUDED.realm, providers.realm),
        region = COALESCE(EXCLUDED.region, providers.region),
        road_address = COALESCE(EXCLUDED.road_address, providers.road_address),
        latitude = COALESCE(EXCLUDED.latitude, providers.latitude),
        longitude = COALESCE(EXCLUDED.longitude, providers.longitude),
        status = 'active',
        partner_confirmed_on = EXCLUDED.partner_confirmed_on,
        updated_at = NOW();

    UPDATE provider_programs SET status = 'closed', updated_at = NOW()
    WHERE provider_key = v_key AND source = 'provider_submitted' AND status = 'published';

    -- 반은 학원을 찾을 때 고른 학교와 셔틀이 가는 학교를 대상 학교로 둔다(노출 기준일 뿐)
    SELECT ARRAY(SELECT DISTINCT x FROM unnest(
        ARRAY[v_payload->>'school_id'] || ARRAY(SELECT st->>'school_id' FROM jsonb_array_elements(v_payload->'transport'->'stops') st)
    ) AS x WHERE x IS NOT NULL) INTO v_targets;

    FOR v_program IN SELECT value FROM jsonb_array_elements(v_payload->'programs') LOOP
        INSERT INTO provider_programs (provider_key, title, category, grade_min, grade_max, shuttle, term,
            source, status, last_confirmed_at)
        VALUES (v_key, v_program->>'title', 'academy', (v_payload->>'grade_min')::SMALLINT, (v_payload->>'grade_max')::SMALLINT,
            (v_payload->'transport'->>'mode') = 'vehicle', 'semester', 'provider_submitted', 'published', v_on)
        RETURNING program_id INTO v_program_id;
        v_seq := 0;
        FOR v_session IN SELECT value FROM jsonb_array_elements(v_program->'sessions') LOOP
            v_seq := v_seq + 1;
            INSERT INTO provider_program_sessions (program_id, seq, weekday, start_time, end_time)
            VALUES (v_program_id, v_seq, (v_session->>'weekday')::SMALLINT, (v_session->>'start')::TIME, (v_session->>'end')::TIME);
        END LOOP;
        INSERT INTO provider_program_school_targets (program_id, school_id)
        SELECT v_program_id, unnest(v_targets);
    END LOOP;

    DELETE FROM provider_transport WHERE provider_key = v_key;
    INSERT INTO provider_transport (provider_key, mode, source, last_confirmed_at)
    VALUES (v_key, v_payload->'transport'->>'mode', 'provider_submitted', v_on);
    INSERT INTO provider_pickup_stops (provider_key, school_id, weekday, pickup_time)
    SELECT v_key, st->>'school_id', (st->>'weekday')::SMALLINT, (st->>'time')::TIME
    FROM jsonb_array_elements(v_payload->'transport'->'stops') st;

    v_after := partner_provider_snapshot(v_key);

    UPDATE partner_submissions
    SET status = 'published', published_provider_key = v_key, published_payload = v_payload,
        operator_note = COALESCE(p_note, operator_note), reviewed_by = auth.uid(), reviewed_at = NOW(), updated_at = NOW()
    WHERE submission_id = p_submission_id;

    INSERT INTO provider_change_log (provider_key, submission_id, actor_user_id, action, before, after, note)
    VALUES (v_key, p_submission_id, auth.uid(), 'publish', v_before, v_after, p_note);
    RETURN v_key;
END;
$$;

-- 반영 내리기: 학원 제공 반을 closed, 셔틀을 지우고 확인일을 비운다(부모 화면에서 사라진다). 기록을 남긴다.
CREATE OR REPLACE FUNCTION partner_admin_unpublish(p_provider_key TEXT, p_note TEXT DEFAULT NULL)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_before JSONB;
BEGIN
    PERFORM partner_require_admin();
    IF char_length(COALESCE(p_note, '')) > 1000 THEN RAISE EXCEPTION 'partner:too_long' USING ERRCODE = '22023'; END IF;
    v_before := partner_provider_snapshot(p_provider_key);
    IF v_before IS NULL THEN RAISE EXCEPTION 'partner:not_found' USING ERRCODE = 'P0002'; END IF;
    UPDATE provider_programs SET status = 'closed', updated_at = NOW()
    WHERE provider_key = p_provider_key AND source = 'provider_submitted' AND status = 'published';
    DELETE FROM provider_transport WHERE provider_key = p_provider_key;
    UPDATE providers SET partner_confirmed_on = NULL, updated_at = NOW() WHERE provider_key = p_provider_key;
    INSERT INTO provider_change_log (provider_key, actor_user_id, action, before, after, note)
    VALUES (p_provider_key, auth.uid(), 'unpublish', v_before, partner_provider_snapshot(p_provider_key), p_note);
END;
$$;

-- 처리(반영·반려) 1년 뒤 연락처를 지운다. 서비스 키로 월간 작업이 부른다(개인정보 처리방침 초안과 같은 기간).
CREATE OR REPLACE FUNCTION partner_purge_old_contacts()
RETURNS INTEGER
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
    WITH purged AS (
        UPDATE partner_submissions
        SET contact_phone = NULL, contact_email = NULL, contact_instagram = NULL,
            contacts_purged_at = NOW(), updated_at = NOW()
        WHERE contacts_purged_at IS NULL AND status IN ('published', 'rejected')
          AND reviewed_at < NOW() - INTERVAL '1 year'
        RETURNING 1
    )
    SELECT COUNT(*)::INTEGER FROM purged;
$$;

-- ---------------------------------------------------------------------------
-- 8. 부모 화면 읽기
-- ---------------------------------------------------------------------------

-- 학교 기준으로 반영된 학원: 학교에서 p_radius_m 안이거나, 셔틀이 이 학교에 오거나, 반의 대상 학교가 이 학교.
-- 화면은 주변 기관 목록(nearby_academy_addresses_for_school)과 키로 합치고, 목록에 없는 학원(other:)은 덧붙인다.
CREATE OR REPLACE FUNCTION partner_profiles_near_school(p_school_id TEXT, p_radius_m INTEGER DEFAULT 800)
RETURNS TABLE (
    provider_key TEXT,
    name TEXT,
    provider_type TEXT,
    realm TEXT,
    distance_m INTEGER,
    confirmed_on DATE,
    serves_school BOOLEAN,
    grade_min SMALLINT,
    grade_max SMALLINT,
    programs JSONB,
    transport JSONB
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
    WITH school AS (
        SELECT latitude, longitude FROM school_master WHERE school_id = p_school_id
    ),
    candidates AS (
        SELECT p.*,
            CASE WHEN p.latitude IS NULL OR s.latitude IS NULL THEN NULL ELSE
                (2 * 6371000 * asin(sqrt(
                    power(sin(radians(p.latitude - s.latitude) / 2), 2)
                    + cos(radians(s.latitude)) * cos(radians(p.latitude)) * power(sin(radians(p.longitude - s.longitude) / 2), 2)
                )))::INTEGER END AS dist,
            EXISTS (SELECT 1 FROM provider_pickup_stops st WHERE st.provider_key = p.provider_key AND st.school_id = p_school_id) AS serves
        FROM providers p CROSS JOIN school s
        WHERE p.status = 'active' AND p.partner_confirmed_on IS NOT NULL
    )
    SELECT c.provider_key, c.name, c.provider_type, c.realm, c.dist, c.partner_confirmed_on, c.serves,
        (SELECT MIN(pg.grade_min) FROM provider_programs pg WHERE pg.provider_key = c.provider_key AND pg.status = 'published'),
        (SELECT MAX(pg.grade_max) FROM provider_programs pg WHERE pg.provider_key = c.provider_key AND pg.status = 'published'),
        COALESCE((
            SELECT jsonb_agg(jsonb_build_object('program_id', pg.program_id, 'title', pg.title,
                'grade_min', pg.grade_min, 'grade_max', pg.grade_max, 'confirmed_on', pg.last_confirmed_at,
                'sessions', COALESCE((SELECT jsonb_agg(jsonb_build_object('weekday', ss.weekday,
                    'start', to_char(ss.start_time, 'HH24:MI'), 'end', to_char(ss.end_time, 'HH24:MI')) ORDER BY ss.weekday, ss.start_time)
                    FROM provider_program_sessions ss WHERE ss.program_id = pg.program_id), '[]'::jsonb))
                ORDER BY pg.created_at, pg.title)
            FROM provider_programs pg
            WHERE pg.provider_key = c.provider_key AND pg.status = 'published' AND pg.source = 'provider_submitted'), '[]'::jsonb),
        (SELECT jsonb_build_object('mode', t.mode, 'confirmed_on', t.last_confirmed_at, 'stops', COALESCE((
                SELECT jsonb_agg(jsonb_build_object('school_id', st.school_id, 'school_name', sm.school_name,
                    'weekday', st.weekday, 'time', to_char(st.pickup_time, 'HH24:MI')) ORDER BY st.school_id = p_school_id DESC, sm.school_name, st.weekday)
                FROM provider_pickup_stops st JOIN school_master sm ON sm.school_id = st.school_id
                WHERE st.provider_key = t.provider_key), '[]'::jsonb))
            FROM provider_transport t WHERE t.provider_key = c.provider_key)
    FROM candidates c
    WHERE c.serves OR (c.dist IS NOT NULL AND c.dist <= LEAST(GREATEST(p_radius_m, 100), 3000))
       OR EXISTS (SELECT 1 FROM provider_programs pg JOIN provider_program_school_targets tg ON tg.program_id = pg.program_id
                  WHERE pg.provider_key = c.provider_key AND pg.status = 'published' AND tg.school_id = p_school_id)
    ORDER BY c.serves DESC, c.dist NULLS LAST, c.name
    LIMIT 100;
$$;

-- ---------------------------------------------------------------------------
-- 9. 함수 권한
-- ---------------------------------------------------------------------------

REVOKE ALL ON FUNCTION partner_parse_time(TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION partner_clean_payload(JSONB) FROM PUBLIC;
REVOKE ALL ON FUNCTION partner_provider_snapshot(TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION submit_partner_info(JSONB) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION partner_require_admin() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION partner_admin_set_status(UUID, TEXT, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION partner_admin_publish(UUID, JSONB, DATE, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION partner_admin_unpublish(TEXT, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION partner_purge_old_contacts() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION partner_profiles_near_school(TEXT, INTEGER) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION partner_parse_time(TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION partner_clean_payload(JSONB) TO service_role;
GRANT EXECUTE ON FUNCTION partner_provider_snapshot(TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION submit_partner_info(JSONB) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION partner_require_admin() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION partner_admin_set_status(UUID, TEXT, TEXT) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION partner_admin_publish(UUID, JSONB, DATE, TEXT) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION partner_admin_unpublish(TEXT, TEXT) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION partner_purge_old_contacts() TO service_role;
GRANT EXECUTE ON FUNCTION partner_profiles_near_school(TEXT, INTEGER) TO anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 10. 연락처 1년 보관(처리방침 8항) — 매월 1일 04:30 KST
-- ---------------------------------------------------------------------------

-- pg_cron은 SQL 36(frontyard-retention, 매월 1일 04:00 KST)이 운영에 켜 두었다. 확장이 없는 곳(로컬 검사)은 건너뛴다.
-- 같은 이름으로 다시 부르면 일정만 바뀐다. 확인: select * from cron.job where jobname = 'partner-contact-retention';
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
        PERFORM cron.schedule('partner-contact-retention', '30 19 1 * *', 'SELECT public.partner_purge_old_contacts()');
    END IF;
END;
$$;

COMMIT;
