"""Load the reviewed "초1 하루 예상" data into the SQL 26 tables. Dry-run by default.

Sources (reviewed, user-confirmed):
  docs/research/audit2/school_day_review_first_pass_20261007.json   grade-1 clocks
  docs/research/audit2/grade1_dismissal_estimates_20261007.json     weekday periods and dismissal
  docs/research/audit2/care_review_first_pass_20261007.json         school care hours

Rows are checked locally against the SQL 26 constraints before anything is sent. `--apply`
needs SUPABASE_URL / SUPABASE_SERVICE_KEY / SUPABASE_ANON_KEY, SQL 26 applied, and upserts
then removes rows from earlier snapshots (same pattern as collect_care_data.py).

    python -m etl.load_school_day_estimates            # dry-run: counts + runtime preview
    python -m etl.load_school_day_estimates --apply
"""
from __future__ import annotations

import argparse
import json
from datetime import date
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[1]
AUDIT2 = ROOT / 'docs/research/audit2'
PREVIEW = ROOT / 'etl/runtime/school_day_estimates_preview.json'
WEEKDAYS = ['월', '화', '수', '목', '금']
SOURCE_YEAR, ENTRY_YEAR = 2026, 2027


def _load(name: str) -> dict:
    return json.loads((AUDIT2 / name).read_text(encoding='utf-8'))


def periods_source_label(used: set[str]) -> str:
    """'NEIS term1_regular+term2_early' style ids -> the wording a parent reads."""
    terms, document = set(), False
    for value in used:
        if value == 'document':
            document = True
            continue
        for window in value.removeprefix('NEIS ').split('+'):
            terms.add('1학기' if window.startswith('term1') else '2학기')
    parts = [f"NEIS {SOURCE_YEAR} 시간표({'·'.join(sorted(terms))})"] if terms else []
    if document:
        parts.append('학교 교육과정 문서')
    return ' + '.join(parts) or '없음'


# Each reviewed set is loaded together. `confirmed` flips only after the user has checked the
# first-pass review; --apply refuses while any set is unconfirmed.
REVIEW_SETS = [
    {'name': 'pilot', 'clock': 'school_day_review_first_pass_20261007.json', 'estimates': 'grade1_dismissal_estimates_20261007.json',
     'care': 'care_review_first_pass_20261007.json', 'reviewed_on': '2026-10-07', 'confirmed': True},
    {'name': 'expansion_seongnam_gangnam3', 'clock': 'school_day_review_expansion_20261008.json',
     'estimates': 'grade1_dismissal_estimates_expansion_20261008.json', 'care': 'care_review_expansion_20261008.json',
     'reviewed_on': '2026-10-08', 'confirmed': True},  # user confirmed 2026-10-08
    # E05 wave 2: Sonnet extraction + validator, rejected items and a 10% sample read from source
    {'name': 'wave2_seoul', 'clock': 'school_day_review_wave2_seoul_20261010.json',
     'estimates': 'grade1_dismissal_estimates_wave2_seoul_20261010.json', 'care': 'care_review_wave2_seoul_20261010.json',
     'reviewed_on': '2026-10-10', 'confirmed': True},  # user confirmed 2026-10-10
    {'name': 'wave3_gyeonggi', 'clock': 'school_day_review_wave3_gyeonggi_20261011.json',
     'estimates': 'grade1_dismissal_estimates_wave3_gyeonggi_20261011.json', 'care': 'care_review_wave3_gyeonggi_20261011.json',
     'reviewed_on': '2026-10-11', 'confirmed': True},  # user confirmed 2026-10-11
    # 어디초 2.0 P2: operating-pilot schools whose 2-가 has no bell schedule, read from the 15-라 plan.
    # Paths are relative to docs/research/audit2, so this set reaches into docs/research/pivot.
    {'name': 'pivot_pilot_15ra', 'clock': '../pivot/p2_school_day_review_pilot_20261021.json',
     'estimates': '../pivot/p2_dismissal_estimates_pilot_20261021.json', 'care': '../pivot/p2_care_review_pilot_20261021.json',
     'clock_source': '학교알리미 15-라 방과후·돌봄 운영 계획 2026년 5월 공시(초1~2 맞춤형 시간표)',
     'reviewed_on': '2026-10-21', 'confirmed': True},  # user confirmed 2026-10-21
    # 어디초 2.0 P2 stage 1 (강남·서초·송파): same 15-라 method, expansion approved by the user 2026-10-21
    {'name': 'pivot_stage1_15ra', 'clock': '../pivot/p2_school_day_review_stage1_20261021.json',
     'estimates': '../pivot/p2_dismissal_estimates_stage1_20261021.json', 'care': '../pivot/p2_care_review_stage1_20261021.json',
     'clock_source': '학교알리미 15-라 방과후·돌봄 운영 계획 2026년 5월 공시(초1~2 맞춤형·돌봄 시간표)',
     'reviewed_on': '2026-10-21', 'confirmed': True},
    # 어디초 2.0 P2 stage 2 (양천·노원): same 15-라 method, expansion approved by the user 2026-10-21
    {'name': 'pivot_stage2_15ra', 'clock': '../pivot/p2_school_day_review_stage2_20261021.json',
     'estimates': '../pivot/p2_dismissal_estimates_stage2_20261021.json', 'care': '../pivot/p2_care_review_stage2_20261021.json',
     'clock_source': '학교알리미 15-라 방과후·돌봄 운영 계획 2026년 5월 공시(초1~2 맞춤형·돌봄 시간표)',
     'reviewed_on': '2026-10-21', 'confirmed': True},
    # 어디초 2.0 P2 stage 3 (수지·동안·광명): same 15-라 method, expansion approved by the user 2026-10-21
    {'name': 'pivot_stage3_15ra', 'clock': '../pivot/p2_school_day_review_stage3_20261021.json',
     'estimates': '../pivot/p2_dismissal_estimates_stage3_20261021.json', 'care': '../pivot/p2_care_review_stage3_20261021.json',
     'clock_source': '학교알리미 15-라 방과후·돌봄 운영 계획 2026년 5월 공시(초1~2 맞춤형·돌봄 시간표)',
     'reviewed_on': '2026-10-21', 'confirmed': True},
    # Seoul schools whose 2-가 had no bell schedule: Sonnet read 15-라 excerpts with a blind control set
    # (docs/research/pivot/P2_SEOUL_DISMISSAL_READING_SPEC_20261112.md); stated times plus the program-start rule
    {'name': 'seoul_15ra_20261112', 'clock': '../pivot/p2_school_day_review_seoul_20261112.json',
     'estimates': '../pivot/p2_dismissal_estimates_seoul_20261112.json', 'care': '../pivot/p2_care_review_seoul_20261112.json',
     'clock_source': '학교알리미 15-라 방과후·돌봄 운영 계획 2026년 5월 공시(초1~2 맞춤형·돌봄 시간표)',
     'reviewed_on': '2026-11-12', 'confirmed': True},  # user confirmed 2026-11-14 (all 131, inferred shown as 추정)
    # Gyeonggi schools without an estimate: same 15-라 excerpt reading, blind control of 28 reviewed Gyeonggi schools
    {'name': 'gyeonggi_15ra_20261114', 'clock': '../pivot/p2_school_day_review_gyeonggi_20261114.json',
     'estimates': '../pivot/p2_dismissal_estimates_gyeonggi_20261114.json', 'care': '../pivot/p2_care_review_gyeonggi_20261114.json',
     'clock_source': '학교알리미 15-라 방과후·돌봄 운영 계획 2026년 5월 공시(초1~2 맞춤형·돌봄 시간표)',
     'reviewed_on': '2026-11-14', 'confirmed': True},  # user confirmed 2026-11-14 (all 185, inferred shown as 추정)
]


