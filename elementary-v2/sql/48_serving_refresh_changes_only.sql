-- 48: serving 갱신이 바뀐 행만 쓰기 (2026-12-09) — 운영 미적용, 승인 대기
--
-- refresh_school_apartment_serving()은 SQL 09부터 표 전체를 DELETE + INSERT 한다(약 4.9만 행).
-- 정기 apply는 범위마다 한 번씩 불러 2026-12-02 실행에서 14번, 약 69만 행을 지우고 다시 썼고,
-- 그 자리가 SQL 42 공간 회수(serving만 34.1 MB)의 가장 큰 몫이었다.
--
-- 이 판은 같은 결과를 만들되 다른 행만 쓴다:
--   1. SQL 44와 같은 질의로 새 serving을 임시 표에 만든다(updated_at 제외).
--   2. 새 결과에 없는 행만 지운다.
--   3. 새 행은 넣고, 있는 행은 값이 다를 때만 고친다(updated_at은 고친 행만 NOW()).
-- 화면이 읽는 값은 전과 같다. updated_at은 '마지막으로 다시 만든 때'에서 '마지막으로 바뀐 때'가 된다
-- (앱은 serving.updated_at을 읽지 않는다).
--
-- refresh_school_apartment_serving_changes()가 (inserted, updated, deleted, total)을 돌려주고,
-- 옛 이름 refresh_school_apartment_serving()은 그것을 불러 total을 돌려준다 — 공개 키 발급
-- (publish_apartment_public_keys.py)과 손 실행(run_sql.py)도 그대로 바뀐 행만 쓴다.
-- 정기 ETL(run_recurring_etl.refresh_serving_changes)은 새 함수가 없으면(PGRST202) 옛 전체
-- 재작성으로 돌아가므로, 코드 병합과 이 SQL 적용의 순서는 상관없다.
--
-- 잠금: 전과 같은 advisory lock, statement_timeout 5분(SQL 40). 전체 재작성보다 쓰기가 적어
-- 짧아진다. 첫 실행은 updated_at 말고는 같은 행이 대부분이라 0에 가깝게 쓴다.
--
-- 실행: SQL 편집기에서 한 번. 확인:
--   SELECT * FROM refresh_school_apartment_serving_changes();   -- 적용 직후 inserted/updated/deleted 0 기대
--   SELECT count(*) FROM school_apartment_serving;               -- total과 같다
-- 되돌리기: SQL 44를 다시 실행(옛 함수 본문), 그리고
--   DROP FUNCTION IF EXISTS refresh_school_apartment_serving_changes();

BEGIN;

