"""Per-source cadence, changes-only writes and the reclaim rule (owner decision 2026-12-09)."""

from __future__ import annotations

import io
import json
import sys
import tempfile
import unittest
import urllib.parse
from contextlib import redirect_stdout
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest.mock import patch

ETL_DIR = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ETL_DIR))
sys.path.insert(0, str(ETL_DIR.parent))

import check_etl_watch as watch  # noqa: E402
import etl_write_diff as diff  # noqa: E402
import run_academy_refresh as academy  # noqa: E402
import run_due_etl as due  # noqa: E402
import run_recurring_etl as recurring  # noqa: E402

KST = timezone(timedelta(hours=9))
UTC = timezone.utc


class ValuesEqualTest(unittest.TestCase):
    def test_csv_text_against_postgrest_json(self) -> None:
        self.assertTrue(diff.values_equal("12", 12))
        self.assertTrue(diff.values_equal("1.50", 1.5))
        self.assertTrue(diff.values_equal(37.1234567, 37.1234567))
        self.assertTrue(diff.values_equal("true", True))
        self.assertTrue(diff.values_equal(None, None))
        self.assertTrue(diff.values_equal("", None))
        self.assertTrue(diff.values_equal(["A1", "A2"], ["A1", "A2"]))
        self.assertTrue(diff.values_equal('{"a": 1}', {"a": 1}))
        self.assertTrue(diff.values_equal({"학원": 2, "교습소": "1"}, {"교습소": 1, "학원": 2}))

    def test_real_differences(self) -> None:
        self.assertFalse(diff.values_equal("12", 13))
        self.assertFalse(diff.values_equal(1.5, 1.51))
        self.assertFalse(diff.values_equal("가단지", "나단지"))
        self.assertFalse(diff.values_equal(None, 0))
        self.assertFalse(diff.values_equal(0, None))
        self.assertFalse(diff.values_equal(True, False))
        self.assertFalse(diff.values_equal("true", 1))
        self.assertFalse(diff.values_equal(["A1"], ["A1", "A2"]))
        self.assertFalse(diff.values_equal({"a": 1}, {"a": 1, "b": 2}))
        # Two texts that read as the same number are still different text.
        self.assertFalse(diff.values_equal("007", "7"))


class FloatPrecisionTest(unittest.TestCase):
    """2026-12-22: a double precision column reads back with 15 significant digits."""

    def test_digits_postgrest_drops_are_not_a_change(self) -> None:
        self.assertTrue(diff.values_equal(126.84961990208397, 126.849619902084))
        self.assertTrue(diff.values_equal(37.554413085963034, 37.554413085963))
        self.assertTrue(diff.values_equal("37.554413085963034", 37.554413085963))

    def test_a_moved_point_still_is(self) -> None:
        self.assertFalse(diff.values_equal(126.84961990208397, 126.849619902085))
        self.assertFalse(diff.values_equal(37.5544, 37.5545))
        # Integers and text are not rounded.
        self.assertFalse(diff.values_equal(1234567890123456789, 1234567890123456788))
        self.assertFalse(diff.values_equal("126.84961990208397", "126.849619902084"))