def build_rows(snapshot: str, sets: list[dict] | None = None) -> dict[str, list[dict[str, Any]]]:
    days, weekdays, care_rows = [], [], []
    for review_set in sets or REVIEW_SETS:
        _build_set(review_set, snapshot, days, weekdays, care_rows)
    return {'school_day_estimates': days, 'school_day_estimate_weekdays': weekdays, 'school_care_hours': care_rows}


def _build_set(review_set: dict, snapshot: str, days: list, weekdays: list, care_rows: list) -> None:
    review = {s['school_id']: s for s in _load(review_set['clock'])['schools']}
    estimates = _load(review_set['estimates'])
    care = _load(review_set['care'])
    reviewed_on = review_set['reviewed_on']
    for est in estimates['schools']:
        clock = review[est['school_id']]
        sources = periods_source_label({v['periods_source'] for v in est['days'].values() if v['periods_source']})
        days.append({
            'school_id': est['school_id'], 'source_year': SOURCE_YEAR, 'applies_to_entry_year': ENTRY_YEAR,
            'lunch_position': clock['lunch_position'], 'p4_end': clock['p4_end'],
            'lunch_start': clock['lunch'][0], 'lunch_end': clock['lunch'][1], 'p5_end': clock['p5_end'],
            'p5_end_inferred': any(i.startswith('p5_end') for i in clock.get('inferred', [])),
            'clock_source': review_set.get('clock_source', '학교알리미 2-가 학교교육과정 2026년 4월 공시'),
            'periods_source': sources,
            'reviewed_on': reviewed_on, 'snapshot_date': snapshot,
        })
        for index, day in enumerate(WEEKDAYS, 1):
            value = est['days'][day]
            weekdays.append({'school_id': est['school_id'], 'weekday': index, 'periods': value['periods'],
                             'dismissal': value['dismissal'], 'note': value.get('note')})
    for school in care['schools']:
        stated = not school.get('unknown')
        care_rows.append({
            'school_id': school['school_id'], 'source_year': SOURCE_YEAR,
            'status': 'stated' if stated else 'school_check_needed',
            'afternoon_end': school.get('afternoon_end') if stated else None,
            'extended_end': school.get('extended_end') if stated else None,
            'extended_condition': school.get('extended_condition') if stated else None,
            'morning_hours': school.get('morning') if stated else None,
            'grades': school.get('grades') if stated else None,
            # a few schools state care hours only in the 2-가 timetable; their review entry names it
            'source': school.get('source') or '학교알리미 15-라 방과후·돌봄 운영 계획 2026년 5월 공시',
            'reviewed_on': reviewed_on, 'snapshot_date': snapshot,
        })


