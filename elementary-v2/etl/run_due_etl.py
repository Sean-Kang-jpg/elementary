"""Collect and run only recurring ETL source groups that are due."""

from __future__ import annotations

import argparse
import csv
import json
import os
import subprocess
import sys
import time
import urllib.request
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from typing import Any

if __package__ in (None, ""):  # `python etl/run_due_etl.py`
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from etl.fetch_schoolinfo_2026 import build_scopes, scope_slug
from etl.region_registry import CAPITAL_REGIONS, load_registry

import etl_write_diff as diff
import run_recurring_etl as recurring
import upload_operational_masters as uploader


BASE_DIR = Path(__file__).resolve().parent
PROJECT_DIR = BASE_DIR.parent
OUTPUT_DIR = BASE_DIR / "local_outputs_20260320"
RUNTIME_DIR = BASE_DIR / "runtime"
LOCK_PATH = RUNTIME_DIR / "scheduled_etl.lock"
BASE_MANIFEST = BASE_DIR / "recurring_etl_manifest.json"
SOURCE_GROUPS = {
    "apartment": {"kapt-basic"},
    "school": {"schoolinfo-basic", "schoolinfo-grade-students"},
    # Nationwide in one run, not per scope: run_academy_refresh.py replaces the
    # academy serving tables as a whole (docs/operations/ACADEMY_REFRESH_PLAN.md).
    "academy": {"neis-academy"},
    # Disabled by SQL 27 until the deterministic linkage gate passes.
    "transaction": {"molit-apartment-trade"},
}
# Sources in etl_schedules that no recurring run executes: a person refreshes them
# (school notices: 방과후·맞춤형 시간대 and 하교 예상 from 가정통신문 and 공시 문서,
# extracted and reviewed by hand, loaded by load_school_afterschool.py and
# load_school_day_estimates.py, which move the due date on --apply). The watchdog
# turns a due one into a reminder instead of a failure.
MANUAL_SOURCES = {"school-notices"}
# Groups that rebuild every production scope. Run together when both are due, one
# build per scope serves both: each scope build rebuilds the apartment and school
# masters whichever group asked for it.
SCOPE_GROUPS = ("apartment", "school")


def parse_timestamp(value: str | None) -> datetime | None:
    if not value:
        return None
    return datetime.fromisoformat(value.replace("Z", "+00:00"))


KST = timezone(timedelta(hours=9))
# A monthly-cadence source (every N months) is due from the 1st of its month
# (run_recurring_etl.next_due_after), but the workflow also starts on Mondays, and
# the Windows task that geocodes new academy
# addresses, rebuilds the apartment supplement and copies the shuttle register to
# Storage runs on the 1st at 21:00 KST. Starting before it would build this month
# from last month's copies, so a monthly source waits for 03:00 KST on the 2nd,
# which is where the workflow's monthly start is.
MONTHLY_START_DAY = 2
MONTHLY_START_HOUR_KST = 3


def effective_due(next_due: datetime | None, cadence_unit: str | None) -> datetime | None:
    """When a source may run: its next_due_at, held back to the 2nd for monthly sources."""
    if next_due is None or cadence_unit != "monthly":
        return next_due
    local = next_due.astimezone(KST)
    start = local.replace(day=MONTHLY_START_DAY, hour=MONTHLY_START_HOUR_KST,
                          minute=0, second=0, microsecond=0)
    return max(local, start)


def fetch_schedules(url: str, key: str) -> list[dict[str, Any]]:
    return recurring.request_json(
        url,
        key,
        "GET",
        "/rest/v1/etl_schedules?enabled=eq.true"
        "&select=source_name,cadence_unit,cadence_value,next_due_at,last_success_at&order=source_name",
    ) or []


