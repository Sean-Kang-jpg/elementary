-- 49 되돌리기. 부모가 보낸 희망 시간이 모두 지워지므로, 남길 것이 있으면 먼저 집계만 내보낸다
-- (/admin/demand의 CSV — 3명 미만 칸이 숨겨진 값). 원본 행은 내보내지 않는다.
-- 화면(src/utils/demand/pilot.ts의 학교 목록)을 먼저 비운 판을 배포한 뒤 돌린다.
BEGIN;

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
        IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'demand-request-retention') THEN
            PERFORM cron.unschedule('demand-request-retention');
        END IF;
    END IF;
END;
$$;

DROP FUNCTION IF EXISTS purge_demand_requests();
DROP FUNCTION IF EXISTS demand_take_alerts(INTEGER);
DROP FUNCTION IF EXISTS demand_admin_mark_alerts_seen();
DROP FUNCTION IF EXISTS demand_admin_alerts();
DROP FUNCTION IF EXISTS demand_admin_report(TEXT, INTEGER);
DROP FUNCTION IF EXISTS demand_k(BIGINT);
DROP FUNCTION IF EXISTS my_demand_requests(TEXT);
DROP FUNCTION IF EXISTS withdraw_demand_request(UUID[]);
DROP FUNCTION IF EXISTS submit_demand_request(JSONB);
DROP FUNCTION IF EXISTS search_demand_providers(TEXT, TEXT);
DROP FUNCTION IF EXISTS demand_parse_time(TEXT);
DROP FUNCTION IF EXISTS demand_distance_m(DOUBLE PRECISION, DOUBLE PRECISION, DOUBLE PRECISION, DOUBLE PRECISION);
DROP FUNCTION IF EXISTS demand_provider_in_scope(TEXT, TEXT);

DROP TABLE IF EXISTS demand_threshold_hits;
DROP TABLE IF EXISTS demand_alerts;
DROP TABLE IF EXISTS demand_request_slots;
DROP TABLE IF EXISTS demand_requests;
DROP TABLE IF EXISTS demand_pilot_schools;

COMMIT;
