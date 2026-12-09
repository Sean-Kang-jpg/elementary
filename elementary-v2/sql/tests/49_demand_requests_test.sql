-- SQL 49 로컬 검사. 49의 시범 학교 INSERT가 school_master에 있는 학교만 넣으므로 시드를 49보다 먼저 돌린다:
--   psql -v ON_ERROR_STOP=1 -f sql/tests/supabase_stub.sql -f sql/tests/49_demand_requests_seed.sql \
--        -f sql/49_create_demand_requests.sql -f sql/tests/49_demand_requests_test.sql
\set ON_ERROR_STOP 1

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

CREATE OR REPLACE FUNCTION pg_temp.check(p_ok BOOLEAN, p_what TEXT) RETURNS VOID LANGUAGE plpgsql AS $$
BEGIN
    IF p_ok IS NOT TRUE THEN RAISE EXCEPTION 'check failed: %', p_what; END IF;
END;
$$;

-- 0. 시범 학교: 시드에 있는 7곳만(이의초 B000003618은 시드에 없다 → 건너뜀), 권역 두 개
SELECT pg_temp.check((SELECT COUNT(*) FROM demand_pilot_schools) = 7, 'pilot schools seeded from school_master only');
SELECT pg_temp.check((SELECT region FROM demand_pilot_schools WHERE school_id = 'B000003979') = 'seongbok', 'simgok is seongbok');

CREATE TEMP TABLE sample AS SELECT $j${
  "school_id": "B000003979",
  "providers": ["neis:J10-1", "dojo:41-7"],
  "subject": "english", "grade": 1,
  "transport_need": "shuttle", "start_when": "next_march",
  "slots": [{"weekday": 1, "start": "14:00", "end": "15:30"}, {"weekday": 3, "start": "13:30", "end": "15:00"}]
}$j$::jsonb AS j;
GRANT SELECT ON sample TO authenticated, anon;
CREATE TEMP TABLE got (name TEXT PRIMARY KEY, value JSONB);
GRANT ALL ON got TO authenticated, anon;

-- 1. 로그인 없는 anon은 보낼 수도, 표를 읽을 수도 없다
SET ROLE anon;
SELECT pg_temp.expect_error($$SELECT submit_demand_request((SELECT j FROM sample))$$, 'permission denied');
SELECT pg_temp.expect_error($$SELECT * FROM demand_requests$$, 'permission denied');
RESET ROLE;

-- 2. 익명 계정 보내기와 검사
SET ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000c1', FALSE);
SELECT pg_temp.expect_error($$SELECT * FROM demand_requests$$, 'permission denied');
INSERT INTO got SELECT 'first', submit_demand_request((SELECT j FROM sample));
SELECT pg_temp.check(jsonb_array_length((SELECT value->'requests' FROM got WHERE name = 'first')) = 2, 'two providers → two rows');
SELECT pg_temp.check((SELECT value->'requests'->0->>'provider_name' FROM got WHERE name = 'first') IS NOT NULL, 'name copied from serving');

