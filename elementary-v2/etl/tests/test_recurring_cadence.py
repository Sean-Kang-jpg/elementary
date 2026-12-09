"""Daily start, due judgment and the read-only stale-row rehearsal (강비서 #52)."""

from __future__ import annotations

import io
import json
import sys
import tempfile
import unittest
from contextlib import redirect_stdout
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest.mock import patch

ETL_DIR = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ETL_DIR))
sys.path.insert(0, str(ETL_DIR.parent))

import check_etl_watch as watch  # noqa: E402
import run_due_etl as due  # noqa: E402
import run_recurring_etl as recurring  # noqa: E402

KST = timezone(timedelta(hours=9))
UTC = timezone.utc


def schedule(source: str, cadence: str, next_due: datetime | None) -> dict:
    return {
        "source_name": source,
        "cadence_unit": cadence,
        "cadence_value": 1,
        "next_due_at": next_due.isoformat() if next_due else None,
        "last_success_at": None,
    }


class EffectiveDueTest(unittest.TestCase):
    def test_monthly_waits_for_the_second_at_three_kst(self) -> None:
        first = datetime(2027, 1, 1, tzinfo=KST)  # what next_due_after stores
        self.assertEqual(due.effective_due(first, "monthly"), datetime(2027, 1, 2, 3, tzinfo=KST))

    def test_monthly_due_later_in_the_month_is_unchanged(self) -> None:
        late = datetime(2026, 12, 3, tzinfo=KST)
        self.assertEqual(due.effective_due(late, "monthly"), late)

    def test_other_cadences_and_missing_dates_are_unchanged(self) -> None:
        moment = datetime(2027, 1, 1, tzinfo=KST)
        self.assertEqual(due.effective_due(moment, "daily"), moment)
        self.assertEqual(due.effective_due(moment, "annual"), moment)
        self.assertIsNone(due.effective_due(None, "monthly"))


class DueGroupsTest(unittest.TestCase):
    def groups_at(self, now: datetime, rows: list[dict]) -> list[str]:
        with patch.object(due.recurring, "request_json", return_value=rows), redirect_stdout(io.StringIO()):
            return due.due_groups("u", "k", set(), now=now)

    def rows(self) -> list[dict]:
        first = datetime(2027, 1, 1, tzinfo=KST)
        return [
            schedule("kapt-basic", "monthly", first),
            schedule("neis-academy", "monthly", first),
            schedule("schoolinfo-basic", "annual", datetime(2027, 10, 1, tzinfo=KST)),
            schedule("schoolinfo-grade-students", "annual", datetime(2027, 10, 1, tzinfo=KST)),
        ]

    def test_daily_start_on_the_first_runs_nothing(self) -> None:
        # 03:15 KST on Jan 1: before the Windows task has uploaded this month's files.
        self.assertEqual(self.groups_at(datetime(2026, 12, 31, 18, 15, tzinfo=UTC), self.rows()), [])

    def test_daily_start_on_the_second_runs_the_monthly_groups(self) -> None:
        self.assertEqual(
            self.groups_at(datetime(2027, 1, 1, 18, 15, tzinfo=UTC), self.rows()),
            ["apartment", "academy"],
        )

    def test_a_skipped_or_failed_day_is_picked_up_the_next_day(self) -> None:
        # GitHub skipped Jan 2 (or it failed and wrote nothing): Jan 3 still finds it due.
        self.assertEqual(
            self.groups_at(datetime(2027, 1, 2, 18, 15, tzinfo=UTC), self.rows()),
            ["apartment", "academy"],
        )

    def test_a_daily_source_runs_every_day(self) -> None:
        rows = [schedule("kapt-basic", "daily", datetime(2027, 1, 1, 3, tzinfo=KST))]
        self.assertEqual(self.groups_at(datetime(2026, 12, 31, 18, 15, tzinfo=UTC), rows), ["apartment"])

    def test_the_log_names_every_source_and_its_state(self) -> None:
        out = io.StringIO()
        with patch.object(due.recurring, "request_json", return_value=self.rows()), redirect_stdout(out):
            due.due_groups("u", "k", set(), now=datetime(2027, 1, 1, 18, 15, tzinfo=UTC))
        log = out.getvalue()
        self.assertIn("kapt-basic: monthlyx1", log)
        self.assertIn("schoolinfo-basic: annualx1", log)
        self.assertIn("-> waiting", log)
        self.assertIn("-> due", log)