def print_schedules(schedules: list[dict[str, Any]], now: datetime) -> None:
    """One line per enabled source, so every run's log shows why it did or did not run."""
    print("etl_schedules (enabled):")
    for row in schedules:
        due_at = effective_due(parse_timestamp(row.get("next_due_at")), row.get("cadence_unit"))
        state = "due" if due_at is None or due_at <= now else "waiting"
        print(
            f"  {row['source_name']}: {row.get('cadence_unit')}x{row.get('cadence_value')} "
            f"last_success={row.get('last_success_at')} next_due={row.get('next_due_at')} "
            f"runs_from={due_at.isoformat() if due_at else None} -> {state}"
        )


def scope_passes(groups: list[str]) -> list[str]:
    """The scope builds a run makes: 'apartment+school' once when both are due."""
    due = [name for name in SCOPE_GROUPS if name in groups]
    return ["+".join(due)] if due else []


def due_groups(url: str, key: str, forced: set[str], now: datetime | None = None) -> list[str]:
    if forced:
        return sorted(SOURCE_GROUPS if "all" in forced else forced)
    schedules = fetch_schedules(url, key)
    now = now or datetime.now(timezone.utc)
    print_schedules(schedules, now)
    due_sources = set()
    for row in schedules:
        due_at = effective_due(parse_timestamp(row.get("next_due_at")), row.get("cadence_unit"))
        if due_at is None or due_at <= now:
            due_sources.add(row["source_name"])
    return [name for name, sources in SOURCE_GROUPS.items() if sources & due_sources]


def run_script(*parts: str) -> None:
    command = [sys.executable, *parts]
    print("running " + " ".join(command))
    subprocess.run(command, cwd=PROJECT_DIR, check=True)


def latest_dated_file(pattern: str, date_pattern: str) -> tuple[str, Path]:
    candidates: list[tuple[str, Path]] = []
    for path in OUTPUT_DIR.glob(pattern):
        stem = path.stem
        if not stem.startswith(date_pattern):
            continue
        value = stem.removeprefix(date_pattern)
        if len(value) == 8 and value.isdigit():
            candidates.append((value, path))
    if not candidates:
        raise FileNotFoundError(f"no source snapshot matches {pattern}")
    return max(candidates)


def csv_row_count(path: Path) -> int:
    with path.open(encoding="utf-8-sig", newline="") as handle:
        return max(sum(1 for _ in csv.reader(handle)) - 1, 0)


def json_row_count(path: Path) -> int:
    rows = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(rows, list):
        raise TypeError(f"{path.name} must contain a JSON array")
    return len(rows)


def ensure_kapt() -> None:
    """Fetch K-apt for a run whose apartment group is not due.

    Every scope's build (school group included) rebuilds the apartment master from
    the newest local kapt_basic_*.csv. The ETL workstation always has one; a remote
    runner starts empty, and the builder then falls back to a 2025 file outside the
    repository, so a school-only run failed (rehearsal 47096389982, 2026-12-03).
    """
    if any(OUTPUT_DIR.glob("kapt_basic_*.csv")):
        return
    print("no K-apt snapshot on this machine; fetching")
    collect_apartment()


def collect_apartment() -> list[dict[str, Any]]:
    run_script(str(BASE_DIR / "fetch_kapt_board_snapshot.py"))
    snapshot_date, xlsx_path = latest_dated_file("kapt_basic_*.xlsx", "kapt_basic_")
    csv_path = xlsx_path.with_suffix(".csv")
    run_script(
        str(BASE_DIR / "convert_kapt_xlsx_to_csv.py"),
        str(xlsx_path),
        "--output",
        str(csv_path),
    )
    return [
        {
            "source_name": "kapt-basic",
            "source_as_of": datetime.strptime(snapshot_date, "%Y%m%d").date().isoformat(),
            "path": csv_path.relative_to(PROJECT_DIR).as_posix(),
            "row_count": csv_row_count(csv_path),
            "schema_version": "kapt-board-v1",
        }
    ]


# Grade-student rows against basic rows in a published year: 0.81-1.0 in 2026
# (closed and branch schools have no grade data). Under this, the year is not out yet.
SCHOOLINFO_COMPLETE_RATIO = 0.7