SELECT pg_temp.expect_error($$SELECT submit_demand_request((SELECT jsonb_set(j, '{school_id}', '"B000099999"') FROM sample))$$, 'demand:school_not_open');
SELECT pg_temp.expect_error($$SELECT submit_demand_request((SELECT jsonb_set(j, '{school_id}', '"B000001838"') FROM sample))$$, 'demand:school_not_open');
SELECT pg_temp.expect_error($$SELECT submit_demand_request((SELECT jsonb_set(j, '{subject}', '"taekwondo"') FROM sample))$$, 'demand:bad_subject');
SELECT pg_temp.expect_error($$SELECT submit_demand_request((SELECT jsonb_set(j, '{grade}', '7') FROM sample))$$, 'demand:bad_grade');
SELECT pg_temp.expect_error($$SELECT submit_demand_request((SELECT jsonb_set(j, '{grade}', '"x"') FROM sample))$$, 'demand:bad_payload');
SELECT pg_temp.expect_error($$SELECT submit_demand_request((SELECT jsonb_set(j, '{transport_need}', '"taxi"') FROM sample))$$, 'demand:bad_transport');
SELECT pg_temp.expect_error($$SELECT submit_demand_request((SELECT jsonb_set(j, '{start_when}', '"someday"') FROM sample))$$, 'demand:bad_start');
SELECT pg_temp.expect_error($$SELECT submit_demand_request((SELECT jsonb_set(j, '{providers}', '[]') FROM sample))$$, 'demand:bad_providers');
SELECT pg_temp.expect_error($$SELECT submit_demand_request((SELECT jsonb_set(j, '{providers}', '["neis:J10-1","neis:J10-1"]') FROM sample))$$, 'demand:bad_providers');
SELECT pg_temp.expect_error($$SELECT submit_demand_request((SELECT jsonb_set(j, '{providers}', '["neis:a","neis:b","neis:c","neis:d"]') FROM sample))$$, 'demand:bad_providers');
SELECT pg_temp.expect_error($$SELECT submit_demand_request((SELECT jsonb_set(j, '{providers}', '["other:x"]') FROM sample))$$, 'demand:bad_providers');
-- 공개 자료에 없는 키, 수원·용인 밖 학원은 거절(멀리 있는 수원·용인 학원은 9절에서 받는다)
SELECT pg_temp.expect_error($$SELECT submit_demand_request((SELECT jsonb_set(j, '{providers}', '["neis:NONE"]') FROM sample))$$, 'demand:provider_unknown');
SELECT pg_temp.expect_error($$SELECT submit_demand_request((SELECT jsonb_set(j, '{providers}', '["neis:OUT-1"]') FROM sample))$$, 'demand:provider_unknown');
-- 시간: 30분 단위, 12~21시, 30분~4시간, 평일, 요일 중복 없음
SELECT pg_temp.expect_error($$SELECT submit_demand_request((SELECT jsonb_set(j, '{slots,0,start}', '"14:10"') FROM sample))$$, 'demand:bad_time');
SELECT pg_temp.expect_error($$SELECT submit_demand_request((SELECT jsonb_set(j, '{slots,0,start}', '"11:30"') FROM sample))$$, 'demand:bad_time');
SELECT pg_temp.expect_error($$SELECT submit_demand_request((SELECT jsonb_set(j, '{slots,0,end}', '"14:00"') FROM sample))$$, 'demand:bad_time');
SELECT pg_temp.expect_error($$SELECT submit_demand_request((SELECT jsonb_set(j, '{slots,0,end}', '"21:30"') FROM sample))$$, 'demand:bad_time');
SELECT pg_temp.expect_error($$SELECT submit_demand_request((SELECT jsonb_set(jsonb_set(j, '{slots,0,start}', '"13:00"'), '{slots,0,end}', '"17:30"') FROM sample))$$, 'demand:bad_time');
SELECT pg_temp.expect_error($$SELECT submit_demand_request((SELECT jsonb_set(j, '{slots,0,weekday}', '6') FROM sample))$$, 'demand:bad_slots');
SELECT pg_temp.expect_error($$SELECT submit_demand_request((SELECT jsonb_set(j, '{slots,1,weekday}', '1') FROM sample))$$, 'demand:bad_slots');
SELECT pg_temp.expect_error($$SELECT submit_demand_request((SELECT jsonb_set(j, '{slots}', '[]') FROM sample))$$, 'demand:bad_slots');
-- 자유 입력 칸은 받지 않는다(남는 키는 버려진다)
INSERT INTO got SELECT 'extra', submit_demand_request((SELECT j || '{"note": "010-1234-5678 김아무개"}'::jsonb FROM sample));
RESET ROLE;
SELECT pg_temp.check(NOT EXISTS (SELECT 1 FROM demand_requests WHERE row_to_json(demand_requests)::TEXT LIKE '%010-1234%'), 'free text not stored');

-- 3. 다시 보내면 같은 학원·과목 행을 갱신한다(새 행 없음, 슬롯 교체)
SELECT pg_temp.check((SELECT COUNT(*) FROM demand_requests WHERE requester_user_id = '00000000-0000-0000-0000-0000000000c1') = 2, 'resubmit updates in place');
SELECT pg_temp.check((SELECT COUNT(*) FROM demand_request_slots) = 4, 'slots replaced not appended');