class InstitutionOrderTest(unittest.TestCase):
    A = {"key": "neis:B10-1", "name": "가학원", "subjects": ["math"]}
    B = {"key": "dojo:2", "name": "나도장", "subjects": ["sports"]}

    def test_same_institutions_in_another_order_are_not_a_change(self) -> None:
        live = {("X",): {"address_id": "X", "institutions": [self.A, self.B], "longitude": 126.849619902084}}
        rows = [{"address_id": "X", "institutions": json.dumps([self.B, self.A]), "longitude": 126.84961990208397}]
        self.assertEqual(diff.changed_rows(rows, ("address_id",), live), [])

    def test_a_changed_or_missing_institution_is(self) -> None:
        live = {("X",): {"address_id": "X", "institutions": [self.A, self.B]}}
        changed = [{"address_id": "X", "institutions": [self.B, {**self.A, "levels": ["elem"]}]}]
        fewer = [{"address_id": "X", "institutions": [self.B]}]
        twice = [{"address_id": "X", "institutions": [self.A, self.A]}]
        for rows in (changed, fewer, twice):
            self.assertEqual(len(diff.changed_rows(rows, ("address_id",), live)), 1)
        # Order still matters for any other list column.
        self.assertFalse(diff.column_equal("component_apt_ids", ["A1", "A2"], ["A2", "A1"]))

    def test_explain_changes_names_the_columns(self) -> None:
        live = {("X",): {"address_id": "X", "institutions": [self.A], "top_subjects": "수학"},
                ("Y",): {"address_id": "Y", "institutions": [self.A], "top_subjects": "수학"}}
        rows = [{"address_id": "X", "institutions": [self.A, self.B], "top_subjects": "수학"},
                {"address_id": "Y", "institutions": [self.A], "top_subjects": "영어"},
                {"address_id": "Z", "institutions": [], "top_subjects": ""}]
        report = diff.explain_changes(rows, ("address_id",), live)
        self.assertEqual(report["missing_live"], 1)
        self.assertEqual(report["columns"]["institutions"]["rows"], 1)
        self.assertEqual(report["columns"]["institutions"]["item_fields"], {"(item added)": 1})
        self.assertEqual(report["columns"]["top_subjects"]["rows"], 1)


class ChangedRowsTest(unittest.TestCase):
    def test_keeps_new_and_changed_rows_only(self) -> None:
        live = {
            ("C1",): {"canonical_complex_id": "C1", "households": 100, "updated_at": "2026-12-02"},
            ("C2",): {"canonical_complex_id": "C2", "households": 200, "updated_at": "2026-12-02"},
        }
        rows = [
            {"canonical_complex_id": "C1", "households": "100", "updated_at": "2027-06-02"},  # same
            {"canonical_complex_id": "C2", "households": 210, "updated_at": "2027-06-02"},    # changed
            {"canonical_complex_id": "C3", "households": 300},                                 # new
        ]
        changed = diff.changed_rows(rows, ("canonical_complex_id",), live)
        self.assertEqual([row["canonical_complex_id"] for row in changed], ["C2", "C3"])

    def test_a_new_k_apt_date_alone_is_not_a_change(self) -> None:
        live = {("C1",): {"canonical_complex_id": "C1", "households_source": "kapt_2026_11_27",
                          "source_as_of": "2026-11-27"}}
        same = [{"canonical_complex_id": "C1", "households_source": "kapt_2027_05_28", "source_as_of": "2027-05-28"}]
        moved = [{"canonical_complex_id": "C1", "households_source": "base_2024_10", "source_as_of": "2027-05-28"}]
        self.assertEqual(diff.changed_rows(same, ("canonical_complex_id",), live), [])
        self.assertEqual(len(diff.changed_rows(moved, ("canonical_complex_id",), live)), 1)

    def test_a_column_production_lacks_is_a_change(self) -> None:
        live = {("C1",): {"canonical_complex_id": "C1"}}
        rows = [{"canonical_complex_id": "C1", "households": 1}]
        self.assertEqual(len(diff.changed_rows(rows, ("canonical_complex_id",), live)), 1)


class FetchLiveRowsTest(unittest.TestCase):
    def test_pages_and_batches_by_first_key(self) -> None:
        paths: list[str] = []

        def get(path: str) -> list[dict]:
            paths.append(urllib.parse.unquote(path))
            return [{"apt_cd": "A1", "school_id": "S1", "assignment_rank": 1}] if "offset=0" in path else []

        with patch.object(diff, "IN_BATCH", 2):
            found = diff.fetch_live_rows(get, "apartment_assignment_schools", ("apt_cd", "school_id"),
                                         ["assignment_rank"], first_key_values=["A1", "A2", "A3", "A1"])
        self.assertEqual(found, {("A1", "S1"): {"apt_cd": "A1", "school_id": "S1", "assignment_rank": 1}})
        self.assertEqual(len(paths), 2)  # A1,A2 then A3
        self.assertIn('apt_cd=in.("A1","A2")', paths[0])
        self.assertIn("select=apt_cd,school_id,assignment_rank", paths[0])
        self.assertIn("order=apt_cd,school_id", paths[0])

    def test_a_full_page_reads_the_next(self) -> None:
        pages = iter([[{"address_id": str(n)} for n in range(3)], [{"address_id": "x"}]])
        with patch.object(diff, "FETCH_PAGE", 3):
            found = diff.fetch_live_rows(lambda path: next(pages), "academy_address_serving", ("address_id",), [])
        self.assertEqual(len(found), 4)