def schoolinfo_complete(basic_rows: int, grade_rows: int) -> bool:
    return basic_rows > 0 and grade_rows >= basic_rows * SCHOOLINFO_COMPLETE_RATIO


def collect_school(regions: list[str] | None = None) -> list[dict[str, Any]]:
    """Fetch Schoolinfo for one scope; the capital keeps its historical slug.

    The current year first. Grade statistics are disclosed in May, so from January
    until then the current year is empty or partial; the builder takes the newest
    year that has both files, so an incomplete year is deleted and the previous
    year fetched instead. Without this the January run would publish schools with
    no student numbers.
    """
    # Always name the regions: with none, the fetcher defaults to every
    # production region and writes a file the capital build never reads.
    regions = list(regions or capital_scope())
    slug = scope_slug(list(build_scopes(load_registry(), regions, ())))
    today = date.today()
    for year in (today.year, today.year - 1):
        run_script(str(BASE_DIR / "fetch_schoolinfo_2026.py"), "--year", str(year), "--regions", *regions)
        basic_path = OUTPUT_DIR / f"schoolinfo_{year}_basic_{slug}.json"
        grade_path = OUTPUT_DIR / f"schoolinfo_{year}_grade_students_{slug}.json"
        basic_rows, grade_rows = json_row_count(basic_path), json_row_count(grade_path)
        if schoolinfo_complete(basic_rows, grade_rows):
            break
        print(f"Schoolinfo {year} for {slug} is incomplete ({grade_rows:,} grade rows for {basic_rows:,} schools); "
              "trying the year before")
        basic_path.unlink()
        grade_path.unlink()
    else:
        raise RuntimeError(f"no complete Schoolinfo year for {slug}")
    return [
        {
            "source_name": "schoolinfo-basic",
            "source_as_of": today.isoformat(),
            "path": basic_path.relative_to(PROJECT_DIR).as_posix(),
            "row_count": basic_rows,
            "schema_version": f"schoolinfo-{year}-v1",
        },
        {
            "source_name": "schoolinfo-grade-students",
            "source_as_of": today.isoformat(),
            "path": grade_path.relative_to(PROJECT_DIR).as_posix(),
            "row_count": grade_rows,
            "schema_version": f"schoolinfo-{year}-v1",
        },
    ]


# Regions built together because their school zones cross the border between
# them: 세종's joint zones name schools in 충북 and 충남 (미르초공주봉황초공동통학구역),
# and built alone those zones match nothing. This is the scope they were
# promoted in on 2026-09-27; a recurring run must use the same one.
JOINT_SCOPES: tuple[tuple[str, ...], ...] = (("세종특별자치시", "충청북도", "충청남도"),)


def ensure_schoolinfo(regions: list[str], slug: str) -> None:
    """Fetch Schoolinfo for a scope that has no snapshot yet.

    The school build reads the newest local snapshot even when only apartments
    are due. The ETL workstation always has one; a remote runner starts empty,
    and restoring a bundled copy would roll statistics back after each annual
    refresh. So a missing snapshot is fetched fresh, and an existing one is left
    exactly as the schedule last collected it.
    """
    pattern = f"schoolinfo_*_grade_students_{slug}.json"
    if any(OUTPUT_DIR.glob(pattern)):
        return
    print(f"no Schoolinfo snapshot for {slug}; fetching")
    collect_school(None if slug == "capital" else regions)


def production_scopes() -> list[tuple[list[str], str]]:
    """Every scope a recurring run covers, as (regions, slug), capital first."""
    registry = load_registry()
    capital = capital_scope()
    production = [region.canonical_name for region in registry.production_regions]
    scopes: list[tuple[list[str], str]] = [(capital, "capital")]
    grouped: set[str] = set(capital)
    for joint in JOINT_SCOPES:
        if all(name in production for name in joint):
            regions = list(joint)
            scopes.append((regions, scope_slug(list(build_scopes(registry, regions, ())))))
            grouped.update(joint)
    for name in production:
        if name not in grouped:
            scopes.append(([name], scope_slug(list(build_scopes(registry, [name], ())))))
    return scopes


