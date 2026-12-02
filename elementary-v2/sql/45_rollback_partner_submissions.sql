-- 45 되돌리기. SQL 33은 그대로 둔다(33을 되돌리려면 33을 먼저 쓰는 화면을 끈 뒤 따로).
-- 제출 원본(연락처 포함)이 지워지므로, 남길 것이 있으면 먼저 내보낸다:
--   COPY (SELECT * FROM partner_submissions) TO STDOUT WITH CSV HEADER;
BEGIN;

DO $$
BEGIN
    -- 확장이 없으면 cron.job을 읽을 수 없으니 두 단계로 본다
    IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
        IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'partner-contact-retention') THEN
            PERFORM cron.unschedule('partner-contact-retention');
        END IF;
    END IF;
END;
$$;

DROP FUNCTION IF EXISTS partner_profiles_near_school(TEXT, INTEGER);
DROP FUNCTION IF EXISTS partner_purge_old_contacts();
DROP FUNCTION IF EXISTS partner_admin_unpublish(TEXT, TEXT);
DROP FUNCTION IF EXISTS partner_admin_publish(UUID, JSONB, DATE, TEXT);
DROP FUNCTION IF EXISTS partner_admin_set_status(UUID, TEXT, TEXT);
DROP FUNCTION IF EXISTS partner_require_admin();
DROP FUNCTION IF EXISTS submit_partner_info(JSONB);
DROP FUNCTION IF EXISTS partner_provider_snapshot(TEXT);
DROP FUNCTION IF EXISTS partner_clean_payload(JSONB);
DROP FUNCTION IF EXISTS partner_parse_time(TEXT);

DROP TABLE IF EXISTS provider_change_log;
DROP TABLE IF EXISTS partner_submissions;
DROP TABLE IF EXISTS provider_pickup_stops;
DROP TABLE IF EXISTS provider_transport;

-- 학원 제출로 공개된 반을 내린다(행은 남겨 부모 일정 연결을 보존 — 33 원칙)
UPDATE provider_programs SET status = 'closed', updated_at = NOW()
WHERE source = 'provider_submitted' AND status = 'published';
UPDATE provider_programs SET grade_min = GREATEST(grade_min, 1), grade_max = LEAST(grade_max, 6)
WHERE grade_min = 0 OR grade_max = 7;
ALTER TABLE provider_programs DROP CONSTRAINT IF EXISTS provider_programs_grade_min_check;
ALTER TABLE provider_programs DROP CONSTRAINT IF EXISTS provider_programs_grade_max_check;
ALTER TABLE provider_programs ADD CONSTRAINT provider_programs_grade_min_check CHECK (grade_min BETWEEN 1 AND 6);
ALTER TABLE provider_programs ADD CONSTRAINT provider_programs_grade_max_check CHECK (grade_max BETWEEN 1 AND 6);

-- 목록에 없던 학원(other:)은 제출로만 생겼다. 부모 일정이 가리키지 않으면 지우고, 가리키면 닫는다
UPDATE providers SET status = 'closed' WHERE source = 'provider_submitted';
DELETE FROM providers p WHERE p.source = 'provider_submitted'
  AND NOT EXISTS (SELECT 1 FROM parent_schedule_entries e WHERE e.provider_key = p.provider_key)
  AND NOT EXISTS (SELECT 1 FROM provider_programs g WHERE g.provider_key = p.provider_key)
  AND NOT EXISTS (SELECT 1 FROM frontyard_posts f WHERE f.provider_key = p.provider_key);
ALTER TABLE providers DROP COLUMN IF EXISTS partner_confirmed_on;
-- source 'provider_submitted' 행이 남아 있으면 아래 CHECK가 실패한다 — 그때는 남은 행을 보고 정한다
ALTER TABLE providers DROP CONSTRAINT IF EXISTS providers_source_check;
ALTER TABLE providers ADD CONSTRAINT providers_source_check CHECK (source IN ('public_registry', 'admin_verified'));

COMMIT;
