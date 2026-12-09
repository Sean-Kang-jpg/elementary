"""Watch the recurring ETL from the outside: did it start, and is every source fresh?

Run by .github/workflows/etl-watchdog.yml once a day, read only. The recurring
workflow opens an issue when it fails, but not when it never runs: GitHub delays
scheduled starts (2026-12-02's started 21 hours late) and can drop them, and it
disables a public repository's schedules after 60 days without activity. This
checks three things and writes the problems, if any, for the workflow to file:

1. the recurring workflow is still enabled;
2. it started from its schedule within the last ``--max-gap-hours`` (it starts on
   the 2nd of each month and every Monday, so 9 days covers one missed start);
3. no enabled etl_schedules source is past its due time by more than its grace,
   so a run that starts but never refreshes a source - held, failing, or
   skipping it - is caught too. A source the recurring run executes has a week
   and a day, one weekly start plus a delayed one, since 2026-12 (SQL 47).

Sources a person refreshes by hand (``run_due_etl.MANUAL_SOURCES``: the
quarterly school notices) are not failures when due. They are written as
``reminders``, which the workflow files once as an ``etl-reminder`` issue.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import urllib.request
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

if __package__ in (None, ""):  # `python etl/check_etl_watch.py`
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
    sys.path.insert(0, str(Path(__file__).resolve().parent))

import run_due_etl as due  # noqa: E402
import upload_operational_masters as uploader  # noqa: E402

WORKFLOW = "etl-recurring.yml"
GRACE = {"daily": timedelta(days=2)}
# The recurring workflow starts on the 2nd and every Monday (etl-recurring.yml):
# a due source waits at most a week for a start, and GitHub has delayed one by a day.
DEFAULT_GRACE = timedelta(days=8)
# A manual source is a reminder from its due date; it is overdue a month later.
MANUAL_GRACE = timedelta(days=30)


def github_json(path: str) -> Any:
    request = urllib.request.Request(
        f"{os.environ.get('GITHUB_API_URL', 'https://api.github.com')}{path}",
        headers={
            "Accept": "application/vnd.github+json",
            "Authorization": f"Bearer {os.environ['GITHUB_TOKEN']}",
            "X-GitHub-Api-Version": "2022-11-28",
        },
    )
    with urllib.request.urlopen(request, timeout=30) as response:
        return json.loads(response.read())


def workflow_problems(workflow: dict[str, Any], runs: list[dict[str, Any]], now: datetime,
                      max_gap: timedelta) -> list[str]:
    problems = []
    if workflow.get("state") != "active":
        problems.append(f"정기 ETL 워크플로가 꺼져 있습니다(state={workflow.get('state')}). Actions 화면에서 다시 켜야 합니다.")
    starts = [due.parse_timestamp(run.get("created_at")) for run in runs]
    latest = max((start for start in starts if start), default=None)
    if latest is None or now - latest > max_gap:
        seen = latest.isoformat() if latest else "기록 없음"
        problems.append(
            f"예약 실행이 {max_gap.total_seconds() / 3600:.0f}시간 넘게 시작되지 않았습니다(마지막 예약 시작 {seen}). "
            "GitHub가 예약을 건너뛰었을 수 있습니다. workflow_dispatch로 rehearse부터 돌려 보세요."
        )
    return problems


def manual_reminders(schedules: list[dict[str, Any]], now: datetime) -> list[str]:
    """Hand-refreshed sources that are due: one line each, for the reminder issue."""
    reminders = []
    for row in schedules:
        if row["source_name"] not in due.MANUAL_SOURCES:
            continue
        runs_from = due.parse_timestamp(row.get("next_due_at"))
        if runs_from is None or runs_from > now:
            continue
        late = now - runs_from
        reminders.append(
            f"`{row['source_name']}` 갱신 차례입니다(예정 {runs_from.date().isoformat()}, "
            f"마지막 {row.get('last_success_at') or '없음'}"
            + (f", {late.days}일 지남" if late > MANUAL_GRACE else "")
            + "). 가정통신문·공시 문서를 추출·검수해 load_school_afterschool / "
            "load_school_day_estimates로 --apply하면 다음 분기로 넘어갑니다."
        )
    return reminders


def schedule_problems(schedules: list[dict[str, Any]], now: datetime) -> list[str]:
    problems = []
    for row in schedules:
        cadence = row.get("cadence_unit")
        if cadence == "manual" or row["source_name"] in due.MANUAL_SOURCES:
            continue
        runs_from = due.effective_due(due.parse_timestamp(row.get("next_due_at")), cadence)
        if runs_from is None:
            continue  # due now and never run: the next start takes it
        overdue = now - runs_from
        if overdue > GRACE.get(cadence, DEFAULT_GRACE):
            problems.append(
                f"`{row['source_name']}`({cadence}) 갱신이 {overdue.days}일 밀렸습니다: "
                f"실행 가능 {runs_from.isoformat()}, 마지막 성공 {row.get('last_success_at') or '없음'}."
            )
    return problems


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--repo", default=os.environ.get("GITHUB_REPOSITORY"))
    # Starts: the 2nd of each month and every Monday. 9 days is one missed start.
    parser.add_argument("--max-gap-hours", type=float, default=9 * 24)
    parser.add_argument("--output", type=Path, default=due.RUNTIME_DIR / "etl_watch.json")
    args = parser.parse_args()
    now = datetime.now(timezone.utc)

    workflow = github_json(f"/repos/{args.repo}/actions/workflows/{WORKFLOW}")
    runs = github_json(f"/repos/{args.repo}/actions/workflows/{WORKFLOW}/runs?event=schedule&per_page=10")
    problems = workflow_problems(workflow, runs.get("workflow_runs", []), now,
                                 timedelta(hours=args.max_gap_hours))
    url, key = uploader.credentials()
    schedules = due.fetch_schedules(url, key)
    due.print_schedules(schedules, now)
    problems += schedule_problems(schedules, now)
    reminders = manual_reminders(schedules, now)

    report = {"checked_at": now.isoformat(), "problems": problems, "reminders": reminders}
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps(report, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