def transaction_master_args() -> list[str]:
    """Use every production-scope apartment master for the nationwide trade run.

    The apartment pipeline deliberately builds one master per operational scope.
    Passing only the historical capital filename silently drops the rest of the
    country and makes the linkage gate look healthier than the actual run.
    """
    paths = []
    for _, slug in production_scopes():
        filename = (
            "apartment_master_v1_20260320.csv"
            if slug == "capital"
            else f"apartment_master_v1_{slug}.csv"
        )
        path = OUTPUT_DIR / filename
        if not path.is_file():
            raise FileNotFoundError(
                f"nationwide transaction master is missing: {path}; "
                "run the apartment group for every production scope first"
            )
        paths.append(path)
    arguments = ["--master", str(paths[0])]
    for path in paths[1:]:
        arguments.extend(("--master-supplement", str(path)))
    return arguments


def capital_scope() -> list[str]:
    return [region.canonical_name for region in load_registry().production_regions
            if region.canonical_name in CAPITAL_REGIONS]


def build_manifest(group: str, regions: list[str], slug: str) -> Path:
    """One manifest per scope, because Schoolinfo is collected per scope."""
    base = json.loads(BASE_MANIFEST.read_text(encoding="utf-8"))
    domains = group.split("+")
    snapshots = []
    if "apartment" in domains:
        snapshots += collect_apartment()
    if "school" in domains:
        snapshots += collect_school(None if slug == "capital" else regions)
    manifest = {
        "pipeline_name": base["pipeline_name"],
        "pipeline_version": base["pipeline_version"],
        "retention_days": base["retention_days"],
        "scope": {"regions": regions, "domains": domains},
        "snapshots": snapshots,
    }
    RUNTIME_DIR.mkdir(parents=True, exist_ok=True)
    path = RUNTIME_DIR / f"recurring_{group}_{slug}_{date.today().isoformat()}.json"
    path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
    return path


def notify_failure(group: str, attempt: int, error: Exception) -> None:
    webhook = os.getenv("ETL_ALERT_WEBHOOK_URL")
    if not webhook:
        return
    message = {
        "event": "etl_failure",
        "pipeline": "elementary-recurring-etl",
        "source_group": group,
        "attempt": attempt,
        "failed_at": datetime.now(timezone.utc).isoformat(),
        "error": str(error)[:1000],
        "text": f"[elementary ETL] {group} failed on attempt {attempt}: {error}",
    }
    request = urllib.request.Request(
        webhook,
        data=json.dumps(message, ensure_ascii=False).encode("utf-8"),
        method="POST",
        headers={"Content-Type": "application/json"},
    )
    try:
        with urllib.request.urlopen(request, timeout=15):
            pass
    except Exception as alert_error:
        print(f"failure notification could not be sent: {alert_error}", file=sys.stderr)


def delete_storage_objects(url: str, key: str, bucket: str, paths: list[str]) -> None:
    request = urllib.request.Request(
        f"{url}/storage/v1/object/{bucket}",
        data=json.dumps({"prefixes": paths}).encode("utf-8"),
        method="DELETE",
        headers={
            "apikey": key,
            "Authorization": f"Bearer {key}",
            "Content-Type": "application/json",
        },
    )
    with urllib.request.urlopen(request, timeout=60):
        pass


SUPPLEMENT_DIR = RUNTIME_DIR / "apartment_supplement"
SUPPLEMENT_FILES = ("apartment_base_supplement.csv", "apartment_point_assignments_supplement.csv", "supplement_report.json")