-- 4. 본인 것만 보이고 본인 것만 취소된다
SET ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000c2', FALSE);
SELECT pg_temp.check(jsonb_array_length(my_demand_requests('B000003979')) = 0, 'other user sees nothing');
SELECT pg_temp.check(withdraw_demand_request(ARRAY[(SELECT (value->'requests'->0->>'request_id')::UUID FROM got WHERE name = 'first')]) = 0, 'cannot withdraw others');
SELECT set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000c1', FALSE);
SELECT pg_temp.check(jsonb_array_length(my_demand_requests('B000003979')) = 2, 'own requests listed');
SELECT pg_temp.check((my_demand_requests('B000003979')->0->'slots'->0->>'start') IN ('14:00', '13:30'), 'slots listed as HH:MI');
SELECT pg_temp.check(withdraw_demand_request(ARRAY[(SELECT (r->>'request_id')::UUID FROM got, jsonb_array_elements(value->'requests') r WHERE name = 'first' AND r->>'provider_key' = 'dojo:41-7')]) = 1, 'withdraw own');
SELECT pg_temp.check(jsonb_array_length(my_demand_requests('B000003979')) = 1, 'withdrawn hidden');
-- 운영자 집계는 운영자만
SELECT pg_temp.expect_error($$SELECT demand_admin_report('all', 30)$$, 'demand:admin_required');
RESET ROLE;

-- 5. 하루 5번 제한
SET ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000c1', FALSE);
SELECT submit_demand_request((SELECT jsonb_set(j, '{subject}', '"math"') FROM sample));
SELECT submit_demand_request((SELECT jsonb_set(j, '{subject}', '"science"') FROM sample));
SELECT submit_demand_request((SELECT jsonb_set(j, '{subject}', '"arts"') FROM sample));
SELECT pg_temp.expect_error($$SELECT submit_demand_request((SELECT jsonb_set(j, '{subject}', '"sports"') FROM sample))$$, 'demand:rate_limited');
RESET ROLE;

-- 6. 하루에 학원 7곳 이상이면 flagged → 집계에서 빠진다
SET ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000c9', FALSE);
SELECT submit_demand_request((SELECT jsonb_set(j, '{providers}', '["neis:J10-1","neis:J10-2","neis:J10-3"]') FROM sample));
SELECT submit_demand_request((SELECT jsonb_set(j, '{providers}', '["neis:J10-4","neis:J10-5","neis:J10-6"]') FROM sample));
SELECT pg_temp.check(jsonb_array_length(my_demand_requests('B000003979')) = 6, 'six providers still active');
SELECT submit_demand_request((SELECT jsonb_set(j, '{providers}', '["dojo:41-7"]') FROM sample));
RESET ROLE;
SELECT pg_temp.check((SELECT bool_and(status = 'flagged') FROM demand_requests WHERE requester_user_id = '00000000-0000-0000-0000-0000000000c9'), 'seven providers flagged');

-- 7. 운영자 집계: 3명 미만 칸은 NULL, 3명 이상만 학원 이름이 나온다
-- c1은 J10-1(english·math·science·arts)과 dojo(english 취소, math·science·arts)를 보냈다. 두 명을 더 J10-1에 보낸다.
SET ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000c3', FALSE);
SELECT submit_demand_request((SELECT jsonb_set(j, '{providers}', '["neis:J10-1"]') FROM sample));
RESET ROLE;
SELECT set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000a', FALSE);
SET ROLE authenticated;
INSERT INTO got SELECT 'two', demand_admin_report('all', 30);
RESET ROLE;
SELECT pg_temp.check((SELECT value->'summary'->>'requesters' FROM got WHERE name = 'two') IS NULL, 'two requesters hidden');
SELECT pg_temp.check(jsonb_array_length((SELECT value->'providers' FROM got WHERE name = 'two')) = 0, 'no provider shown under 3');
SELECT pg_temp.check(((SELECT value->>'flagged' FROM got WHERE name = 'two'))::INT = 1, 'flagged counted separately');