class LedgerAndReclaimTest(unittest.TestCase):
    def test_ledger_sums_per_table(self) -> None:
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "w.jsonl"
            diff.record_writes("school_master", 3, path)
            diff.record_writes("school_master", 4, path)
            diff.record_writes("academy_address_serving", 0, path)  # nothing written, nothing recorded
            self.assertEqual(diff.load_writes(path), {"school_master": 7})
            diff.reset_ledger(path)
            self.assertEqual(diff.load_writes(path), {})

    def test_tables_to_reclaim(self) -> None:
        writes = {"a": 10, "b": 30, "c": 5, "d": 0}
        sizes = {"a": 100, "b": 100}
        # a: 10% stays; b: 30% is rewritten; c: size unknown, rewritten; d: untouched.
        self.assertEqual(diff.tables_to_reclaim(writes, sizes, ["a", "b", "c", "d"]), ["b", "c"])


class CalendarCadenceTest(unittest.TestCase):
    def due(self, finished: datetime, value: int) -> datetime:
        return recurring.next_due_after(finished, "monthly", value)

    def test_monthly_is_unchanged(self) -> None:
        self.assertEqual(self.due(datetime(2026, 12, 3, 12, tzinfo=KST), 1), datetime(2027, 1, 1, tzinfo=KST))
        self.assertEqual(self.due(datetime(2026, 11, 6, 21, tzinfo=KST), 1), datetime(2026, 12, 1, tzinfo=KST))

    def test_half_yearly_is_june_and_december(self) -> None:
        self.assertEqual(self.due(datetime(2026, 12, 3, tzinfo=KST), 6), datetime(2027, 6, 1, tzinfo=KST))
        self.assertEqual(self.due(datetime(2027, 6, 2, 6, tzinfo=KST), 6), datetime(2027, 12, 1, tzinfo=KST))
        # A June run recovered late in the month does not push December back.
        self.assertEqual(self.due(datetime(2027, 6, 28, tzinfo=KST), 6), datetime(2027, 12, 1, tzinfo=KST))
        # A forced run in between waits for the next aligned month, not six months.
        self.assertEqual(self.due(datetime(2027, 2, 10, tzinfo=KST), 6), datetime(2027, 6, 1, tzinfo=KST))

    def test_quarterly_is_march_june_september_december(self) -> None:
        self.assertEqual(self.due(datetime(2026, 11, 18, tzinfo=KST), 3), datetime(2026, 12, 1, tzinfo=KST))
        self.assertEqual(self.due(datetime(2027, 3, 20, tzinfo=KST), 3), datetime(2027, 6, 1, tzinfo=KST))
        self.assertEqual(self.due(datetime(2027, 12, 5, tzinfo=KST), 3), datetime(2028, 3, 1, tzinfo=KST))

    def test_utc_completion_is_read_in_kst(self) -> None:
        # 2027-05-31 16:00 UTC is June 1 01:00 KST: a June run, next due in December.
        self.assertEqual(self.due(datetime(2027, 5, 31, 16, tzinfo=UTC), 6), datetime(2027, 12, 1, tzinfo=KST))

    def test_the_due_month_starts_on_the_second(self) -> None:
        june = datetime(2027, 6, 1, tzinfo=KST)
        self.assertEqual(due.effective_due(june, "monthly"), datetime(2027, 6, 2, 3, tzinfo=KST))


def schedule(source: str, value: int, next_due: datetime | None, cadence: str = "monthly") -> dict:
    return {"source_name": source, "cadence_unit": cadence, "cadence_value": value,
            "next_due_at": next_due.isoformat() if next_due else None, "last_success_at": None}


