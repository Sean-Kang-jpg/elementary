-- 48 검사 전용(운영에 적용하지 않는다). 08 → 44 다음, 48 전에 돌린다.
-- SQL 19가 더한 공개 키 칸(08에는 없다)을 붙이고, SQL 44의 전체 재작성 함수를 비교 기준으로 남겨 둔다
-- (48이 같은 이름을 덮어쓰기 전에).
ALTER TABLE school_apartment_serving ADD COLUMN IF NOT EXISTS complex_public_key TEXT;
ALTER FUNCTION refresh_school_apartment_serving() RENAME TO refresh_school_apartment_serving_full_44;