SET ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000c4', FALSE);
SELECT submit_demand_request((SELECT jsonb_set(jsonb_set(j, '{providers}', '["neis:J10-1"]'), '{school_id}', '"B000025542"') FROM sample));
SELECT set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000a', FALSE);
INSERT INTO got SELECT 'three', demand_admin_report('all', 30);
INSERT INTO got SELECT 'seongbok', demand_admin_report('seongbok', 30);
INSERT INTO got SELECT 'gwanggyo', demand_admin_report('gwanggyo_sanghyeon', 30);
SELECT pg_temp.expect_error($$SELECT demand_admin_report('busan', 30)$$, 'demand:bad_region');
RESET ROLE;
SELECT pg_temp.check(((SELECT value->'summary'->>'requesters' FROM got WHERE name = 'three'))::INT = 3, 'three requesters shown');
SELECT pg_temp.check(jsonb_array_length((SELECT value->'providers' FROM got WHERE name = 'three')) = 1, 'one provider shown');
SELECT pg_temp.check((SELECT value->'providers'->0->>'provider_key' FROM got WHERE name = 'three') = 'neis:J10-1', 'J10-1 shown');
SELECT pg_temp.check(((SELECT value->'summary'->>'providers_hidden' FROM got WHERE name = 'three'))::INT = 1, 'dojo hidden as count');
-- 월 14:00~15:30 → 14시·15시 칸 3명, 수 13:30~15:00 → 13시·14시 칸 3명, 12시 칸 0
SELECT pg_temp.check((SELECT (c->>'count')::INT FROM got, jsonb_array_elements(value->'providers'->0->'cells') c
    WHERE name = 'three' AND (c->>'weekday')::INT = 1 AND (c->>'hour')::INT = 15) = 3, 'mon 15h = 3');
SELECT pg_temp.check(NOT EXISTS (SELECT 1 FROM got, jsonb_array_elements(value->'providers'->0->'cells') c
    WHERE name = 'three' AND (c->>'weekday')::INT = 1 AND (c->>'hour')::INT = 13), 'mon 13h empty');
-- 과목 칸: english 3명, math 1명 → NULL
SELECT pg_temp.check((SELECT c->>'count' FROM got, jsonb_array_elements(value->'providers'->0->'breakdown') c
    WHERE name = 'three' AND c->>'dim' = 'subject' AND c->>'value' = 'math') IS NULL, 'math 1 hidden');
SELECT pg_temp.check((SELECT (c->>'count')::INT FROM got, jsonb_array_elements(value->'providers'->0->'breakdown') c
    WHERE name = 'three' AND c->>'dim' = 'subject' AND c->>'value' = 'english') = 3, 'english 3 shown');
-- 학교 칸: 심곡 2명(숨김), 매봉 1명(숨김), 다른 곳 0
SELECT pg_temp.check((SELECT s->>'count' FROM got, jsonb_array_elements(value->'schools') s
    WHERE name = 'three' AND s->>'school_id' = 'B000003979') IS NULL, 'simgok 2 hidden');
SELECT pg_temp.check((SELECT (s->>'count')::INT FROM got, jsonb_array_elements(value->'schools') s
    WHERE name = 'three' AND s->>'school_id' = 'B000003937') = 0, 'saebit 0');
SELECT pg_temp.check(((SELECT value->'summary'->>'requesters' FROM got WHERE name = 'seongbok'))::INT = 3, 'seongbok region = 3');
-- 거리 구간: 세 명 모두 1km 안
SELECT pg_temp.check((SELECT (c->>'count')::INT FROM got, jsonb_array_elements(value->'providers'->0->'breakdown') c
    WHERE name = 'three' AND c->>'dim' = 'distance' AND c->>'value' = 'under_1km') = 3, 'distance band under 1km');
SELECT pg_temp.check(((SELECT value->'providers'->0->>'distance_max_m' FROM got WHERE name = 'three'))::INT < 1000, 'provider distance range');
SELECT pg_temp.check(((SELECT value->'summary'->>'requesters' FROM got WHERE name = 'gwanggyo'))::INT = 0, 'gwanggyo region = 0');