def restore_apartment_supplement(url: str, key: str) -> bool:
    """Complexes newer than the apartment base, from Storage, before the apartment build.

    build_apartment_supplement.py writes them on the ETL workstation (geocoding needs
    a Korean IP). Without them the build is what it was before 2026-10-07: the
    builders read the supplement only when the files exist.
    """
    import gzip
    import urllib.error
    bodies = {}
    for name in SUPPLEMENT_FILES:
        request = urllib.request.Request(
            f"{url}/storage/v1/object/etl-source-snapshots/apartment-supplement/{name}.gz",
            headers={"apikey": key, "Authorization": f"Bearer {key}"},
        )
        try:
            with urllib.request.urlopen(request, timeout=120) as response:
                bodies[name] = gzip.decompress(response.read())
        except urllib.error.HTTPError as exc:
            if exc.code in (400, 404):
                print(f"no apartment supplement in Storage ({name}); building from the base alone")
                return False
            raise
    SUPPLEMENT_DIR.mkdir(parents=True, exist_ok=True)
    for name, body in bodies.items():
        (SUPPLEMENT_DIR / name).write_bytes(body)
    report = json.loads(bodies["supplement_report.json"])
    print(f"apartment supplement restored: {report['added']:,} complexes from {report['kapt']} ({report['generated_at']})")
    return True


def publish_public_keys(apply: bool) -> None:
    # New complexes reach serving without a public key; issue theirs from the
    # database registry and rejoin serving (publish_apartment_public_keys.py).
    run_script("etl/publish_apartment_public_keys.py", *(["--apply"] if apply else []))


def run_academy_guard(apply: bool) -> None:
    # Academy serving is refreshed by hand, not here; this keeps it inside the
    # published contract (no 직업기술 institutions) whatever was last uploaded.
    # Idempotent, so most months it reports zero and writes nothing.
    run_script(
        "etl/apply_academy_realm_exclusion.py",
        *(["--apply"] if apply else []),
        "--report", str(RUNTIME_DIR / "recurring_academy_realm_exclusion.json"),
    )


def run_maintenance(url: str, key: str) -> None:
    # Each call clears a bounded number of runs, so repeat until it reports
    # nothing left. A single call cannot drain a backlog.
    cleanup_result = []
    for _ in range(20):
        batch = recurring.request_json(
            url,
            key,
            "POST",
            "/rest/v1/rpc/cleanup_recurring_etl",
            {},
        ) or []
        cleanup_result = batch
        deleted = int(batch[0].get("staging_rows_deleted") or 0) if batch else 0
        print(f"staging cleanup removed {deleted:,} rows")
        if deleted == 0:
            break
    expired = recurring.request_json(
        url,
        key,
        "GET",
        "/rest/v1/etl_source_snapshots?status=eq.expired&select=snapshot_id,bucket_id,object_path,metadata&limit=500",
    )
    pending = [row for row in expired if not row.get("metadata", {}).get("storage_deleted_at")]
    by_bucket: dict[str, list[dict[str, Any]]] = {}
    for row in pending:
        by_bucket.setdefault(row["bucket_id"], []).append(row)
    deleted_at = datetime.now(timezone.utc).isoformat()
    for bucket, rows in by_bucket.items():
        for start in range(0, len(rows), 100):
            batch = rows[start : start + 100]
            delete_storage_objects(url, key, bucket, [row["object_path"] for row in batch])
            for row in batch:
                metadata = dict(row.get("metadata") or {})
                metadata["storage_deleted_at"] = deleted_at
                recurring.request_json(
                    url,
                    key,
                    "PATCH",
                    f"/rest/v1/etl_source_snapshots?snapshot_id=eq.{row['snapshot_id']}",
                    {"metadata": metadata},
                    "return=minimal",
                )
    print(
        f"maintenance complete: cleanup={cleanup_result or []} "
        f"storage_objects_deleted={len(pending)}"
    )
    reclaim_space(url, key)


# Every table an apply rewrites. SQL 42 holds the same list and refuses any other.
RECLAIM_TABLES = (
    "etl_staging_rows",
    "school_apartment_serving",
    "academy_address_serving",
    "apartment_complex_master",
    "apartment_assignment_units",
    "apartment_name_history",
    "apartment_academy_origin_points",
    "apartment_assignment_schools",
    "apartment_academy_summary",
    "school_master",
    "apartment_property_history",
)