CREATE OR REPLACE FUNCTION refresh_school_apartment_serving_changes()
RETURNS TABLE (inserted INTEGER, updated INTEGER, deleted INTEGER, total INTEGER)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
SET statement_timeout = '5min'
AS $$
BEGIN
    PERFORM pg_advisory_xact_lock(hashtext('refresh_school_apartment_serving'));

    DROP TABLE IF EXISTS pg_temp.serving_next;
    -- Named columns: the query's expressions (MIN, jsonb_agg, CASE) carry no names of their own.
    CREATE TEMP TABLE serving_next (
        school_id, school_name, canonical_complex_id, complex_public_key, apt_cd_list, complex_name,
        road_address, region, district, latitude, longitude, households,
        building_count, use_approval_year, parking_total, parking_ground, parking_underground, parking_per_household,
        sale_households, rental_units_total, public_rental_units, private_rental_units, public_rental_ratio, assignment_rank,
        assignment_roles, confidence, review_required, pipeline_version
    ) ON COMMIT DROP AS
    -- One key per complex, not per school row (SQL 44). The MIN is taken over
    -- exactly the rows the insert below publishes, so a complex whose rows all
    -- carried the same key keeps it.
    WITH complex_keys AS (
        SELECT
            units.canonical_complex_id,
            MIN(COALESCE(slug_keys.superseded_by, slug_keys.public_key)) AS public_key
        FROM apartment_assignment_schools AS links
        JOIN apartment_assignment_units AS units
          ON units.apt_cd = links.apt_cd
        JOIN school_master AS schools
          ON schools.school_id = links.school_id
        JOIN apartment_complex_master AS complexes
          ON complexes.canonical_complex_id = units.canonical_complex_id
        JOIN apartment_public_key_atom AS slug_atoms
          ON slug_atoms.apt_cd = units.apt_cd
        JOIN apartment_public_key AS slug_keys
          ON slug_keys.public_key = slug_atoms.public_key
        WHERE links.assignment_role <> 'optional_one_way'
        GROUP BY units.canonical_complex_id
    )
    SELECT
        links.school_id,
        schools.school_name,
        units.canonical_complex_id,
        -- The complex's key, whichever school this row is for. A superseded
        -- key resolves to its successor (complex_keys above).
        complex_keys.public_key,
        jsonb_agg(DISTINCT links.apt_cd ORDER BY links.apt_cd),
        complexes.complex_name,
        complexes.road_address,
        complexes.region,
        complexes.district,
        complexes.latitude,
        complexes.longitude,
        complexes.households,
        complexes.building_count,
        complexes.use_approval_year,
        complexes.parking_total,
        complexes.parking_ground,
        complexes.parking_underground,
        CASE
            WHEN complexes.households > 0 AND complexes.parking_total IS NOT NULL
            THEN ROUND(complexes.parking_total::NUMERIC / complexes.households, 3)
            ELSE NULL
        END,
        complexes.sale_households,
        complexes.rental_units_total,
        complexes.public_rental_units,
        complexes.private_rental_units,
        complexes.public_rental_ratio,
        MIN(links.assignment_rank),
        jsonb_agg(DISTINCT links.assignment_role ORDER BY links.assignment_role),
        CASE MIN(
            CASE units.confidence
                WHEN 'low' THEN 0
                WHEN 'medium' THEN 1
                WHEN 'high' THEN 2
                ELSE -1
            END
        )
            WHEN 0 THEN 'low'
            WHEN 1 THEN 'medium'
            WHEN 2 THEN 'high'
            ELSE 'unknown'
        END,
        BOOL_OR(units.review_required),
        MAX(units.pipeline_version)
    FROM apartment_assignment_schools AS links
    JOIN apartment_assignment_units AS units
      ON units.apt_cd = links.apt_cd
    JOIN school_master AS schools
      ON schools.school_id = links.school_id
    JOIN apartment_complex_master AS complexes
      ON complexes.canonical_complex_id = units.canonical_complex_id
    -- LEFT so a complex whose key has not been issued yet still publishes its
    -- assignment. Losing an apartment from the map would be a worse failure
    -- than it temporarily having no shareable URL; the audit reports the gap.
    LEFT JOIN complex_keys
      ON complex_keys.canonical_complex_id = units.canonical_complex_id
    -- Optional one-way choices stay in the assignment tables but are not an
    -- assignment, the same rule build_school_apartment_serving() applies.
    WHERE links.assignment_role <> 'optional_one_way'
    GROUP BY
        links.school_id,
        schools.school_name,
        units.canonical_complex_id,
        complex_keys.public_key,
        complexes.complex_name,
        complexes.road_address,
        complexes.region,
        complexes.district,
        complexes.latitude,
        complexes.longitude,
        complexes.households,
        complexes.building_count,
        complexes.use_approval_year,
        complexes.parking_total,
        complexes.parking_ground,
        complexes.parking_underground,
        complexes.sale_households,
        complexes.rental_units_total,
        complexes.public_rental_units,
        complexes.private_rental_units,
        complexes.public_rental_ratio;

    ALTER TABLE serving_next ADD PRIMARY KEY (school_id, canonical_complex_id);

    -- Supabase's safe-update guard requires an explicit predicate; this one is real.
    DELETE FROM school_apartment_serving AS serving
    WHERE NOT EXISTS (
        SELECT 1 FROM serving_next AS next_rows
        WHERE next_rows.school_id = serving.school_id
          AND next_rows.canonical_complex_id = serving.canonical_complex_id
    );
    GET DIAGNOSTICS deleted = ROW_COUNT;

    WITH written AS (
        INSERT INTO school_apartment_serving AS serving (
        school_id,
        school_name,
        canonical_complex_id,
        complex_public_key,
        apt_cd_list,
        complex_name,
        road_address,
        region,
        district,
        latitude,
        longitude,
        households,
        building_count,
        use_approval_year,
        parking_total,
        parking_ground,
        parking_underground,
        parking_per_household,
        sale_households,
        rental_units_total,
        public_rental_units,
        private_rental_units,
        public_rental_ratio,
        assignment_rank,
        assignment_roles,
        confidence,
        review_required,
        pipeline_version,
        updated_at
        )
        SELECT
        school_id,
        school_name,
        canonical_complex_id,
        complex_public_key,
        apt_cd_list,
        complex_name,
        road_address,
        region,
        district,
        latitude,
        longitude,
        households,
        building_count,
        use_approval_year,
        parking_total,
        parking_ground,
        parking_underground,
        parking_per_household,
        sale_households,
        rental_units_total,
        public_rental_units,
        private_rental_units,
        public_rental_ratio,
        assignment_rank,
        assignment_roles,
        confidence,
        review_required,
        pipeline_version,
        NOW()
        FROM serving_next
        ON CONFLICT (school_id, canonical_complex_id) DO UPDATE SET
        school_name = EXCLUDED.school_name,
        complex_public_key = EXCLUDED.complex_public_key,
        apt_cd_list = EXCLUDED.apt_cd_list,
        complex_name = EXCLUDED.complex_name,
        road_address = EXCLUDED.road_address,
        region = EXCLUDED.region,
        district = EXCLUDED.district,
        latitude = EXCLUDED.latitude,
        longitude = EXCLUDED.longitude,
        households = EXCLUDED.households,
        building_count = EXCLUDED.building_count,
        use_approval_year = EXCLUDED.use_approval_year,
        parking_total = EXCLUDED.parking_total,
        parking_ground = EXCLUDED.parking_ground,
        parking_underground = EXCLUDED.parking_underground,
        parking_per_household = EXCLUDED.parking_per_household,
        sale_households = EXCLUDED.sale_households,
        rental_units_total = EXCLUDED.rental_units_total,
        public_rental_units = EXCLUDED.public_rental_units,
        private_rental_units = EXCLUDED.private_rental_units,
        public_rental_ratio = EXCLUDED.public_rental_ratio,
        assignment_rank = EXCLUDED.assignment_rank,
        assignment_roles = EXCLUDED.assignment_roles,
        confidence = EXCLUDED.confidence,
        review_required = EXCLUDED.review_required,
        pipeline_version = EXCLUDED.pipeline_version,
        updated_at = NOW()
        WHERE (
        serving.school_name,
        serving.complex_public_key,
        serving.apt_cd_list,
        serving.complex_name,
        serving.road_address,
        serving.region,
        serving.district,
        serving.latitude,
        serving.longitude,
        serving.households,
        serving.building_count,
        serving.use_approval_year,
        serving.parking_total,
        serving.parking_ground,
        serving.parking_underground,
        serving.parking_per_household,
        serving.sale_households,
        serving.rental_units_total,
        serving.public_rental_units,
        serving.private_rental_units,
        serving.public_rental_ratio,
        serving.assignment_rank,
        serving.assignment_roles,
        serving.confidence,
        serving.review_required,
        serving.pipeline_version
        ) IS DISTINCT FROM (
        EXCLUDED.school_name,
        EXCLUDED.complex_public_key,
        EXCLUDED.apt_cd_list,
        EXCLUDED.complex_name,
        EXCLUDED.road_address,
        EXCLUDED.region,
        EXCLUDED.district,
        EXCLUDED.latitude,
        EXCLUDED.longitude,
        EXCLUDED.households,
        EXCLUDED.building_count,
        EXCLUDED.use_approval_year,
        EXCLUDED.parking_total,
        EXCLUDED.parking_ground,
        EXCLUDED.parking_underground,
        EXCLUDED.parking_per_household,
        EXCLUDED.sale_households,
        EXCLUDED.rental_units_total,
        EXCLUDED.public_rental_units,
        EXCLUDED.private_rental_units,
        EXCLUDED.public_rental_ratio,
        EXCLUDED.assignment_rank,
        EXCLUDED.assignment_roles,
        EXCLUDED.confidence,
        EXCLUDED.review_required,
        EXCLUDED.pipeline_version
        )
        RETURNING (xmax = 0) AS was_inserted
    )
    SELECT count(*) FILTER (WHERE was_inserted), count(*) FILTER (WHERE NOT was_inserted)
    INTO inserted, updated
    FROM written;

    SELECT count(*) INTO total FROM serving_next;
    RETURN NEXT;