def violations(rows: dict[str, list[dict[str, Any]]]) -> list[str]:
    """The SQL 26 CHECK constraints, evaluated before upload."""
    problems = []
    day_ids = {r['school_id'] for r in rows['school_day_estimates']}
    for r in rows['school_day_estimates']:
        if r['lunch_position'] not in ('after_p4', 'before_p4'):
            problems.append(f"{r['school_id']}: lunch_position")
        if r['lunch_start'] and r['lunch_end'] and not r['lunch_start'] < r['lunch_end']:
            problems.append(f"{r['school_id']}: lunch order")
    seen = set()
    for r in rows['school_day_estimate_weekdays']:
        key = (r['school_id'], r['weekday'])
        if key in seen:
            problems.append(f'{key}: duplicate weekday')
        seen.add(key)
        if r['school_id'] not in day_ids:
            problems.append(f'{key}: no parent estimate')
        if r['dismissal'] is None and r['note'] != 'school_check_needed':
            problems.append(f'{key}: empty dismissal without school_check_needed')
        if r['note'] == 'school_check_needed' and r['dismissal'] is not None:
            problems.append(f'{key}: school_check_needed with a time')
        if r['note'] not in (None, 'inferred', 'school_check_needed'):
            problems.append(f'{key}: note')
        if r['periods'] is not None and not 1 <= r['periods'] <= 7:
            problems.append(f'{key}: periods')
    for r in rows['school_care_hours']:
        if r['status'] == 'stated' and not r['afternoon_end']:
            problems.append(f"{r['school_id']}: stated without afternoon_end")
        if r['status'] == 'school_check_needed' and (r['afternoon_end'] or r['extended_end']):
            problems.append(f"{r['school_id']}: unknown with hours")
        if r['extended_end'] and r['afternoon_end'] and not r['extended_end'] > r['afternoon_end']:
            problems.append(f"{r['school_id']}: extended_end not after afternoon_end")
    return problems


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('--apply', action='store_true', help='upload after SQL 26 has been applied')
    parser.add_argument('--write-fixture', action='store_true', help='also write src/dev-fixtures/ for the local card (git-ignored)')
    args = parser.parse_args()
    snapshot = date.today().isoformat()
    rows = build_rows(snapshot)
    problems = violations(rows)
    report = {'mode': 'apply' if args.apply else 'dry-run', 'snapshot_date': snapshot,
              'counts': {table: len(items) for table, items in rows.items()}, 'violations': problems}
    PREVIEW.parent.mkdir(parents=True, exist_ok=True)
    PREVIEW.write_text(json.dumps(rows, ensure_ascii=False, indent=1), encoding='utf-8')
    if args.write_fixture and not problems:
        fixture = ROOT / 'src/dev-fixtures/school-day-estimates.json'
        fixture.parent.mkdir(parents=True, exist_ok=True)
        fixture.write_text(json.dumps(rows, ensure_ascii=False), encoding='utf-8')
    report['sets'] = {s['name']: 'confirmed' if s['confirmed'] else 'awaiting user confirmation' for s in REVIEW_SETS}
    if problems:
        print(json.dumps(report, ensure_ascii=False, indent=2))
        raise SystemExit('constraint violations; nothing uploaded')
    if args.apply and not all(s['confirmed'] for s in REVIEW_SETS):
        print(json.dumps(report, ensure_ascii=False, indent=2))
        raise SystemExit('a review set is not user-confirmed; nothing uploaded')
    if args.apply:
        from etl.collect_care_data import credentials, rest
        url, service_key, _ = credentials()
        # parents first (weekdays reference them); dropping an earlier-snapshot parent cascades its weekdays
        for table, conflict in (('school_day_estimates', 'school_id'), ('school_day_estimate_weekdays', 'school_id,weekday'),
                                ('school_care_hours', 'school_id')):
            items = rows[table]
            for start in range(0, len(items), 500):
                rest(url, service_key, f'{table}?on_conflict={conflict}', method='POST', data=items[start:start + 500],
                     headers={'Prefer': 'resolution=merge-duplicates,return=minimal'})
        for table in ('school_day_estimates', 'school_care_hours'):
            rest(url, service_key, f'{table}?snapshot_date=lt.{snapshot}', method='DELETE', headers={'Prefer': 'return=minimal'})
    if args.apply:
        mark_notices_refreshed()
    print(json.dumps(report, ensure_ascii=False, indent=2))


def mark_notices_refreshed() -> None:
    """Move etl_schedules 'school-notices' (quarterly, SQL 47) after a reviewed load.

    The recurring ETL never runs this source; the watchdog reminds when it is due.
    A failure here does not undo the load, so it is reported, not raised.
    """
    import sys
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    try:
        from run_recurring_etl import mark_source_refreshed
        mark_source_refreshed('school-notices')
    except Exception as error:  # the data is already written
        print(f'etl_schedules school-notices not updated: {error}')


if __name__ == '__main__':
    main()
