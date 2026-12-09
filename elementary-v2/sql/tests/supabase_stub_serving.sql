-- 로컬 검증용(운영에 적용하지 않는다): SQL 08·44·48을 맨 Postgres에서 돌려 보려고
-- serving이 읽는 운영 마스터의 최소 모양만 만든다. 사용법은 48_serving_refresh_test.sql 머리말.
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon NOLOGIN; END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN CREATE ROLE service_role NOLOGIN BYPASSRLS; END IF;
END;
$$;

CREATE TABLE school_master (
    school_id TEXT PRIMARY KEY,
    school_name TEXT NOT NULL
);
CREATE TABLE apartment_complex_master (
    canonical_complex_id TEXT PRIMARY KEY,
    complex_name TEXT NOT NULL,
    road_address TEXT,
    region TEXT NOT NULL,
    district TEXT,
    latitude DOUBLE PRECISION,
    longitude DOUBLE PRECISION,
    households INTEGER,
    building_count INTEGER,
    use_approval_year INTEGER,
    parking_total INTEGER,
    parking_ground INTEGER,
    parking_underground INTEGER,
    sale_households INTEGER,
    rental_units_total INTEGER,
    public_rental_units INTEGER,
    private_rental_units INTEGER,
    public_rental_ratio NUMERIC(6, 3)
);
CREATE TABLE apartment_assignment_units (
    apt_cd TEXT PRIMARY KEY,
    canonical_complex_id TEXT NOT NULL REFERENCES apartment_complex_master(canonical_complex_id),
    confidence TEXT,
    review_required BOOLEAN NOT NULL DEFAULT FALSE,
    pipeline_version TEXT NOT NULL
);
CREATE TABLE apartment_assignment_schools (
    apt_cd TEXT NOT NULL REFERENCES apartment_assignment_units(apt_cd),
    school_id TEXT NOT NULL REFERENCES school_master(school_id),
    assignment_role TEXT NOT NULL,
    assignment_rank INTEGER NOT NULL,
    PRIMARY KEY (apt_cd, school_id)
);
CREATE TABLE apartment_public_key (
    public_key TEXT PRIMARY KEY,
    superseded_by TEXT REFERENCES apartment_public_key(public_key)
);
CREATE TABLE apartment_public_key_atom (
    public_key TEXT NOT NULL REFERENCES apartment_public_key(public_key),
    apt_cd TEXT NOT NULL,
    PRIMARY KEY (public_key, apt_cd)
);
