-- SQL 45 로컬 검사. supabase_stub.sql → 33 → 45 다음에 돌린다. 실패하면 예외로 멈춘다.
\set ON_ERROR_STOP 1

INSERT INTO school_master VALUES
    ('S1', '용인심곡초등학교', '경기도', 37.3220, 127.0900),
    ('S2', '매봉초등학교', '경기도', 37.3300, 127.0950),
    ('S9', '먼초등학교', '부산광역시', 35.1000, 129.0000);
INSERT INTO academy_address_serving (address_id, region, district, latitude, longitude, institutions) VALUES
    ('A1', '경기도', '용인시 수지구', 37.3225, 127.0905,
     '[{"name": "상현파머스어학원", "type": "학원", "key": "neis:J10-1"}]');
INSERT INTO auth.users (id, is_anonymous) VALUES
    ('00000000-0000-0000-0000-00000000000a', FALSE),  -- 운영자
    ('00000000-0000-0000-0000-0000000000b1', TRUE),   -- 학원 1
    ('00000000-0000-0000-0000-0000000000b2', TRUE);   -- 학원 2
INSERT INTO etl_admin_users VALUES ('00000000-0000-0000-0000-00000000000a');

CREATE TEMP TABLE ids (name TEXT PRIMARY KEY, id UUID);
GRANT ALL ON ids TO authenticated, anon;

CREATE OR REPLACE FUNCTION pg_temp.expect_error(p_sql TEXT, p_message TEXT) RETURNS VOID LANGUAGE plpgsql AS $$
BEGIN
    EXECUTE p_sql;
    RAISE EXCEPTION 'expected error % but succeeded: %', p_message, p_sql;
EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE '%' || p_message || '%' THEN
        RAISE EXCEPTION 'expected error % but got %: %', p_message, SQLERRM, p_sql;
    END IF;
END;
$$;

-- 제출 예시
CREATE TEMP TABLE sample AS SELECT $j${
  "provider": {"key": "neis:J10-1", "name": "상현파머스어학원"},
  "school_id": "S1",
  "grade_min": 0, "grade_max": 3,
  "programs": [{"title": "초1 파닉스 A", "sessions": [
      {"weekday": 1, "start": "14:00", "end": "15:00"}, {"weekday": 3, "start": "14:00", "end": "15:00"}]}],
  "transport": {"mode": "vehicle", "stops": [
      {"school_id": "S1", "weekday": 1, "time": "13:45"}, {"school_id": "S2", "weekday": 3, "time": "13:10"}]},
  "note": "방학 시간표는 따로 있어요",
  "contact": {"phone": "010-1234-5678", "instagram": "https://www.instagram.com/farmers_eng/", "role": "director",
              "consent": true, "consent_version": "2026-11-29"}
}$j$::jsonb AS j;
GRANT SELECT ON sample TO authenticated, anon;

-- 1. 로그인 없는 anon은 제출 못 한다
SET ROLE anon;
SELECT pg_temp.expect_error($$SELECT submit_partner_info((SELECT j FROM sample))$$, 'permission denied');
RESET ROLE;