-- 7b. 운영자 알림: 새 희망 시간마다 한 건(flagged 제외), 학원이 처음 3명에 닿을 때 한 건
SELECT pg_temp.check((SELECT COUNT(*) FROM demand_alerts WHERE kind = 'new') = 9, 'new alerts, none for flagged send');
SELECT pg_temp.check((SELECT COUNT(*) FROM demand_alerts WHERE kind = 'threshold') = 1, 'one threshold alert');
SELECT pg_temp.check((SELECT provider_name FROM demand_alerts WHERE kind = 'threshold') = '상현파머스어학원', 'threshold names the academy');
SELECT pg_temp.check(NOT EXISTS (SELECT 1 FROM demand_alerts WHERE row_to_json(demand_alerts)::TEXT ~ 'B0000|english|14:00'), 'alerts carry no school, subject or time');
SET ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000c3', FALSE);
SELECT submit_demand_request((SELECT jsonb_set(j, '{providers}', '["neis:J10-1"]') FROM sample));
SELECT pg_temp.expect_error($$SELECT demand_admin_alerts()$$, 'demand:admin_required');
SELECT set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000a', FALSE);
SELECT pg_temp.check(((demand_admin_alerts()->>'unseen'))::INT = 11, 'admin sees unseen alerts');
SELECT pg_temp.check(demand_admin_mark_alerts_seen() = 11, 'mark seen');
SELECT pg_temp.check(((demand_admin_alerts()->>'unseen'))::INT = 0, 'nothing unseen');
SELECT pg_temp.expect_error($$SELECT demand_take_alerts(50)$$, 'permission denied');
RESET ROLE;
SELECT pg_temp.check((SELECT COUNT(*) FROM demand_alerts WHERE kind = 'threshold') = 1, 'threshold alert not repeated on resend');
SELECT pg_temp.check(jsonb_array_length(demand_take_alerts(50)) = 11, 'take undelivered alerts');
SELECT pg_temp.check(jsonb_array_length(demand_take_alerts(50)) = 0, 'taken alerts are not taken twice');

-- 8. 보관: 1년 지난 행과 30일 지난 취소 행 삭제, 계정 삭제 시 함께 삭제
UPDATE demand_requests SET updated_at = NOW() - INTERVAL '31 days' WHERE status = 'withdrawn';
UPDATE demand_requests SET updated_at = NOW() - INTERVAL '13 months' WHERE requester_user_id = '00000000-0000-0000-0000-0000000000c9';
SELECT pg_temp.check(purge_demand_requests() = 8, 'purged withdrawn + old');
DELETE FROM auth.users WHERE id = '00000000-0000-0000-0000-0000000000c4';
SELECT pg_temp.check(NOT EXISTS (SELECT 1 FROM demand_requests WHERE requester_user_id = '00000000-0000-0000-0000-0000000000c4'), 'cascade on account delete');
SET ROLE authenticated;
SELECT pg_temp.expect_error($$SELECT purge_demand_requests()$$, 'permission denied');
RESET ROLE;

-- 9. 멀리 있는 학원(셔틀): 거리 제한 없이 받고 거리를 남긴다. 이름 찾기
SET ROLE anon;
SELECT pg_temp.check((SELECT COUNT(*) FROM search_demand_providers('먼학원', 'B000003979')) = 1, 'anon can search, out-of-scope city excluded');
SELECT pg_temp.check((SELECT provider_key FROM search_demand_providers('먼학원', 'B000003979')) = 'neis:FAR-1', 'far academy found');
SELECT pg_temp.check((SELECT distance_m FROM search_demand_providers('먼학원', 'B000003979')) > 3000, 'distance returned');
SELECT pg_temp.check((SELECT COUNT(*) FROM search_demand_providers('학원', 'B000003979')) = 7, 'substring match, both cities');
SELECT pg_temp.check((SELECT name FROM search_demand_providers('학원', 'B000003979') LIMIT 1) = '학원2', 'prefix match first');
SELECT pg_temp.check((SELECT COUNT(*) FROM search_demand_providers('%', 'B000003979')) = 0, 'one char returns nothing');
SELECT pg_temp.check((SELECT COUNT(*) FROM search_demand_providers('%_', 'B000003979')) = 1, 'wildcards are literal');
SELECT pg_temp.check((SELECT COUNT(*) FROM search_demand_providers('먼학원', 'B000001838')) = 0, 'non-pilot school returns nothing');
RESET ROLE;
SET ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000c5', FALSE);
SELECT submit_demand_request((SELECT jsonb_set(j, '{providers}', '["neis:FAR-1"]') FROM sample));
SELECT pg_temp.check(((my_demand_requests('B000003979')->0->>'distance_m'))::INT > 3000, 'far academy accepted with distance');
RESET ROLE;

\echo '49 demand requests: all checks passed'