END;
$$;

REVOKE ALL ON FUNCTION refresh_school_apartment_serving_changes() FROM PUBLIC;
REVOKE ALL ON FUNCTION refresh_school_apartment_serving_changes() FROM anon;
REVOKE ALL ON FUNCTION refresh_school_apartment_serving_changes() FROM authenticated;
GRANT EXECUTE ON FUNCTION refresh_school_apartment_serving_changes() TO service_role;

COMMENT ON FUNCTION refresh_school_apartment_serving_changes() IS
    'Brings frontend serving rows in line with the operational masters (same rows as SQL 44), deleting, inserting and updating only rows that differ. Returns the counts.';

CREATE OR REPLACE FUNCTION refresh_school_apartment_serving()
RETURNS INTEGER
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
SET statement_timeout = '5min'
AS $$
    SELECT total FROM refresh_school_apartment_serving_changes();
$$;

REVOKE ALL ON FUNCTION refresh_school_apartment_serving() FROM PUBLIC;
REVOKE ALL ON FUNCTION refresh_school_apartment_serving() FROM anon;
REVOKE ALL ON FUNCTION refresh_school_apartment_serving() FROM authenticated;
GRANT EXECUTE ON FUNCTION refresh_school_apartment_serving() TO service_role;

COMMENT ON FUNCTION refresh_school_apartment_serving() IS
    'Refreshes frontend serving rows from the operational masters, writing only rows that differ (SQL 48); returns the row count.';

COMMIT;
