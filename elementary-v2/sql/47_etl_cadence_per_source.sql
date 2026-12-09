-- 47: 소스별 갱신 주기 (2026-12-09, 대표 결정) — 운영 미적용, 승인 대기
--
-- DB 부하를 줄이려고 갱신 주기를 소스별로 나눈다. 값만 바꾸고 표 구조는 그대로다.
--   학교·학급(schoolinfo-basic, schoolinfo-grade-students)  annual  -> 6개월(6월·12월)
--   아파트(kapt-basic)                                      monthly -> 6개월(6월·12월)
--   학교 가정통신문(school-notices, 새 행)                   3개월(3·6·9·12월), 손으로 갱신
--   학원(neis-academy)                                      monthly 그대로(제안만, 보고서 참고)
--
-- 'monthly' + cadence_value N은 달력에 맞춘다(run_recurring_etl.next_due_after): 성공한 달
-- 다음부터 월 번호가 N의 배수인 첫 달 1일 0시(KST). 6이면 6월·12월, 3이면 3·6·9·12월.
-- 그 달 2일 03:00 KST부터 실행된다(run_due_etl.effective_due, 1일 21시 Windows 작업 뒤).
-- 아파트와 학교가 같은 달이라 한 번의 범위 빌드로 둘 다 갱신한다(run_due_etl.scope_passes).
--
-- 다음 실행: 아파트·학교 2027-06-02 03:15 KST(06-01 0시 기한), 학원 2027-01-02(그대로),
-- 가정통신문 2027-03-01 알림(손으로: 감시 워크플로가 etl-reminder 이슈를 연다).
-- 12-02/03 적용으로 아파트·학교는 이번 12월 몫을 이미 마쳤으므로 12월에 다시 돌지 않는다.
--
-- school-notices는 정기 ETL이 실행하지 않는다(run_due_etl.MANUAL_SOURCES). 추출·검수 뒤
-- load_school_afterschool.py / load_school_day_estimates.py --apply가 next_due_at을 옮긴다.
-- 마지막 적재는 2026-11-18(방과후 영통·하남·동탄).
--
-- 코드보다 먼저 적용하면: 지금 운영 코드의 next_due_after는 monthly N을 'N달 뒤 1일'로 계산하므로
-- 6월 1일 기한은 같고, 다음 기한만 달력에 맞지 않는다. 코드(PR) 병합 뒤 적용을 권장한다.
-- 적용 전에 지금 값을 남겨 둔다(되돌리기에 필요):
--   SELECT schedule_id, cadence_unit, cadence_value, max_age_hours, next_due_at, owner_note FROM etl_schedules;
-- 되돌리기: 아래 '되돌리기' 블록에 그 값을 넣는다.

BEGIN;

UPDATE etl_schedules
SET cadence_unit = 'monthly',
    cadence_value = 6,
    max_age_hours = 4560,          -- 190일: 반기 + 여유
    next_due_at = TIMESTAMPTZ '2027-06-01 00:00:00+09',
    owner_note = COALESCE(owner_note || ' / ', '') || '2026-12-09 반기(6·12월)로 변경',
    updated_at = NOW()
WHERE source_name IN ('kapt-basic', 'schoolinfo-basic', 'schoolinfo-grade-students')
  AND NOT (cadence_unit = 'monthly' AND cadence_value = 6);

INSERT INTO etl_schedules (
    schedule_id, source_name, display_name, data_domain, cadence_unit,
    cadence_value, max_age_hours, scope_regions, enabled,
    last_success_at, next_due_at, owner_note
)
VALUES (
    'school-notices-quarterly', 'school-notices', '학교 가정통신문(방과후·하교 시각)', 'school', 'monthly',
    3, 2400,                       -- 100일: 분기 + 여유
    (SELECT scope_regions FROM etl_schedules WHERE source_name = 'kapt-basic'),
    TRUE,
    TIMESTAMPTZ '2026-11-18 00:00:00+09', TIMESTAMPTZ '2027-03-01 00:00:00+09',
    '손으로 추출·검수·적재(load_school_afterschool, load_school_day_estimates). 정기 ETL은 실행하지 않고 감시가 알린다'
)
ON CONFLICT (schedule_id) DO UPDATE
SET display_name = EXCLUDED.display_name,
    cadence_unit = EXCLUDED.cadence_unit,
    cadence_value = EXCLUDED.cadence_value,
    max_age_hours = EXCLUDED.max_age_hours,
    owner_note = EXCLUDED.owner_note,
    updated_at = NOW();

COMMIT;

-- 확인
--   SELECT source_name, cadence_unit, cadence_value, next_due_at AT TIME ZONE 'Asia/Seoul' AS next_due_kst, enabled
--   FROM etl_schedules ORDER BY source_name;
-- 기대: kapt-basic·schoolinfo-* monthly 6 2027-06-01, neis-academy monthly 1 2027-01-01,
--       school-notices monthly 3 2027-03-01, hakgudo-polygons·molit-apartment-trade 꺼짐.
--
-- 되돌리기
--   BEGIN;
--   UPDATE etl_schedules SET cadence_unit = 'monthly', cadence_value = 1, max_age_hours = <적용 전>,
--          next_due_at = <적용 전>, owner_note = <적용 전>, updated_at = NOW()
--    WHERE source_name = 'kapt-basic';
--   UPDATE etl_schedules SET cadence_unit = 'annual', cadence_value = 1, max_age_hours = <적용 전>,
--          next_due_at = <적용 전>, owner_note = <적용 전>, updated_at = NOW()
--    WHERE source_name IN ('schoolinfo-basic', 'schoolinfo-grade-students');
--   DELETE FROM etl_schedules WHERE schedule_id = 'school-notices-quarterly';
--   COMMIT;
