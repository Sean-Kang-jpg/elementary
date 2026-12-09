-- 49: 희망 시간 알리기(강비서 #63 C1, 2026-12-09 대표님 승인) — 초안 · 운영 미적용
--
-- 부모가 우리집 일정의 빈 시간이나 학교 주변 기관 목록에서 학원 1~3곳을 골라 '이 요일·시간에 다니고 싶다'를
-- 버튼 선택만으로 보낸다. 시간표 본문은 계속 기기 안에 두고(A2), 보낸 희망 시간만 여기 저장한다.
-- 학원에는 아직 보여 주지 않는다(학원 직접 연락 보류). 운영자가 /admin/demand에서 3명 미만 칸을 숨긴 집계만 본다.
--
--   demand_pilot_schools   노출 학교(광교·상현역, 성복역 권역). 화면 목록 src/utils/demand/pilot.ts와 같아야 한다(단위 검사)
--   demand_requests        한 가족(익명 계정) × 학원 × 과목 한 행. 다시 보내면 갱신
--   demand_request_slots   그 행의 요일·시각(평일, 30분 단위)
--
-- 자유 입력 칸이 없다: 학원은 공개 학원 자료(academy_address_serving)의 기관 키로만, 나머지는 정해진 값으로만 받는다.
-- 학원은 학교에서 멀어도 받는다(셔틀이 멀리까지 다닌다, 2026-12-09 대표님). 받는 범위는 시범 학교가 있는 수원시·용인시의
-- 공개 학원 자료(demand_provider_in_scope)이고, 부모는 주변 목록 밖의 학원을 이름으로 찾는다(search_demand_providers).
-- 학교에서 학원까지 직선거리(distance_m)는 운영자 집계의 거리 구간으로만 쓴다.
-- 이름·연락처·주소를 받을 길이 없다. 식별은 Supabase 익명 로그인(lib/voter.ts ensureVoter, Turnstile)뿐이다.
--
-- 제한: 한 번에 학원 3곳, 한 사람 하루 5번, 전체 하루 500행. 같은 사람·학원·과목은 한 행(다시 보내면 갱신).
-- 한 사람이 하루에 학원 7곳 이상을 고르면 그날 행을 'flagged'로 돌려 집계에서 뺀다.
-- 보관: 마지막 갱신 1년 뒤 삭제, 취소한 행은 30일 뒤 삭제(처리방침 9항). 익명 계정이 지워지면(SQL 36) 함께 지운다.
--
-- 선행: 12(is_etl_admin), 14(academy_address_serving), 36(pg_cron, 익명 계정 1년 정리). SQL 33·45에 의존하지 않는다.
-- 되돌리기: sql/49_rollback_demand_requests.sql
-- 로컬 검사: sql/tests/supabase_stub.sql → 49 → sql/tests/49_demand_requests_test.sql

BEGIN;

-- ---------------------------------------------------------------------------
-- 1. 테이블
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS demand_pilot_schools (
    school_id TEXT PRIMARY KEY REFERENCES school_master(school_id) ON UPDATE CASCADE ON DELETE CASCADE,
    region TEXT NOT NULL CHECK (region IN ('gwanggyo_sanghyeon', 'seongbok')),
    added_on DATE NOT NULL DEFAULT CURRENT_DATE
);

-- 근거: docs/product/DEMAND_REQUEST_PLAN.md 2절(역 좌표에서의 거리·광교 학원 조사 상가 위치, 사립 제외)
INSERT INTO demand_pilot_schools (school_id, region)
SELECT v.school_id, v.region
FROM (VALUES
    ('B000003937', 'gwanggyo_sanghyeon'),  -- 새빛초 (상현역 0.3km)
    ('B000003618', 'gwanggyo_sanghyeon'),  -- 이의초 (상현역 0.8km)
    ('B000003980', 'gwanggyo_sanghyeon'),  -- 서원초 (상현역 1.1km)
    ('B000003683', 'gwanggyo_sanghyeon'),  -- 산의초 (광교중앙역 0.5km)
    ('B000024045', 'gwanggyo_sanghyeon'),  -- 신풍초 (광교중앙역 0.3km)
    ('B000025978', 'gwanggyo_sanghyeon'),  -- 광교호수초 (광교중앙역 1.2km)
    ('B000003979', 'seongbok'),            -- 용인심곡초 (성복역 0.5km)
    ('B000025542', 'seongbok')             -- 매봉초 (성복역 0.8km)
) AS v(school_id, region)
WHERE EXISTS (SELECT 1 FROM school_master s WHERE s.school_id = v.school_id)
ON CONFLICT (school_id) DO UPDATE SET region = EXCLUDED.region;

CREATE TABLE IF NOT EXISTS demand_requests (
    request_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    -- 익명 계정. 계정이 지워지면(SQL 36) 그 사람의 희망 시간도 지운다.
    requester_user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    -- 같은 번에 보낸 행끼리 같은 값. 하루 5번 제한을 센다.
    batch_id UUID NOT NULL,
    -- 공개 학원 자료의 기관 키. providers(SQL 33)에 FK를 걸지 않는다: 대부분 학원은 serving JSON에만 있다
    provider_key TEXT NOT NULL CHECK (provider_key ~ '^(neis|dojo):.+$'),
    -- 운영자 화면 표시용. 보낼 때 공개 학원 자료에서 복사한다(부모가 적지 않는다)
    provider_name TEXT NOT NULL CHECK (char_length(provider_name) BETWEEN 1 AND 120),
    -- 학교에서 학원 주소까지 직선거리(m). 거절에 쓰지 않고 운영자 집계의 거리 구간으로만 쓴다
    distance_m INTEGER CHECK (distance_m IS NULL OR distance_m >= 0),
    school_id TEXT NOT NULL REFERENCES demand_pilot_schools(school_id) ON UPDATE CASCADE ON DELETE CASCADE,
    grade SMALLINT NOT NULL CHECK (grade BETWEEN 0 AND 6),  -- 0 = 입학 전(7세)
    -- 공개 학원 자료의 과목 분류(etl/academy_subjects.py · src/utils/academyCategories.ts)와 같은 키
    subject TEXT NOT NULL CHECK (subject IN ('english', 'math', 'writing', 'science', 'coding',
        'study', 'language', 'arts', 'sports', 'other')),
    transport_need TEXT NOT NULL CHECK (transport_need IN ('shuttle', 'school_pickup', 'guardian', 'any')),
    start_when TEXT NOT NULL CHECK (start_when IN ('now', 'next_month', 'next_march', 'undecided')),
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'withdrawn', 'flagged')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    withdrawn_at TIMESTAMPTZ
);
-- 같은 사람·학원·과목은 살아 있는 행 하나(다시 보내면 갱신)
CREATE UNIQUE INDEX IF NOT EXISTS demand_requests_one_active
    ON demand_requests (requester_user_id, provider_key, subject) WHERE status = 'active';