class DueAfterSql47Test(unittest.TestCase):
    rows = [
        schedule("kapt-basic", 6, datetime(2027, 6, 1, tzinfo=KST)),
        schedule("schoolinfo-basic", 6, datetime(2027, 6, 1, tzinfo=KST)),
        schedule("schoolinfo-grade-students", 6, datetime(2027, 6, 1, tzinfo=KST)),
        schedule("neis-academy", 1, datetime(2027, 1, 1, tzinfo=KST)),
        schedule("school-notices", 3, datetime(2027, 3, 1, tzinfo=KST)),
    ]

    def groups_at(self, now: datetime) -> list[str]:
        with patch.object(due.recurring, "request_json", return_value=self.rows), redirect_stdout(io.StringIO()):
            return due.due_groups("u", "k", set(), now=now)

    def test_january_runs_the_academy_only(self) -> None:
        self.assertEqual(self.groups_at(datetime(2027, 1, 1, 18, 15, tzinfo=UTC)), ["academy"])

    def test_june_runs_apartment_school_and_academy(self) -> None:
        self.assertEqual(self.groups_at(datetime(2027, 6, 1, 18, 15, tzinfo=UTC)), ["apartment", "school", "academy"])

    def test_school_notices_never_run_in_the_recurring_etl(self) -> None:
        self.assertNotIn("school-notices", {s for sources in due.SOURCE_GROUPS.values() for s in sources})
        # March: the notices are due, but only the (still overdue) academy runs.
        self.assertEqual(self.groups_at(datetime(2027, 3, 2, 18, 15, tzinfo=UTC)), ["academy"])

    def test_apartment_and_school_share_one_build_per_scope(self) -> None:
        self.assertEqual(due.scope_passes(["apartment", "school", "academy"]), ["apartment+school"])
        self.assertEqual(due.scope_passes(["school"]), ["school"])
        self.assertEqual(due.scope_passes(["academy"]), [])

    def test_the_combined_manifest_carries_both_sources(self) -> None:
        kapt = [{"source_name": "kapt-basic"}]
        school = [{"source_name": "schoolinfo-basic"}, {"source_name": "schoolinfo-grade-students"}]
        with (
            tempfile.TemporaryDirectory() as folder,
            patch.object(due, "RUNTIME_DIR", Path(folder)),
            patch.object(due, "collect_apartment", return_value=kapt) as apartment,
            patch.object(due, "collect_school", return_value=school) as collect_school,
        ):
            path = due.build_manifest("apartment+school", ["서울특별시"], "capital")
            manifest = json.loads(path.read_text(encoding="utf-8"))
        apartment.assert_called_once()
        collect_school.assert_called_once()
        self.assertEqual(manifest["scope"]["domains"], ["apartment", "school"])
        self.assertEqual([s["source_name"] for s in manifest["snapshots"]],
                         ["kapt-basic", "schoolinfo-basic", "schoolinfo-grade-students"])

    def test_both_due_builds_each_scope_once(self) -> None:
        with (
            patch.object(sys, "argv", ["run_due_etl.py", "--rehearse"]),
            patch.object(due.uploader, "credentials", return_value=("u", "k")),
            patch.object(due, "due_groups", return_value=["apartment", "school"]),
            patch.object(due, "RunLock"),
            patch.object(due, "production_scopes", return_value=[(["서울특별시"], "capital"), (["부산광역시"], "c10")]),
            patch.object(due, "ensure_schoolinfo"),
            patch.object(due, "ensure_kapt"),
            patch.object(due, "restore_apartment_supplement"),
            patch.object(due, "execute_group") as execute,
            patch.object(due, "publish_public_keys") as keys,
            patch.object(due, "run_academy_guard"),
            redirect_stdout(io.StringIO()),
        ):
            due.main()
        self.assertEqual([c.args[0] for c in execute.call_args_list], ["apartment+school"] * 2)
        keys.assert_called_once_with(False)

    def test_github_output_reports_the_due_groups_and_stops(self) -> None:
        with tempfile.TemporaryDirectory() as folder:
            output = Path(folder) / "out"
            for groups, expected in ((["academy"], "due=true\ngroups=academy\n"), ([], "due=false\ngroups=\n")):
                output.write_text("", encoding="utf-8")
                with (
                    patch.object(sys, "argv", ["run_due_etl.py", "--apply", "--github-output", str(output)]),
                    patch.object(due.uploader, "credentials", return_value=("u", "k")),
                    patch.object(due, "due_groups", return_value=groups),
                    patch.object(due, "RunLock") as lock,
                    redirect_stdout(io.StringIO()),
                ):
                    due.main()
                lock.assert_not_called()
                self.assertEqual(output.read_text(encoding="utf-8"), expected)