-- 2. 학원(익명 로그인) 제출과 검사
SET ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000b1', FALSE);
INSERT INTO ids SELECT 'first', submit_partner_info((SELECT j FROM sample));
SELECT pg_temp.expect_error($$SELECT submit_partner_info((SELECT j #- '{contact,phone}' #- '{contact,instagram}' FROM sample))$$, 'partner:contact_required');
SELECT pg_temp.expect_error($$SELECT submit_partner_info((SELECT jsonb_set(j, '{contact,consent}', 'false') FROM sample))$$, 'partner:consent_required');
SELECT pg_temp.expect_error($$SELECT submit_partner_info((SELECT jsonb_set(j, '{programs,0,sessions,0,end}', '"13:00"') FROM sample))$$, 'partner:bad_time');
SELECT pg_temp.expect_error($$SELECT submit_partner_info((SELECT jsonb_set(j, '{programs,0,sessions,0,start}', '"14:03"') FROM sample))$$, 'partner:bad_time');
SELECT pg_temp.expect_error($$SELECT submit_partner_info((SELECT jsonb_set(j, '{grade_min}', '"x"') FROM sample))$$, 'partner:bad_payload');
SELECT pg_temp.expect_error($$SELECT submit_partner_info((SELECT jsonb_set(j, '{programs}', '[]') FROM sample))$$, 'partner:program_required');
SELECT pg_temp.expect_error($$SELECT submit_partner_info((SELECT jsonb_set(j, '{transport,stops}', '[]') FROM sample))$$, 'partner:stops_required');
SELECT pg_temp.expect_error($$SELECT submit_partner_info((SELECT jsonb_set(j, '{transport,stops,0,school_id}', '"NOPE"') FROM sample))$$, 'partner:bad_school');
SELECT pg_temp.expect_error($$SELECT submit_partner_info((SELECT jsonb_set(j, '{contact,phone}', '"12345"') FROM sample))$$, 'partner:bad_phone');
SELECT pg_temp.expect_error($$SELECT submit_partner_info((SELECT jsonb_set(j, '{provider}', '{"key": null, "name": "새 학원"}') FROM sample))$$, 'partner:new_provider_incomplete');
SELECT pg_temp.expect_error($$SELECT submit_partner_info((SELECT jsonb_set(j, '{provider,key}', '"other:x"') FROM sample))$$, 'partner:bad_provider');
-- 목록에 없는 학원(초1 반 없음, 셔틀 없음)
INSERT INTO ids SELECT 'new', submit_partner_info((SELECT jsonb_set(jsonb_set(jsonb_set(jsonb_set(j,
    '{provider}', '{"name": "새싹태권도", "address": "용인시 수지구 신봉2로 10", "realm": "체육"}'),
    '{programs}', '[]'), '{no_grade1_class}', 'true'), '{transport}', '{"mode": "none"}') FROM sample));
INSERT INTO ids SELECT 'third', submit_partner_info((SELECT j FROM sample));
-- 하루 3건 넘으면 막는다
SELECT pg_temp.expect_error($$SELECT submit_partner_info((SELECT j FROM sample))$$, 'partner:rate_limited');

-- 3. 학원은 제출을 읽거나 반영하지 못한다
DO $$ BEGIN
    IF (SELECT COUNT(*) FROM partner_submissions) <> 0 THEN RAISE EXCEPTION 'non-admin can read submissions'; END IF;
END $$;
SELECT pg_temp.expect_error($$SELECT partner_admin_publish((SELECT id FROM ids WHERE name = 'first'))$$, 'partner:admin_required');
SELECT pg_temp.expect_error($$SELECT partner_admin_set_status((SELECT id FROM ids WHERE name = 'first'), 'contacted')$$, 'partner:admin_required');
RESET ROLE;

-- 정규화 확인: 인스타 주소 → 아이디, 전화 숫자만
DO $$ DECLARE r partner_submissions%ROWTYPE; BEGIN
    SELECT * INTO r FROM partner_submissions WHERE submission_id = (SELECT id FROM ids WHERE name = 'first');
    IF r.contact_instagram <> 'farmers_eng' OR r.contact_phone <> '01012345678' OR r.status <> 'pending' THEN
        RAISE EXCEPTION 'normalization failed: % %', r.contact_instagram, r.contact_phone;
    END IF;
    IF r.payload ? 'contact' THEN RAISE EXCEPTION 'contact leaked into payload'; END IF;
END $$;

-- 4. 운영자: 연락함 → (통화로 셔틀 시각을 고쳐) 반영
SET ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000a', FALSE);
SELECT partner_admin_set_status((SELECT id FROM ids WHERE name = 'first'), 'contacted', '11/28 원장 통화');
SELECT partner_admin_publish((SELECT id FROM ids WHERE name = 'first'),
    (SELECT jsonb_set(j - 'contact', '{transport,stops,0,time}', '"13:50"') FROM sample), DATE '2026-11-28', '셔틀 시각 13:50으로 정정');
SELECT pg_temp.expect_error($$SELECT partner_admin_publish((SELECT id FROM ids WHERE name = 'first'))$$, 'partner:already_closed');
SELECT pg_temp.expect_error($$SELECT partner_admin_publish((SELECT id FROM ids WHERE name = 'third'), NULL, DATE '2099-01-01')$$, 'partner:bad_date');
SELECT partner_admin_publish((SELECT id FROM ids WHERE name = 'new'));
DO $$ BEGIN
    IF (SELECT COUNT(*) FROM partner_submissions) <> 3 THEN RAISE EXCEPTION 'admin should read 3 submissions'; END IF;
    IF (SELECT status FROM partner_submissions WHERE submission_id = (SELECT id FROM ids WHERE name = 'first')) <> 'published' THEN
        RAISE EXCEPTION 'not published';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM providers WHERE provider_key = 'other:' || (SELECT id FROM ids WHERE name = 'new')
                   AND source = 'provider_submitted') THEN RAISE EXCEPTION 'new provider missing'; END IF;
    IF (SELECT array_agg(action ORDER BY log_id) FROM provider_change_log
        WHERE submission_id = (SELECT id FROM ids WHERE name = 'first')) <> ARRAY['submit', 'status', 'publish'] THEN
        RAISE EXCEPTION 'change log incomplete';
    END IF;
    IF (SELECT after->'transport'->'stops'->0->>'time' FROM provider_change_log
        WHERE action = 'publish' AND provider_key = 'neis:J10-1') <> '13:50' THEN RAISE EXCEPTION 'edited payload not applied'; END IF;
END $$;
RESET ROLE;

-- 5. 부모(anon)가 읽는다
SET ROLE anon;
DO $$ DECLARE r RECORD; BEGIN
    SELECT * INTO r FROM partner_profiles_near_school('S1') WHERE provider_key = 'neis:J10-1';
    IF NOT FOUND THEN RAISE EXCEPTION 'profile missing'; END IF;
    IF r.confirmed_on <> DATE '2026-11-28' OR NOT r.serves_school OR r.grade_min <> 0 OR r.grade_max <> 3
       OR jsonb_array_length(r.programs) <> 1 OR r.transport->>'mode' <> 'vehicle'
       OR r.transport->'stops'->0->>'school_id' <> 'S1' OR r.distance_m > 100 THEN
        RAISE EXCEPTION 'bad profile %', row_to_json(r);
    END IF;
    -- 셔틀이 오는 학교면 멀어도 보인다, 아무 관계 없는 먼 학교엔 안 보인다
    IF NOT EXISTS (SELECT 1 FROM partner_profiles_near_school('S2') WHERE provider_key = 'neis:J10-1') THEN RAISE EXCEPTION 'S2 should see'; END IF;
    IF EXISTS (SELECT 1 FROM partner_profiles_near_school('S9')) THEN RAISE EXCEPTION 'S9 should not see'; END IF;
    -- 목록에 없던 학원은 좌표가 없어 근처 판정은 안 되지만, 찾을 때 고른 학교의 대상 학교로도 묶지 않는다(반이 없음)
    IF EXISTS (SELECT 1 FROM partner_profiles_near_school('S1') WHERE provider_key LIKE 'other:%') THEN
        RAISE EXCEPTION 'location-less provider should not be listed';
    END IF;
END $$;
SELECT pg_temp.expect_error($$SELECT * FROM partner_submissions$$, 'permission denied');
SELECT pg_temp.expect_error($$SELECT partner_purge_old_contacts()$$, 'permission denied');
RESET ROLE;

-- 6. 같은 학원 다시 반영 → 이전 반은 closed, 공개 반은 새 것만
SET ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000a', FALSE);
SELECT partner_admin_publish((SELECT id FROM ids WHERE name = 'third'),
    (SELECT jsonb_set(j - 'contact', '{programs,0,title}', '"초1 리딩"') FROM sample));
DO $$ BEGIN
    IF (SELECT COUNT(*) FROM provider_programs WHERE provider_key = 'neis:J10-1' AND status = 'published') <> 1
       OR (SELECT COUNT(*) FROM provider_programs WHERE provider_key = 'neis:J10-1' AND status = 'closed') <> 1 THEN
        RAISE EXCEPTION 'republish should close old program';
    END IF;
END $$;
-- 7. 내리기
SELECT partner_admin_unpublish('neis:J10-1', '학원 요청으로 내림');
RESET ROLE;
SET ROLE anon;
DO $$ BEGIN
    IF EXISTS (SELECT 1 FROM partner_profiles_near_school('S1')) THEN RAISE EXCEPTION 'unpublished still visible'; END IF;
END $$;
RESET ROLE;

-- 8. 1년 지난 처리 건의 연락처 지우기
UPDATE partner_submissions SET reviewed_at = NOW() - INTERVAL '13 months' WHERE submission_id = (SELECT id FROM ids WHERE name = 'first');
DO $$ BEGIN
    IF partner_purge_old_contacts() <> 1 THEN RAISE EXCEPTION 'purge count'; END IF;
    IF EXISTS (SELECT 1 FROM partner_submissions WHERE submission_id = (SELECT id FROM ids WHERE name = 'first')
               AND (contact_phone IS NOT NULL OR contact_instagram IS NOT NULL)) THEN RAISE EXCEPTION 'contacts not purged'; END IF;
END $$;

SELECT 'SQL 45 tests passed' AS result;