CREATE INDEX IF NOT EXISTS demand_requests_requester_idx ON demand_requests (requester_user_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS demand_requests_school_idx ON demand_requests (school_id, status, updated_at DESC);
CREATE INDEX IF NOT EXISTS demand_requests_updated_idx ON demand_requests (updated_at);

CREATE TABLE IF NOT EXISTS demand_request_slots (
    request_id UUID NOT NULL REFERENCES demand_requests(request_id) ON DELETE CASCADE,
    weekday SMALLINT NOT NULL CHECK (weekday BETWEEN 1 AND 5),
    start_time TIME NOT NULL CHECK (start_time BETWEEN TIME '12:00' AND TIME '20:30'),
    end_time TIME NOT NULL CHECK (end_time <= TIME '21:00'),
    CHECK (end_time - start_time BETWEEN INTERVAL '30 minutes' AND INTERVAL '4 hours'),
    PRIMARY KEY (request_id, weekday)
);

-- 운영자 알림(2026-12-09 대표님): 새 희망 시간이 들어올 때와 한 학원의 익명 계정 수가 처음 3명에 닿을 때.
-- 학원에 보내는 경로는 없다. 알림에는 권역·학원 수(새 희망 시간)나 학원 이름(3명 도달)만 남기고 학교·학년·시간은 남기지 않는다.
-- /admin/demand가 읽고 '확인함'으로 표시한다. 바깥 채널(메일·메신저)로 밀어 보낼 때는 demand_take_alerts()가 아직 안 보낸 것을 넘긴다.
CREATE TABLE IF NOT EXISTS demand_alerts (
    alert_id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    kind TEXT NOT NULL CHECK (kind IN ('new', 'threshold')),
    region TEXT NOT NULL CHECK (region IN ('gwanggyo_sanghyeon', 'seongbok')),
    providers SMALLINT CHECK (providers IS NULL OR providers BETWEEN 1 AND 3),
    provider_key TEXT,
    provider_name TEXT CHECK (provider_name IS NULL OR char_length(provider_name) <= 120),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    seen_at TIMESTAMPTZ,
    delivered_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS demand_alerts_created_idx ON demand_alerts (created_at DESC);

-- 학원마다 3명에 처음 닿은 때(한 번만 알린다)
CREATE TABLE IF NOT EXISTS demand_threshold_hits (
    provider_key TEXT PRIMARY KEY,
    reached_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ---------------------------------------------------------------------------
-- 2. 권한과 RLS — 브라우저는 표를 직접 읽거나 쓰지 못한다. 함수만.
-- ---------------------------------------------------------------------------

ALTER TABLE demand_pilot_schools ENABLE ROW LEVEL SECURITY;
ALTER TABLE demand_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE demand_request_slots ENABLE ROW LEVEL SECURITY;
ALTER TABLE demand_alerts ENABLE ROW LEVEL SECURITY;
ALTER TABLE demand_threshold_hits ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE demand_pilot_schools, demand_requests, demand_request_slots, demand_alerts, demand_threshold_hits
    FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE demand_pilot_schools, demand_requests, demand_request_slots, demand_alerts, demand_threshold_hits TO service_role;

-- ---------------------------------------------------------------------------
-- 3. 보내기
-- ---------------------------------------------------------------------------

-- 희망 시간을 받는 학원 자료의 범위: 시범 학교가 있는 수원시·용인시(academy_address_serving_region_idx를 탄다).
-- 시범 지역을 넓히면 여기와 src/utils/demand/pilot.ts의 DEMAND_PROVIDER_DISTRICTS를 함께 고친다(단위 검사).
CREATE OR REPLACE FUNCTION demand_provider_in_scope(p_region TEXT, p_district TEXT)
RETURNS BOOLEAN
LANGUAGE sql
IMMUTABLE
AS $$ SELECT p_region = '경기도' AND p_district IN ('수원시', '용인시') $$;

-- 두 좌표의 직선거리(m)
CREATE OR REPLACE FUNCTION demand_distance_m(p_lat1 DOUBLE PRECISION, p_lng1 DOUBLE PRECISION, p_lat2 DOUBLE PRECISION, p_lng2 DOUBLE PRECISION)
RETURNS INTEGER
LANGUAGE sql
IMMUTABLE
AS $$
    SELECT (2 * 6371000 * asin(sqrt(power(sin(radians(p_lat2 - p_lat1) / 2), 2)
        + cos(radians(p_lat1)) * cos(radians(p_lat2)) * power(sin(radians(p_lng2 - p_lng1) / 2), 2))))::INTEGER
$$;

-- 'HH:MM' → TIME. 30분 단위만.
CREATE OR REPLACE FUNCTION demand_parse_time(p_value TEXT)
RETURNS TIME
LANGUAGE plpgsql
IMMUTABLE
SET search_path = public, pg_temp
AS $$
BEGIN
    IF p_value IS NULL OR p_value !~ '^([01][0-9]|2[0-3]):(00|30)$' THEN
        RAISE EXCEPTION 'demand:bad_time' USING ERRCODE = '22023';
    END IF;
    RETURN p_value::TIME;
END;
$$;

--   {
--     "school_id": "B000…",                 -- demand_pilot_schools에 있어야 한다
--     "providers": ["neis:J10-1", …],       -- 1~3곳, 수원·용인 공개 학원 자료에 있는 키(거리 제한 없음)
--     "subject": "english", "grade": 1,
--     "transport_need": "shuttle", "start_when": "next_march",
--     "slots": [{"weekday": 1, "start": "14:00", "end": "15:30"}, …]   -- 평일 1~5개, 요일 중복 없음
--   }
-- 돌려주는 값: {"batch_id": "…", "requests": [{"request_id", "provider_key", "provider_name"}]}
CREATE OR REPLACE FUNCTION submit_demand_request(p_request JSONB)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_school TEXT := p_request->>'school_id';
    v_subject TEXT := p_request->>'subject';
    v_transport TEXT := p_request->>'transport_need';
    v_start_when TEXT := p_request->>'start_when';
    v_grade INT;
    v_lat DOUBLE PRECISION;
    v_lng DOUBLE PRECISION;
    v_keys TEXT[];
    v_key TEXT;
    v_name TEXT;
    v_distance INTEGER;
    v_region TEXT;
    v_slot JSONB;
    v_slots JSONB := '[]'::jsonb;
    v_weekday INT;
    v_start TIME;
    v_end TIME;
    v_batch UUID := gen_random_uuid();
    v_id UUID;
    v_out JSONB := '[]'::jsonb;
BEGIN
    IF v_uid IS NULL THEN RAISE EXCEPTION 'demand:sign_in_required' USING ERRCODE = '42501'; END IF;
    IF jsonb_typeof(p_request) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'demand:bad_payload' USING ERRCODE = '22023'; END IF;

    SELECT s.latitude, s.longitude, p.region INTO v_lat, v_lng, v_region
    FROM demand_pilot_schools p JOIN school_master s ON s.school_id = p.school_id
    WHERE p.school_id = v_school;
    IF NOT FOUND OR v_lat IS NULL THEN RAISE EXCEPTION 'demand:school_not_open' USING ERRCODE = '22023'; END IF;

    BEGIN
        v_grade := (p_request->>'grade')::INT;
    EXCEPTION WHEN OTHERS THEN
        RAISE EXCEPTION 'demand:bad_payload' USING ERRCODE = '22023';
    END;
    IF v_grade IS NULL OR v_grade NOT BETWEEN 0 AND 6 THEN RAISE EXCEPTION 'demand:bad_grade' USING ERRCODE = '22023'; END IF;
    IF v_subject IS NULL OR v_subject NOT IN ('english', 'math', 'writing', 'science', 'coding', 'study', 'language', 'arts', 'sports', 'other') THEN
        RAISE EXCEPTION 'demand:bad_subject' USING ERRCODE = '22023';
    END IF;
    IF v_transport IS NULL OR v_transport NOT IN ('shuttle', 'school_pickup', 'guardian', 'any') THEN
        RAISE EXCEPTION 'demand:bad_transport' USING ERRCODE = '22023';
    END IF;
    IF v_start_when IS NULL OR v_start_when NOT IN ('now', 'next_month', 'next_march', 'undecided') THEN
        RAISE EXCEPTION 'demand:bad_start' USING ERRCODE = '22023';
    END IF;

    -- 학원 1~3곳, 중복 없이
    IF jsonb_typeof(p_request->'providers') IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'demand:bad_providers' USING ERRCODE = '22023'; END IF;
    SELECT array_agg(DISTINCT value) INTO v_keys FROM jsonb_array_elements_text(p_request->'providers');
    IF v_keys IS NULL OR cardinality(v_keys) NOT BETWEEN 1 AND 3
        OR cardinality(v_keys) <> jsonb_array_length(p_request->'providers') THEN
        RAISE EXCEPTION 'demand:bad_providers' USING ERRCODE = '22023';
    END IF;

    -- 시간: 평일 1~5개, 요일마다 하나, 30분 단위, 12:00~21:00, 30분~4시간
    IF jsonb_typeof(p_request->'slots') IS DISTINCT FROM 'array' OR jsonb_array_length(p_request->'slots') NOT BETWEEN 1 AND 5 THEN
        RAISE EXCEPTION 'demand:bad_slots' USING ERRCODE = '22023';
    END IF;
    FOR v_slot IN SELECT value FROM jsonb_array_elements(p_request->'slots') LOOP
        BEGIN
            v_weekday := (v_slot->>'weekday')::INT;
        EXCEPTION WHEN OTHERS THEN
            RAISE EXCEPTION 'demand:bad_slots' USING ERRCODE = '22023';
        END;
        IF v_weekday IS NULL OR v_weekday NOT BETWEEN 1 AND 5 THEN RAISE EXCEPTION 'demand:bad_slots' USING ERRCODE = '22023'; END IF;
        v_start := demand_parse_time(v_slot->>'start');
        v_end := demand_parse_time(v_slot->>'end');
        IF v_start < TIME '12:00' OR v_start > TIME '20:30' OR v_end > TIME '21:00'
            OR v_end - v_start NOT BETWEEN INTERVAL '30 minutes' AND INTERVAL '4 hours' THEN
            RAISE EXCEPTION 'demand:bad_time' USING ERRCODE = '22023';
        END IF;
        IF v_slots @> jsonb_build_array(jsonb_build_object('weekday', v_weekday)) THEN
            RAISE EXCEPTION 'demand:bad_slots' USING ERRCODE = '22023';
        END IF;
        v_slots := v_slots || jsonb_build_object('weekday', v_weekday, 'start', v_start, 'end', v_end);
    END LOOP;

    -- 도배 막기: 한 사람 하루 5번, 전체 하루 500행
    PERFORM pg_advisory_xact_lock(hashtext('submit_demand_request'));
    IF (SELECT COUNT(DISTINCT batch_id) FROM demand_requests
        WHERE requester_user_id = v_uid AND updated_at > NOW() - INTERVAL '1 day') >= 5 THEN
        RAISE EXCEPTION 'demand:rate_limited' USING ERRCODE = '54000';
    END IF;
    IF (SELECT COUNT(*) FROM demand_requests WHERE updated_at > NOW() - INTERVAL '1 day') >= 500 THEN
        RAISE EXCEPTION 'demand:busy' USING ERRCODE = '54000';
    END IF;

    FOREACH v_key IN ARRAY v_keys LOOP
        IF v_key !~ '^(neis|dojo):.+$' THEN RAISE EXCEPTION 'demand:bad_providers' USING ERRCODE = '22023'; END IF;
        -- 수원·용인 공개 학원 자료에 있는 기관만. 거리로 거절하지 않는다(셔틀). 여러 주소면 학교에서 가까운 곳
        v_name := NULL;
        SELECT inst->>'name', demand_distance_m(v_lat, v_lng, a.latitude, a.longitude) INTO v_name, v_distance
        FROM academy_address_serving a
        CROSS JOIN LATERAL jsonb_array_elements(a.institutions) inst
        WHERE demand_provider_in_scope(a.region, a.district)
          AND a.institutions @> jsonb_build_array(jsonb_build_object('key', v_key))
          AND inst->>'key' = v_key
        ORDER BY 2
        LIMIT 1;
        IF v_name IS NULL OR btrim(v_name) = '' THEN RAISE EXCEPTION 'demand:provider_unknown' USING ERRCODE = '22023'; END IF;

        INSERT INTO demand_requests AS d (requester_user_id, batch_id, provider_key, provider_name, distance_m, school_id,
            grade, subject, transport_need, start_when)
        VALUES (v_uid, v_batch, v_key, left(btrim(v_name), 120), v_distance, v_school, v_grade, v_subject, v_transport, v_start_when)
        ON CONFLICT (requester_user_id, provider_key, subject) WHERE status = 'active'
        DO UPDATE SET batch_id = EXCLUDED.batch_id, provider_name = EXCLUDED.provider_name, distance_m = EXCLUDED.distance_m,
            school_id = EXCLUDED.school_id,
            grade = EXCLUDED.grade, transport_need = EXCLUDED.transport_need, start_when = EXCLUDED.start_when,
            updated_at = NOW()
        RETURNING d.request_id INTO v_id;

        DELETE FROM demand_request_slots WHERE request_id = v_id;
        INSERT INTO demand_request_slots (request_id, weekday, start_time, end_time)
        SELECT v_id, (s->>'weekday')::SMALLINT, (s->>'start')::TIME, (s->>'end')::TIME
        FROM jsonb_array_elements(v_slots) s;

        v_out := v_out || jsonb_build_object('request_id', v_id, 'provider_key', v_key, 'provider_name', left(btrim(v_name), 120));
    END LOOP;

    -- 하루에 학원 7곳 이상을 고른 사람의 그날 행은 집계에서 뺀다(알림도 보내지 않는다)
    IF (SELECT COUNT(DISTINCT provider_key) FROM demand_requests
        WHERE requester_user_id = v_uid AND status IN ('active', 'flagged') AND updated_at > NOW() - INTERVAL '1 day') > 6 THEN
        UPDATE demand_requests SET status = 'flagged'
        WHERE requester_user_id = v_uid AND status = 'active' AND updated_at > NOW() - INTERVAL '1 day';
    ELSE
        -- 운영자 알림: 새 희망 시간(권역·학원 수만), 그리고 학원마다 익명 계정 3명에 처음 닿을 때
        INSERT INTO demand_alerts (kind, region, providers) VALUES ('new', v_region, cardinality(v_keys));
        FOREACH v_key IN ARRAY v_keys LOOP
            IF NOT EXISTS (SELECT 1 FROM demand_threshold_hits h WHERE h.provider_key = v_key)
                AND (SELECT COUNT(DISTINCT requester_user_id) FROM demand_requests
                     WHERE provider_key = v_key AND status = 'active') >= 3 THEN
                INSERT INTO demand_threshold_hits (provider_key) VALUES (v_key);
                INSERT INTO demand_alerts (kind, region, provider_key, provider_name)
                SELECT 'threshold', v_region, v_key, MAX(provider_name) FROM demand_requests WHERE provider_key = v_key;
            END IF;
        END LOOP;
    END IF;

    RETURN jsonb_build_object('batch_id', v_batch, 'requests', v_out);
END;
$$;

-- 본인이 보낸 행 취소. 취소한 수를 돌려준다.
CREATE OR REPLACE FUNCTION withdraw_demand_request(p_request_ids UUID[])
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_count INTEGER;
BEGIN
    IF v_uid IS NULL THEN RAISE EXCEPTION 'demand:sign_in_required' USING ERRCODE = '42501'; END IF;
    IF p_request_ids IS NULL OR cardinality(p_request_ids) NOT BETWEEN 1 AND 20 THEN
        RAISE EXCEPTION 'demand:bad_payload' USING ERRCODE = '22023';
    END IF;
    UPDATE demand_requests SET status = 'withdrawn', withdrawn_at = NOW(), updated_at = NOW()
    WHERE request_id = ANY(p_request_ids) AND requester_user_id = v_uid AND status IN ('active', 'flagged');
    GET DIAGNOSTICS v_count = ROW_COUNT;
    RETURN v_count;
END;
$$;

-- 학원 이름으로 찾기(주변 목록 밖의 학원). 시범 학교에서만, 수원·용인 공개 학원 자료에서 이름에 검색어가 든 기관 최대 20곳.
-- 이름이 검색어로 시작하는 곳, 학교에서 가까운 곳 순. 보내기 전에도 쓰므로 anon도 부른다(공개 자료라 새로 드러나는 것이 없다).
CREATE OR REPLACE FUNCTION search_demand_providers(p_query TEXT, p_school_id TEXT)
RETURNS TABLE (provider_key TEXT, name TEXT, provider_type TEXT, district TEXT, distance_m INTEGER, subjects JSONB)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
    WITH q AS (
        SELECT btrim(p_query) AS text,
            '%' || replace(replace(replace(btrim(p_query), '\', '\\'), '%', '\%'), '_', '\_') || '%' AS pattern
    ),
    school AS (
        SELECT s.latitude, s.longitude FROM demand_pilot_schools p JOIN school_master s ON s.school_id = p.school_id
        WHERE p.school_id = p_school_id
    ),
    hits AS (
        SELECT DISTINCT ON (inst->>'key') inst->>'key' AS provider_key, inst->>'name' AS name, inst->>'type' AS provider_type,
            a.district, demand_distance_m(school.latitude, school.longitude, a.latitude, a.longitude) AS distance_m,
            COALESCE(inst->'subjects', '[]'::jsonb) AS subjects,
            (inst->>'name') ILIKE (SELECT text FROM q) || '%' AS prefix
        FROM school, q, academy_address_serving a
        CROSS JOIN LATERAL jsonb_array_elements(a.institutions) inst
        WHERE char_length(q.text) BETWEEN 2 AND 30
          AND demand_provider_in_scope(a.region, a.district)
          AND (inst->>'key') ~ '^(neis|dojo):.+$'
          AND (inst->>'name') ILIKE q.pattern
        ORDER BY inst->>'key', distance_m
    )
    SELECT provider_key, name, provider_type, district, distance_m, subjects
    FROM hits ORDER BY prefix DESC, distance_m, name
    LIMIT 20;
$$;

-- 본인이 이 학교로 보낸 살아 있는 희망 시간(기기를 바꾸지 않았다면 같은 익명 계정). 화면이 '알린 학원'을 다시 그린다.
CREATE OR REPLACE FUNCTION my_demand_requests(p_school_id TEXT)
RETURNS JSONB
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
        'request_id', d.request_id, 'provider_key', d.provider_key, 'provider_name', d.provider_name,
        'subject', d.subject, 'grade', d.grade, 'transport_need', d.transport_need, 'start_when', d.start_when,
        'updated_at', d.updated_at,
        'distance_m', d.distance_m,
        'slots', (SELECT jsonb_agg(jsonb_build_object('weekday', s.weekday,
            'start', to_char(s.start_time, 'HH24:MI'), 'end', to_char(s.end_time, 'HH24:MI')) ORDER BY s.weekday)
            FROM demand_request_slots s WHERE s.request_id = d.request_id)
    ) ORDER BY d.updated_at DESC), '[]'::jsonb)
    FROM demand_requests d
    WHERE d.requester_user_id = auth.uid() AND d.school_id = p_school_id AND d.status IN ('active', 'flagged');
$$;

-- ---------------------------------------------------------------------------
-- 4. 운영자 집계 — 3명 미만은 숫자를 내보내지 않는다(NULL)
-- ---------------------------------------------------------------------------

-- 셀 값: 0은 0, 1~2명은 NULL(화면 '3명 미만'), 3명 이상은 그대로.
CREATE OR REPLACE FUNCTION demand_k(p_count BIGINT)
RETURNS INTEGER
LANGUAGE sql
IMMUTABLE
AS $$ SELECT CASE WHEN p_count = 0 THEN 0 WHEN p_count < 3 THEN NULL ELSE p_count::INTEGER END $$;

-- p_region: 'gwanggyo_sanghyeon' | 'seongbok' | 'all'. p_days: 최근 며칠(1~400).
-- 수는 모두 '서로 다른 익명 계정 수'다(사람 수가 아니다). 'flagged'·'withdrawn'은 빼고 센다.
-- 시간 칸은 요일 × 정시 한 시간(12~20시)과 겹치는 희망 시간이다.
CREATE OR REPLACE FUNCTION demand_admin_report(p_region TEXT DEFAULT 'all', p_days INTEGER DEFAULT 30)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_result JSONB;
BEGIN
    IF NOT is_etl_admin() THEN RAISE EXCEPTION 'demand:admin_required' USING ERRCODE = '42501'; END IF;
    IF p_region IS NULL OR p_region NOT IN ('all', 'gwanggyo_sanghyeon', 'seongbok') THEN
        RAISE EXCEPTION 'demand:bad_region' USING ERRCODE = '22023';
    END IF;
    IF p_days IS NULL OR p_days NOT BETWEEN 1 AND 400 THEN RAISE EXCEPTION 'demand:bad_payload' USING ERRCODE = '22023'; END IF;

    WITH base AS (
        SELECT d.* FROM demand_requests d JOIN demand_pilot_schools p ON p.school_id = d.school_id
        WHERE d.status = 'active' AND d.updated_at > NOW() - make_interval(days => p_days)
          AND (p_region = 'all' OR p.region = p_region)
    ),
    hours AS (SELECT generate_series(12, 20) AS hour),
    hour_hits AS (
        SELECT b.request_id, b.requester_user_id, b.provider_key, s.weekday, h.hour
        FROM base b JOIN demand_request_slots s ON s.request_id = b.request_id
        JOIN hours h ON s.start_time < make_time(h.hour + 1, 0, 0) AND s.end_time > make_time(h.hour, 0, 0)
    ),
    dims AS (
        SELECT request_id, requester_user_id, provider_key, 'subject' AS dim, subject AS value FROM base
        UNION ALL SELECT request_id, requester_user_id, provider_key, 'grade', grade::TEXT FROM base
        UNION ALL SELECT request_id, requester_user_id, provider_key, 'transport_need', transport_need FROM base
        UNION ALL SELECT request_id, requester_user_id, provider_key, 'start_when', start_when FROM base
        -- 학교에서 학원까지 거리 구간(셔틀 수요를 보려고). 거리를 모르면 빠진다
        UNION ALL SELECT request_id, requester_user_id, provider_key, 'distance',
            CASE WHEN distance_m < 1000 THEN 'under_1km' WHEN distance_m < 3000 THEN '1_3km' ELSE 'over_3km' END
            FROM base WHERE distance_m IS NOT NULL
    ),
    provider_totals AS (
        SELECT provider_key, MAX(provider_name) AS provider_name, COUNT(DISTINCT requester_user_id) AS n,
            array_agg(DISTINCT school_id) AS schools, MIN(distance_m) AS distance_min, MAX(distance_m) AS distance_max
        FROM base GROUP BY provider_key
    )
    SELECT jsonb_build_object(
        'region', p_region,
        'days', p_days,
        'generated_at', NOW(),
        'min_count', 3,
        'flagged', (SELECT COUNT(DISTINCT d.requester_user_id) FROM demand_requests d JOIN demand_pilot_schools p ON p.school_id = d.school_id
            WHERE d.status = 'flagged' AND d.updated_at > NOW() - make_interval(days => p_days) AND (p_region = 'all' OR p.region = p_region)),
        'summary', jsonb_build_object(
            'requesters', (SELECT demand_k(COUNT(DISTINCT requester_user_id)) FROM base),
            'providers_shown', (SELECT COUNT(*) FROM provider_totals WHERE n >= 3),
            'providers_hidden', (SELECT COUNT(*) FROM provider_totals WHERE n < 3),
            'cells', COALESCE((SELECT jsonb_agg(jsonb_build_object('weekday', weekday, 'hour', hour, 'count', demand_k(n)) ORDER BY weekday, hour)
                FROM (SELECT weekday, hour, COUNT(DISTINCT requester_user_id) AS n FROM hour_hits GROUP BY weekday, hour) c), '[]'::jsonb),
            'breakdown', COALESCE((SELECT jsonb_agg(jsonb_build_object('dim', dim, 'value', value, 'count', demand_k(n)) ORDER BY dim, value)
                FROM (SELECT dim, value, COUNT(DISTINCT requester_user_id) AS n FROM dims GROUP BY dim, value) c), '[]'::jsonb)
        ),
        'schools', COALESCE((SELECT jsonb_agg(jsonb_build_object('school_id', p.school_id, 'school_name', s.school_name, 'region', p.region,
                'count', demand_k((SELECT COUNT(DISTINCT b.requester_user_id) FROM base b WHERE b.school_id = p.school_id))) ORDER BY p.region, s.school_name)
            FROM demand_pilot_schools p JOIN school_master s ON s.school_id = p.school_id
            WHERE p_region = 'all' OR p.region = p_region), '[]'::jsonb),
        -- 3명 이상인 학원만 이름과 세부를 낸다. 나머지는 위 providers_hidden 수로만 보인다.
        'providers', COALESCE((SELECT jsonb_agg(jsonb_build_object(
                'provider_key', t.provider_key, 'provider_name', t.provider_name, 'count', t.n,
                'distance_min_m', t.distance_min, 'distance_max_m', t.distance_max,
                'schools', (SELECT jsonb_agg(sm.school_name ORDER BY sm.school_name) FROM school_master sm WHERE sm.school_id = ANY(t.schools)),
                'cells', COALESCE((SELECT jsonb_agg(jsonb_build_object('weekday', weekday, 'hour', hour, 'count', demand_k(n)) ORDER BY weekday, hour)
                    FROM (SELECT weekday, hour, COUNT(DISTINCT requester_user_id) AS n FROM hour_hits h
                          WHERE h.provider_key = t.provider_key GROUP BY weekday, hour) c), '[]'::jsonb),
                'breakdown', COALESCE((SELECT jsonb_agg(jsonb_build_object('dim', dim, 'value', value, 'count', demand_k(n)) ORDER BY dim, value)
                    FROM (SELECT dim, value, COUNT(DISTINCT requester_user_id) AS n FROM dims x
                          WHERE x.provider_key = t.provider_key GROUP BY dim, value) c), '[]'::jsonb)
            ) ORDER BY t.n DESC, t.provider_name)
            FROM provider_totals t WHERE t.n >= 3), '[]'::jsonb)
    ) INTO v_result;
    RETURN v_result;
END;
$$;

-- 운영자 알림 목록(최근 100건)과 안 본 수. /admin/demand가 처음에 부른다.
CREATE OR REPLACE FUNCTION demand_admin_alerts()
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
    IF NOT is_etl_admin() THEN RAISE EXCEPTION 'demand:admin_required' USING ERRCODE = '42501'; END IF;
    RETURN jsonb_build_object(
        'unseen', (SELECT COUNT(*) FROM demand_alerts WHERE seen_at IS NULL),
        'alerts', COALESCE((SELECT jsonb_agg(jsonb_build_object('alert_id', alert_id, 'kind', kind, 'region', region,
                'providers', providers, 'provider_name', provider_name, 'created_at', created_at, 'seen', seen_at IS NOT NULL)
                ORDER BY created_at DESC)
            FROM (SELECT * FROM demand_alerts ORDER BY created_at DESC LIMIT 100) a), '[]'::jsonb));
END;
$$;

-- 안 본 알림을 모두 확인함으로. 바꾼 수를 돌려준다.
CREATE OR REPLACE FUNCTION demand_admin_mark_alerts_seen()
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_count INTEGER;
BEGIN
    IF NOT is_etl_admin() THEN RAISE EXCEPTION 'demand:admin_required' USING ERRCODE = '42501'; END IF;
    UPDATE demand_alerts SET seen_at = NOW() WHERE seen_at IS NULL;
    GET DIAGNOSTICS v_count = ROW_COUNT;
    RETURN v_count;
END;
$$;

-- 바깥 채널로 밀어 보낼 발송기(서비스 키)가 부른다: 아직 안 보낸 알림을 돌려주고 보낸 것으로 표시한다.
-- 발송 채널(메일·메신저)은 아직 정하지 않았다 — sql/EXECUTION_GUIDE.md 49절.
CREATE OR REPLACE FUNCTION demand_take_alerts(p_limit INTEGER DEFAULT 50)
RETURNS JSONB
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
    WITH taken AS (
        UPDATE demand_alerts SET delivered_at = NOW()
        WHERE alert_id IN (SELECT alert_id FROM demand_alerts WHERE delivered_at IS NULL
                           ORDER BY alert_id LIMIT LEAST(GREATEST(p_limit, 1), 200))
        RETURNING alert_id, kind, region, providers, provider_name, created_at
    )
    SELECT COALESCE(jsonb_agg(to_jsonb(taken) ORDER BY alert_id), '[]'::jsonb) FROM taken;
$$;

-- ---------------------------------------------------------------------------
-- 5. 보관 기간(처리방침 9항): 마지막 갱신 1년 뒤, 취소는 30일 뒤 삭제
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION purge_demand_requests()
RETURNS INTEGER
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
    WITH old_alerts AS (
        DELETE FROM demand_alerts WHERE created_at < NOW() - INTERVAL '1 year'
    ),
    gone AS (
        DELETE FROM demand_requests
        WHERE updated_at < NOW() - INTERVAL '1 year'
           OR (status = 'withdrawn' AND updated_at < NOW() - INTERVAL '30 days')
        RETURNING 1
    )
    SELECT COUNT(*)::INTEGER FROM gone;
$$;

-- ---------------------------------------------------------------------------
-- 6. 함수 권한
-- ---------------------------------------------------------------------------

REVOKE ALL ON FUNCTION demand_parse_time(TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION demand_provider_in_scope(TEXT, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION demand_distance_m(DOUBLE PRECISION, DOUBLE PRECISION, DOUBLE PRECISION, DOUBLE PRECISION) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION search_demand_providers(TEXT, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION demand_k(BIGINT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION submit_demand_request(JSONB) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION withdraw_demand_request(UUID[]) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION my_demand_requests(TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION demand_admin_report(TEXT, INTEGER) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION purge_demand_requests() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION demand_admin_alerts() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION demand_admin_mark_alerts_seen() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION demand_take_alerts(INTEGER) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION demand_parse_time(TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION demand_provider_in_scope(TEXT, TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION demand_distance_m(DOUBLE PRECISION, DOUBLE PRECISION, DOUBLE PRECISION, DOUBLE PRECISION) TO service_role;
GRANT EXECUTE ON FUNCTION search_demand_providers(TEXT, TEXT) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION demand_k(BIGINT) TO service_role;
GRANT EXECUTE ON FUNCTION submit_demand_request(JSONB) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION withdraw_demand_request(UUID[]) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION my_demand_requests(TEXT) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION demand_admin_report(TEXT, INTEGER) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION purge_demand_requests() TO service_role;
GRANT EXECUTE ON FUNCTION demand_admin_alerts() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION demand_admin_mark_alerts_seen() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION demand_take_alerts(INTEGER) TO service_role;

-- ---------------------------------------------------------------------------
-- 7. 보관 작업 — 매월 1일 04:45 KST
-- ---------------------------------------------------------------------------

-- pg_cron은 SQL 36이 운영에 켜 두었다. 확장이 없는 곳(로컬 검사)은 건너뛴다.
-- 확인: select * from cron.job where jobname = 'demand-request-retention';
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
        PERFORM cron.schedule('demand-request-retention', '45 19 1 * *', 'SELECT public.purge_demand_requests()');
    END IF;
END;
$$;

COMMIT;