class WatchdogCadenceTest(unittest.TestCase):
    def test_a_week_and_a_day_of_grace_for_the_weekly_catch_up(self) -> None:
        # Due June 1, runs from June 2 03:00 KST. On June 9 a missed 2nd is still within
        # reach of the Monday start; on June 11 it is not.
        rows = [schedule("kapt-basic", 6, datetime(2027, 6, 1, tzinfo=KST))]
        self.assertEqual(watch.schedule_problems(rows, datetime(2027, 6, 9, 1, tzinfo=UTC)), [])
        self.assertEqual(len(watch.schedule_problems(rows, datetime(2027, 6, 11, 1, tzinfo=UTC))), 1)

    def test_school_notices_are_a_reminder_not_a_problem(self) -> None:
        rows = [schedule("school-notices", 3, datetime(2027, 3, 1, tzinfo=KST))]
        before = datetime(2027, 2, 28, 1, tzinfo=UTC)
        after = datetime(2027, 4, 15, 1, tzinfo=UTC)
        self.assertEqual(watch.manual_reminders(rows, before), [])
        self.assertEqual(watch.schedule_problems(rows, after), [])
        reminders = watch.manual_reminders(rows, after)
        self.assertEqual(len(reminders), 1)
        self.assertIn("school-notices", reminders[0])
        self.assertIn("45일 지남", reminders[0])

    def test_one_missed_start_is_within_the_gap(self) -> None:
        now = datetime(2027, 6, 9, 1, tzinfo=UTC)
        gap = timedelta(hours=9 * 24)
        week_ago = [{"created_at": "2027-06-06T18:20:00Z"}]
        nine_days = [{"created_at": "2027-05-30T18:20:00Z"}]
        self.assertEqual(watch.workflow_problems({"state": "active"}, week_ago, now, gap), [])
        self.assertEqual(len(watch.workflow_problems({"state": "active"}, nine_days, now, gap)), 1)


class AcademyChangesOnlyTest(unittest.TestCase):
    def test_only_changed_academy_rows_are_upserted(self) -> None:
        build = {
            "academy_address_serving": {
                ("A1",): {"address_id": "A1", "institution_count": 2, "institutions": [{"name": "가"}]},
                ("A2",): {"address_id": "A2", "institution_count": 1, "institutions": [{"name": "나"}]},
            },
            "apartment_academy_origin_points": {},
            "apartment_academy_summary": {},
        }
        live = [{"address_id": "A1", "institution_count": 2, "institutions": [{"name": "가"}]},
                {"address_id": "A2", "institution_count": 2, "institutions": [{"name": "나"}, {"name": "다"}]}]
        upserted: list[str] = []

        def rest(url, key, method, path, payload=None, prefer=None):
            if method == "GET":
                return live if path.startswith("academy_address_serving") and "offset=0" in path else []
            if method == "POST" and path.startswith("academy_address_serving"):
                upserted.extend(row["address_id"] for row in payload)
                self.assertEqual(payload[0]["source_as_of"], "2027-01-02")
            return [{"x": 1}]

        plan = {"tables": {table: {"removed_keys": []} for table in build}}
        with (
            tempfile.TemporaryDirectory() as folder,
            patch.object(diff, "LEDGER_PATH", Path(folder) / "w.jsonl"),
            patch.object(academy, "rest", side_effect=rest),
            patch.object(academy, "table_count", side_effect=lambda url, key, table: len(build[table])),
            redirect_stdout(io.StringIO()),
        ):
            with self.assertRaises(StopIteration):  # no summary rows to sample in this fixture
                academy.apply_build("u", "k", build, plan, "2027-01-02")
            self.assertEqual(diff.load_writes(), {"academy_address_serving": 1})
        self.assertEqual(upserted, ["A2"])


if __name__ == "__main__":
    unittest.main()