def live_row_counts(url: str, key: str, tables: list[str]) -> dict[str, int]:
    sizes = {}
    for table in tables:
        try:
            sizes[table] = uploader.table_count(url, key, table)
        except Exception as error:  # unknown size: tables_to_reclaim then rewrites it
            print(f"row count for {table} unavailable: {str(error)[:200]}")
    return sizes


def reclaim_space(url: str, key: str) -> None:
    # 2026-11-06: one apply grew the database by about 75 MB without adding rows,
    # past the 500 MB plan limit. SQL 42 rewrites a table to give that back.
    # Since 2026-12 an apply writes only changed rows (etl_write_diff), so most
    # tables have little to give back and a rewrite would cost more than it frees
    # (CLUSTER writes the whole table again and locks it). Only a table whose rows
    # written this run reach RECLAIM_MIN_SHARE of its size is rewritten.
    # A table that fails, usually on its lock timeout, is skipped, not retried.
    writes = diff.load_writes()
    written = [table for table in RECLAIM_TABLES if writes.get(table, 0) > 0]
    chosen = diff.tables_to_reclaim(writes, live_row_counts(url, key, written), RECLAIM_TABLES)
    for table in RECLAIM_TABLES:
        if table not in chosen:
            print(f"space reclaim not needed for {table}: {writes.get(table, 0):,} rows written")
    freed = 0
    for table in chosen:
        try:
            rows = recurring.request_json(
                url, key, "POST", "/rest/v1/rpc/reclaim_etl_table_space", {"p_table": table}, timeout=240
            ) or []
        except RuntimeError as error:
            if "PGRST202" in str(error):
                print("space reclaim skipped: SQL 42 is not applied")
                return
            print(f"space reclaim skipped {table}: {error}")
            continue
        if rows:
            change = int(rows[0]["bytes_before"]) - int(rows[0]["bytes_after"])
            freed += change
            print(f"reclaimed {table}: {change / 1024 / 1024:,.1f} MB ({writes.get(table, 0):,} rows written)")
    print(f"space reclaim complete: {freed / 1024 / 1024:,.1f} MB from {len(chosen)} of {len(RECLAIM_TABLES)} tables")


def execute_group(
    group: str,
    apply: bool,
    max_attempts: int,
    retry_delay: int,
    regions: list[str] | None = None,
    slug: str = "capital",
) -> None:
    regions = regions or capital_scope()
    for attempt in range(1, max_attempts + 1):
        trigger = "scheduled" if attempt == 1 else "retry"
        try:
            manifest_path = build_manifest(group, regions, slug)
            command = [
                str(BASE_DIR / "run_recurring_etl.py"),
                "--manifest",
                str(manifest_path),
                "--build",
                *(["--regions", *regions] if slug != "capital" else []),
                "--trigger-type",
                trigger,
                "--attempt-number",
                str(attempt),
            ]
            # A rehearsal also reports what the apply would delete as stale.
            command.append("--apply" if apply else "--check-stale")
            run_script(*command)
            return
        except Exception as error:
            notify_failure(group, attempt, error)
            if attempt == max_attempts:
                raise
            print(f"retrying {group} in {retry_delay} seconds", file=sys.stderr)
            time.sleep(retry_delay)