class QuietDayTest(unittest.TestCase):
    def test_nothing_due_writes_nothing(self) -> None:
        with (
            patch.object(sys, "argv", ["run_due_etl.py", "--apply"]),
            patch.object(due.uploader, "credentials", return_value=("u", "k")),
            patch.object(due, "due_groups", return_value=[]),
            patch.object(due, "run_maintenance") as maintenance,
            patch.object(due, "run_academy_guard") as guard,
            patch.object(due, "run_script") as run_script,
            redirect_stdout(io.StringIO()),
        ):
            due.main()
        maintenance.assert_not_called()
        guard.assert_not_called()
        run_script.assert_not_called()

    def test_rehearsal_asks_for_the_stale_row_report(self) -> None:
        invocations: list[tuple[str, ...]] = []
        with (
            patch.object(due, "build_manifest", return_value=Path("runtime.json")),
            patch.object(due, "run_script", side_effect=lambda *parts: invocations.append(parts)),
        ):
            due.execute_group("apartment", False, max_attempts=1, retry_delay=0)
        self.assertIn("--check-stale", invocations[0])
        self.assertNotIn("--apply", invocations[0])


class StaleRehearsalTest(unittest.TestCase):
    def loaded(self) -> list:
        return [("apartment_complex_master", ("canonical_complex_id",),
                 [{"canonical_complex_id": f"KAPT:{n}"} for n in range(100)])]

    def run_report(self, remote: set) -> dict:
        with (
            tempfile.TemporaryDirectory() as folder,
            patch.object(recurring, "RUNTIME_DIR", Path(folder)),
            patch.object(recurring.uploader, "credentials", return_value=("u", "k")),
            patch.object(recurring, "remote_scope_keys", return_value=remote),
            # The read an apply would make to find changed rows: 3 of 100 differ.
            patch.object(recurring, "rows_to_write",
                         side_effect=lambda url, key, loaded, regions: [(t, k, r[:3]) for t, k, r in loaded]),
            patch.object(recurring, "request_json") as request,
            redirect_stdout(io.StringIO()),
        ):
            report = recurring.rehearse_stale_rows(self.loaded(), ["서울특별시"], "capital")
            written = json.loads(next(Path(folder).glob("recurring_stale_capital_*.json")).read_text(encoding="utf-8"))
            request.assert_not_called()  # read only: remote_scope_keys is the only read
        self.assertEqual(report, written)
        return report

    def test_counts_rows_an_apply_would_delete(self) -> None:
        remote = {(f"KAPT:{n}",) for n in range(100)} | {("APT:old1",), ("APT:old2",)}
        report = self.run_report(remote)
        self.assertEqual(report["stale_rows"], {"apartment_complex_master": 2})
        self.assertEqual(report["rows_to_write"], {"apartment_complex_master": [3, 100]})
        self.assertEqual(report["examples"]["apartment_complex_master"], ["APT:old1", "APT:old2"])

    def test_over_the_cap_fails_like_the_apply(self) -> None:
        remote = {(f"OLD:{n}",) for n in range(11)}
        with self.assertRaisesRegex(RuntimeError, "nothing was deleted"):
            self.run_report(remote)

    def test_a_read_timeout_is_recorded_not_fatal(self) -> None:
        with (
            tempfile.TemporaryDirectory() as folder,
            patch.object(recurring, "RUNTIME_DIR", Path(folder)),
            patch.object(recurring.uploader, "credentials", return_value=("u", "k")),
            patch.object(recurring, "remote_scope_keys", side_effect=RuntimeError("HTTP 500: 57014")),
            redirect_stdout(io.StringIO()),
        ):
            report = recurring.rehearse_stale_rows(self.loaded(), ["서울특별시"], "capital")
        self.assertIn("57014", report["error"])
        self.assertNotIn("stale_rows", report)


