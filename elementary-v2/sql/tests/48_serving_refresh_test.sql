-- SQL 48 로컬 검사(운영에 적용하지 않는다). 빈 Postgres에서:
--   psql -v ON_ERROR_STOP=1 -f sql/tests/supabase_stub_serving.sql -f sql/08_create_school_apartment_serving.sql \
--        -f sql/44_serving_one_key_per_complex.sql -f sql/tests/48_keep_44_reference.sql \
--        -f sql/48_serving_refresh_changes_only.sql \
--        -f sql/tests/48_serving_refresh_test.sql
-- SQL 44의 전체 재작성과 48의 바뀐 행만 쓰기가 같은 serving을 만드는지, 그리고 바뀐 행만 쓰는지 본다.
\set ON_ERROR_STOP 1

INSERT INTO school_master VALUES ('S1', '가초등학교'), ('S2', '나초등학교');
INSERT INTO apartment_complex_master (canonical_complex_id, complex_name, region, district, households, parking_total)
VALUES ('C1', '가단지', '서울특별시', '강남구', 100, 150),
       ('C2', '나단지', '서울특별시', '강남구', 200, NULL),
       ('C3', '다단지', '서울특별시', '서초구', 300, 300);
INSERT INTO apartment_assignment_units VALUES
    ('A1', 'C1', 'high', FALSE, 'v1'), ('A2', 'C2', 'medium', FALSE, 'v1'), ('A3', 'C3', 'high', TRUE, 'v1');
INSERT INTO apartment_assignment_schools VALUES
    ('A1', 'S1', 'primary', 1), ('A2', 'S1', 'primary', 1), ('A2', 'S2', 'joint', 2),
    ('A3', 'S2', 'primary', 1), ('A3', 'S1', 'optional_one_way', 3);
INSERT INTO apartment_public_key VALUES ('0WZRPQNR', NULL), ('1CY9KJAG', NULL);
INSERT INTO apartment_public_key_atom VALUES ('0WZRPQNR', 'A1'), ('1CY9KJAG', 'A2');

-- Old full rebuild (SQL 44 body, kept as a reference copy before 48 replaced it).
SELECT refresh_school_apartment_serving_full_44();
CREATE TEMP TABLE expected_44 AS SELECT * FROM school_apartment_serving;
DO $$
BEGIN
    IF (SELECT count(*) FROM expected_44) <> 4 THEN
        RAISE EXCEPTION 'SQL 44 reference built % rows, expected 4', (SELECT count(*) FROM expected_44);
    END IF;
END $$;

CREATE OR REPLACE FUNCTION pg_temp.assert_counts(label TEXT, got RECORD, i INT, u INT, d INT, t INT) RETURNS VOID
LANGUAGE plpgsql AS $$
BEGIN
    IF (got.inserted, got.updated, got.deleted, got.total) IS DISTINCT FROM (i, u, d, t) THEN
        RAISE EXCEPTION '%: got (%,%,%,%), expected (%,%,%,%)', label,
            got.inserted, got.updated, got.deleted, got.total, i, u, d, t;
    END IF;
END $$;

CREATE OR REPLACE FUNCTION pg_temp.same_as_full(label TEXT) RETURNS VOID
LANGUAGE plpgsql AS $$
DECLARE
    diff INT;
BEGIN
    CREATE TEMP TABLE IF NOT EXISTS changed_now AS SELECT * FROM school_apartment_serving WITH NO DATA;
    TRUNCATE changed_now;
    INSERT INTO changed_now SELECT * FROM school_apartment_serving;
    PERFORM refresh_school_apartment_serving_full_44();
    SELECT count(*) INTO diff FROM (
        (SELECT school_id, canonical_complex_id, complex_public_key, apt_cd_list, complex_name, households,
                parking_per_household, assignment_rank, assignment_roles, confidence, review_required, pipeline_version
         FROM changed_now
         EXCEPT
         SELECT school_id, canonical_complex_id, complex_public_key, apt_cd_list, complex_name, households,
                parking_per_household, assignment_rank, assignment_roles, confidence, review_required, pipeline_version
         FROM school_apartment_serving)
        UNION ALL
        (SELECT school_id, canonical_complex_id, complex_public_key, apt_cd_list, complex_name, households,
                parking_per_household, assignment_rank, assignment_roles, confidence, review_required, pipeline_version
         FROM school_apartment_serving
         EXCEPT
         SELECT school_id, canonical_complex_id, complex_public_key, apt_cd_list, complex_name, households,
                parking_per_household, assignment_rank, assignment_roles, confidence, review_required, pipeline_version
         FROM changed_now)
    ) AS differences;
    IF diff <> 0 THEN
        RAISE EXCEPTION '%: changes-only refresh differs from the full rebuild in % rows', label, diff;
    END IF;
END $$;

DO $$
DECLARE
    result RECORD;
    stamp TIMESTAMPTZ;
BEGIN
    -- 1. Nothing changed since the full rebuild: nothing is written.
    SELECT * INTO result FROM refresh_school_apartment_serving_changes();
    PERFORM pg_temp.assert_counts('unchanged', result, 0, 0, 0, 4);

    -- 2. One master value changes: only that complex's rows are updated.
    SELECT updated_at INTO stamp FROM school_apartment_serving WHERE canonical_complex_id = 'C3';
    UPDATE apartment_complex_master SET households = 120 WHERE canonical_complex_id = 'C1';
    SELECT * INTO result FROM refresh_school_apartment_serving_changes();
    PERFORM pg_temp.assert_counts('one value', result, 0, 1, 0, 4);
    IF (SELECT updated_at FROM school_apartment_serving WHERE canonical_complex_id = 'C3') <> stamp THEN
        RAISE EXCEPTION 'an unchanged row was rewritten';
    END IF;

    -- 3. A link goes, a link comes.
    DELETE FROM apartment_assignment_schools WHERE apt_cd = 'A2' AND school_id = 'S2';
    INSERT INTO apartment_assignment_schools VALUES ('A1', 'S2', 'joint', 2);
    SELECT * INTO result FROM refresh_school_apartment_serving_changes();
    PERFORM pg_temp.assert_counts('link moved', result, 1, 0, 1, 4);

    -- 4. A key is issued for C3: its row updates.
    INSERT INTO apartment_public_key VALUES ('KSQMMEG4', NULL);
    INSERT INTO apartment_public_key_atom VALUES ('KSQMMEG4', 'A3');
    SELECT * INTO result FROM refresh_school_apartment_serving_changes();
    PERFORM pg_temp.assert_counts('key issued', result, 0, 1, 0, 4);

    -- 5. The old name returns the row count and writes nothing more.
    IF refresh_school_apartment_serving() <> 4 THEN
        RAISE EXCEPTION 'refresh_school_apartment_serving() must return the row count';
    END IF;
END $$;

SELECT pg_temp.same_as_full('after the changes');

\echo 'SQL 48 serving refresh: all checks passed'