class RunLock:
    def __enter__(self) -> "RunLock":
        RUNTIME_DIR.mkdir(parents=True, exist_ok=True)
        if LOCK_PATH.exists():
            age = time.time() - LOCK_PATH.stat().st_mtime
            if age < 24 * 60 * 60:
                raise RuntimeError(f"another scheduled ETL holds {LOCK_PATH}")
            LOCK_PATH.unlink()
        descriptor = os.open(LOCK_PATH, os.O_CREAT | os.O_EXCL | os.O_WRONLY)
        with os.fdopen(descriptor, "w", encoding="ascii") as handle:
            handle.write(str(os.getpid()))
        return self

    def __exit__(self, *_: object) -> None:
        LOCK_PATH.unlink(missing_ok=True)


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--apply", action="store_true", help="Write validated data to Supabase")
    parser.add_argument(
        "--rehearse", action="store_true",
        help="Collect, build and validate every scope like a real run, but write nothing to Supabase",
    )
    parser.add_argument("--force", action="append", choices=("apartment", "school", "academy", "transaction", "all"), default=[])
    parser.add_argument("--max-attempts", type=int, default=3)
    parser.add_argument("--retry-delay-seconds", type=int, default=300)
    parser.add_argument(
        "--github-output", type=Path,
        help="due check only: write due=true|false and groups=… to this file ($GITHUB_OUTPUT) and stop",
    )
    args = parser.parse_args()
    if not 1 <= args.max_attempts <= 5:
        raise ValueError("max-attempts must be between 1 and 5")
    if not 0 <= args.retry_delay_seconds <= 3600:
        raise ValueError("retry-delay-seconds must be between 0 and 3600")

    url, key = uploader.credentials()
    groups = due_groups(url, key, set(args.force))
    if args.github_output:
        # The workflow's first step: one read of etl_schedules, so a start with
        # nothing due skips restoring inputs and installing anything.
        with args.github_output.open("a", encoding="utf-8") as handle:
            handle.write(f"due={'true' if groups else 'false'}\ngroups={','.join(groups)}\n")
        print("due groups: " + (", ".join(groups) or "none"))
        return
    if not groups:
        # Most starts (every Monday) find nothing due. Write nothing then:
        # maintenance and the space reclaim follow every apply below, and the realm
        # guard follows every academy refresh, so a quiet start has nothing to do.
        print("no ETL source groups are due; nothing to collect or write")
        return
    print("due source groups: " + ", ".join(groups))
    if args.apply and args.rehearse:
        raise ValueError("--rehearse and --apply are exclusive")
    if not args.apply and not args.rehearse:
        print("read-only due check complete; pass --apply to collect and update, or --rehearse to dry-run it")
        return
    with RunLock():
        if args.apply:
            # What this run writes, table by table, for reclaim_space at the end.
            diff.reset_ledger()
        # The capital runs as one scope, as it always has; every region promoted
        # since then runs as its own (or with the neighbours it shares zones
        # with), because Schoolinfo is collected per scope and each wave must
        # stay separately attributable.
        for regions, slug in production_scopes():
            ensure_schoolinfo(regions, slug)
        scope_groups = scope_passes(groups)
        if scope_groups:
            # Any scope build rebuilds the apartment master, not only the
            # apartment group: without K-apt it cannot build, and without the
            # supplement it would drop the newer complexes, which the apply then
            # deletes as stale (under the 10% cap: 851 of 20,000+ in 2026-12).
            ensure_kapt()
            restore_apartment_supplement(url, key)
        for group in scope_groups:
            for regions, slug in production_scopes():
                execute_group(
                    group, args.apply, args.max_attempts, args.retry_delay_seconds, regions, slug
                )
        if "apartment" in groups:
            publish_public_keys(args.apply)
        if "transaction" in groups:
            # Runs after apartment/public-key refresh so new complexes can be
            # linked without guessing. A production apply publishes only after
            # the transaction script's 95% deterministic-linkage gate passes.
            command = [
                "etl/run_apartment_transaction_etl.py",
                "--apply" if args.apply else "--rehearse",
                *transaction_master_args(),
            ]
            if args.apply:
                command.append("--publish")
            run_script(*command)
        academy_error = None
        if "academy" in groups:
            # After the apartment group, so proximity reads this month's complexes.
            # A failure here leaves last month's academy data in place; maintenance
            # still runs and the job still fails.
            try:
                run_script("etl/run_academy_refresh.py", "--apply" if args.apply else "--rehearse")
            except subprocess.CalledProcessError as error:
                academy_error = error
                notify_failure("academy", 1, error)
        if args.apply:
            run_maintenance(url, key)
        run_academy_guard(apply=args.apply)
        if academy_error:
            raise academy_error
        if not args.apply:
            print("rehearsal complete: every scope collected, built and validated; nothing written")


if __name__ == "__main__":
    main()