class WatchdogTest(unittest.TestCase):
    now = datetime(2027, 1, 5, 1, 0, tzinfo=UTC)  # 10:00 KST

    def test_a_recent_scheduled_start_is_fine(self) -> None:
        runs = [{"created_at": "2027-01-04T18:20:00Z"}]
        self.assertEqual(watch.workflow_problems({"state": "active"}, runs, self.now, timedelta(hours=50)), [])

    def test_two_missed_days_are_reported(self) -> None:
        runs = [{"created_at": "2027-01-02T18:20:00Z"}]
        problems = watch.workflow_problems({"state": "active"}, runs, self.now, timedelta(hours=50))
        self.assertEqual(len(problems), 1)
        self.assertIn("2027-01-02T18:20:00+00:00", problems[0])

    def test_no_scheduled_run_and_a_disabled_workflow_are_reported(self) -> None:
        problems = watch.workflow_problems({"state": "disabled_inactivity"}, [], self.now, timedelta(hours=50))
        self.assertEqual(len(problems), 2)
        self.assertIn("disabled_inactivity", problems[0])

    def test_a_monthly_source_overdue_past_grace_is_reported(self) -> None:
        rows = [
            # Due Jan 1, runs from Jan 2 03:00 KST: 2 days 7 hours late on Jan 4, inside grace.
            schedule("kapt-basic", "monthly", datetime(2027, 1, 1, tzinfo=KST)),
            # Due Dec 1, never refreshed: a month late.
            schedule("neis-academy", "monthly", datetime(2026, 12, 1, tzinfo=KST)),
            schedule("schoolinfo-basic", "annual", datetime(2027, 10, 1, tzinfo=KST)),
            schedule("hakgudo-polygons", "manual", None),
            schedule("new-source", "daily", None),
        ]
        now = datetime(2027, 1, 4, 1, 0, tzinfo=UTC)
        problems = watch.schedule_problems(rows, now)
        self.assertEqual(len(problems), 1)
        self.assertIn("neis-academy", problems[0])

    def test_a_daily_source_has_two_days_of_grace(self) -> None:
        late = [schedule("daily-src", "daily", self.now - timedelta(days=2, hours=1))]
        fine = [schedule("daily-src", "daily", self.now - timedelta(days=1))]
        self.assertEqual(len(watch.schedule_problems(late, self.now)), 1)
        self.assertEqual(watch.schedule_problems(fine, self.now), [])


class SchoolOnlyRunTest(unittest.TestCase):
    def run_groups(self, groups: list[str]) -> tuple:
        with (
            patch.object(sys, "argv", ["run_due_etl.py", "--rehearse"]),
            patch.object(due.uploader, "credentials", return_value=("u", "k")),
            patch.object(due, "due_groups", return_value=groups),
            patch.object(due, "RunLock"),
            patch.object(due, "production_scopes", return_value=[(["서울특별시"], "capital")]),
            patch.object(due, "ensure_schoolinfo"),
            patch.object(due, "ensure_kapt") as kapt,
            patch.object(due, "restore_apartment_supplement") as supplement,
            patch.object(due, "execute_group"),
            patch.object(due, "publish_public_keys"),
            patch.object(due, "run_script"),
            patch.object(due, "run_academy_guard"),
            redirect_stdout(io.StringIO()),
        ):
            due.main()
        return kapt, supplement

    def test_a_school_only_run_has_k_apt_and_the_supplement(self) -> None:
        kapt, supplement = self.run_groups(["school"])
        kapt.assert_called_once()
        supplement.assert_called_once_with("u", "k")

    def test_an_academy_only_run_builds_no_scope(self) -> None:
        kapt, supplement = self.run_groups(["academy"])
        kapt.assert_not_called()
        supplement.assert_not_called()

    def test_ensure_kapt_fetches_only_when_missing(self) -> None:
        with tempfile.TemporaryDirectory() as folder, patch.object(due, "OUTPUT_DIR", Path(folder)), \
                patch.object(due, "collect_apartment") as collect, redirect_stdout(io.StringIO()):
            due.ensure_kapt()
            collect.assert_called_once()
            (Path(folder) / "kapt_basic_20261127.csv").write_text("x", encoding="utf-8")
            due.ensure_kapt()
            collect.assert_called_once()


if __name__ == "__main__":
    unittest.main()
