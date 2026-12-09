"""Archive source snapshots, stage audited rows, and refresh operational data."""

from __future__ import annotations

import argparse
import contextlib
import gzip
import hashlib
import json
import subprocess
import sys
import urllib.error
import urllib.parse
import urllib.request
from collections import Counter
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from typing import Any

if __package__ in (None, ""):  # `python etl/run_recurring_etl.py`
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import etl_write_diff as diff
import upload_operational_masters as uploader

from etl.fetch_schoolinfo_2026 import build_scopes, scope_slug
from etl.region_registry import load_registry


BASE_DIR = Path(__file__).resolve().parent
PROJECT_DIR = BASE_DIR.parent
RUNTIME_DIR = BASE_DIR / "runtime"
DEFAULT_MANIFEST = BASE_DIR / "recurring_etl_manifest.json"
AUDIT_REPORT = BASE_DIR / "local_outputs_20260320" / "backend_audit_report.json"
SERVING_OUTPUT = BASE_DIR / "local_outputs_20260320" / "school_apartment_serving_v1.json"
def staged_tables(suffix: str) -> tuple[tuple[str, Path, tuple[str, ...]], ...]:
    """Tables staged for one scope; Serving is rebuilt in the database instead."""
    return tuple(
        item for item in uploader.scoped_tables(suffix) if item[0] != "school_apartment_serving"
    )


STAGED_TABLES = staged_tables("")
BUILD_COMMANDS = (
    (BASE_DIR / "build_apartment_master_v1.py",),
    (BASE_DIR / "build_school_master_v2.py",),
    (BASE_DIR / "build_operational_masters.py",),
    (BASE_DIR / "audit_operational_backend.py",),
)


def request_json(
    url: str,
    key: str,
    method: str,
    path: str,
    payload: Any | None = None,
    prefer: str | None = None,
    timeout: int = 60,
) -> Any:
    data = None if payload is None else json.dumps(payload, ensure_ascii=False).encode("utf-8")
    headers = {
        "apikey": key,
        "Authorization": f"Bearer {key}",
    }
    if data is not None:
        headers["Content-Type"] = "application/json"
    if prefer:
        headers["Prefer"] = prefer
    request = urllib.request.Request(f"{url}{path}", data=data, method=method, headers=headers)
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            body = response.read()
            return json.loads(body) if body else None
    except urllib.error.HTTPError as exc:
        detail = exc.read().decode("utf-8", errors="replace")[:2000]
        raise RuntimeError(f"{method} {path}: HTTP {exc.code}: {detail}") from exc


def resolve_scope(manifest: dict[str, Any]) -> dict[str, Any]:
    """Validate the manifest scope against the registry and resolve it.

    A run records exactly which regions and cities it covers, so it can be
    attributed, retried, or rolled back on its own. An unknown region name fails
    here rather than silently producing a partial load.
    """
    registry = load_registry()
    scope = manifest.get("scope") or {}
    scopes = registry.scopes_from_manifest(scope)
    if not scopes:
        raise ValueError("manifest scope must name at least one region")
    return {
        "registry_version": registry.registry_version,
        "regions": [item.region.canonical_name for item in scopes],
        "cities": {
            item.region.canonical_name: list(item.cities) for item in scopes if item.cities
        },
        "labels": [item.label for item in scopes],
        "domains": list(scope.get("domains", ())),
    }


def region_row_counts(
    loaded: list[tuple[str, tuple[str, ...], list[dict[str, Any]]]]
) -> dict[str, dict[str, int]]:
    """Row counts per region for every staged table that carries a region."""
    counts: dict[str, dict[str, int]] = {}
    for table, _, rows in loaded:
        per_region = Counter(str(row.get("region") or "") for row in rows if "region" in row)
        if per_region:
            counts[table] = dict(sorted(per_region.items()))
    return counts


def out_of_scope_regions(
    loaded: list[tuple[str, tuple[str, ...], list[dict[str, Any]]]],
    resolved_scope: dict[str, Any],
) -> dict[str, int]:
    """Regions present in the staged rows but absent from the declared scope."""
    allowed = set(resolved_scope["regions"])
    found: Counter[str] = Counter()
    for table_counts in region_row_counts(loaded).values():
        for region, count in table_counts.items():
            if region not in allowed:
                found[region or "(missing)"] += count
    return dict(found)


def load_manifest(path: Path) -> dict[str, Any]:
    manifest = json.loads(path.read_text(encoding="utf-8"))
    required = {"pipeline_name", "pipeline_version", "retention_days", "snapshots", "scope"}
    missing = sorted(required - manifest.keys())
    if missing:
        raise ValueError(f"manifest missing fields: {missing}")
    if not 1 <= int(manifest["retention_days"]) <= 365:
        raise ValueError("retention_days must be between 1 and 365")
    source_names: set[str] = set()
    for snapshot in manifest["snapshots"]:
        fields = {"source_name", "source_as_of", "path", "schema_version"}
        missing_snapshot = sorted(fields - snapshot.keys())
        if missing_snapshot:
            raise ValueError(f"snapshot missing fields: {missing_snapshot}")
        date.fromisoformat(snapshot["source_as_of"])
        if snapshot["source_name"] in source_names:
            raise ValueError(f"duplicate source_name: {snapshot['source_name']}")
        source_names.add(snapshot["source_name"])
        file_path = Path(snapshot["path"])
        if not file_path.is_absolute():
            file_path = PROJECT_DIR / file_path
        if not file_path.is_file():
            raise FileNotFoundError(file_path)
        snapshot["resolved_path"] = file_path
    return manifest


def build_outputs(regions: list[str], cities: list[str]) -> None:
    """Rebuild this run's scope, and only it.

    Every builder defaults to the whole production scope when given no regions.
    That was the capital until other regions were promoted; from 2026-09-27 the
    default became all seventeen, for which no base master exists, and every
    scheduled run failed in build_school_master_v2 until the scope was passed
    explicitly (fixed 2026-10-04).
    """
    scope_args = ["--regions", *regions, *(["--cities", *cities] if cities else [])]
    for (script,) in BUILD_COMMANDS:
        print(f"running {script.name} for {', '.join(regions)}")
        subprocess.run([sys.executable, str(script), *scope_args], cwd=PROJECT_DIR, check=True)


def validate_outputs(suffix: str = "") -> list[tuple[str, tuple[str, ...], list[dict[str, Any]]]]:
    audit_path = AUDIT_REPORT if not suffix else AUDIT_REPORT.with_name(
        f"{AUDIT_REPORT.stem}{suffix}{AUDIT_REPORT.suffix}"
    )
    audit = json.loads(audit_path.read_text(encoding="utf-8"))
    if audit.get("status") != "pass":
        raise RuntimeError(f"backend audit must pass before recurring ETL: {audit_path.name}")
    loaded = []
    for table, path, keys in staged_tables(suffix):
        rows = uploader.load_rows(path)
        uploader.validate_rows(table, rows, keys)
        loaded.append((table, keys, rows))
        print(f"validated {table}: {len(rows):,} rows")
    return loaded


def snapshot_bytes(path: Path) -> tuple[bytes, str | None, str]:
    raw = path.read_bytes()
    digest = hashlib.sha256(raw).hexdigest()
    if path.suffix.lower() in {".gz", ".zip", ".xlsx"}:
        return raw, None, digest
    return gzip.compress(raw, compresslevel=6), "gzip", digest


def upload_storage_object(url: str, key: str, bucket: str, object_path: str, body: bytes) -> None:
    quoted = urllib.parse.quote(object_path, safe="/")
    request = urllib.request.Request(
        f"{url}/storage/v1/object/{bucket}/{quoted}",
        data=body,
        method="POST",
        headers={
            "apikey": key,
            "Authorization": f"Bearer {key}",
            "Content-Type": "application/octet-stream",
            "x-upsert": "true",
        },
    )
    try:
        with urllib.request.urlopen(request, timeout=180):
            pass
    except urllib.error.HTTPError as exc:
        detail = exc.read().decode("utf-8", errors="replace")[:2000]
        raise RuntimeError(f"storage upload {object_path}: HTTP {exc.code}: {detail}") from exc


def create_run(
    url: str,
    key: str,
    manifest: dict[str, Any],
    row_counts: dict[str, int],
    trigger_type: str,
    attempt_number: int,
) -> str:
    source_dates = {
        snapshot["source_name"]: snapshot["source_as_of"]
        for snapshot in manifest["snapshots"]
    }
    rows = request_json(
        url,
        key,
        "POST",
        "/rest/v1/etl_runs",
        {
            "pipeline_name": manifest["pipeline_name"],
            "pipeline_version": manifest["pipeline_version"],
            "status": "started",
            "source_as_of": source_dates,
            "row_counts": row_counts,
            "scope": manifest.get("resolved_scope") or resolve_scope(manifest),
            "trigger_type": trigger_type,
            "attempt_number": attempt_number,
        },
        "return=representation",
    )
    return rows[0]["run_id"]


def archive_snapshots(url: str, key: str, run_id: str, manifest: dict[str, Any]) -> None:
    retain_until = date.today() + timedelta(days=int(manifest["retention_days"]))
    for snapshot in manifest["snapshots"]:
        path: Path = snapshot["resolved_path"]
        body, compression, digest = snapshot_bytes(path)
        suffix = f"{path.name}.gz" if compression == "gzip" else path.name
        object_path = f"{snapshot['source_name']}/{snapshot['source_as_of']}/{digest[:12]}-{suffix}"
        upload_storage_object(url, key, "etl-source-snapshots", object_path, body)
        payload = {
            "run_id": run_id,
            "source_name": snapshot["source_name"],
            "source_as_of": snapshot["source_as_of"],
            "object_path": object_path,
            "original_filename": path.name,
            "content_sha256": digest,
            "byte_size": len(body),
            "row_count": snapshot.get("row_count"),
            "schema_version": snapshot["schema_version"],
            "compression": compression,
            "status": "archived",
            "retain_until": retain_until.isoformat(),
            "metadata": {"original_byte_size": path.stat().st_size},
        }
        request_json(
            url,
            key,
            "POST",
            "/rest/v1/etl_source_snapshots?on_conflict=run_id,source_name",
            payload,
            "resolution=merge-duplicates,return=minimal",
        )
        print(f"archived {snapshot['source_name']}: {len(body):,} bytes")


def row_key(row: dict[str, Any], keys: tuple[str, ...]) -> str:
    return json.dumps([row[key] for key in keys], ensure_ascii=False, separators=(",", ":"))


def stage_rows(
    url: str,
    key: str,
    run_id: str,
    table: str,
    keys: tuple[str, ...],
    rows: list[dict[str, Any]],
    batch_size: int,
) -> None:
    for start in range(0, len(rows), batch_size):
        payload = []
        for row in rows[start : start + batch_size]:
            encoded = json.dumps(row, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
            payload.append(
                {
                    "run_id": run_id,
                    "target_table": table,
                    "row_key": row_key(row, keys),
                    "payload": row,
                    "payload_sha256": hashlib.sha256(encoded.encode("utf-8")).hexdigest(),
                }
            )
        request_json(
            url,
            key,
            "POST",
            "/rest/v1/etl_staging_rows?on_conflict=run_id,target_table,row_key",
            payload,
            "resolution=merge-duplicates,return=minimal",
            timeout=120,
        )
    print(f"staged {table}: {len(rows):,} rows")


def mark_snapshots(url: str, key: str, run_id: str, status: str) -> None:
    query = urllib.parse.quote(run_id)
    request_json(
        url,
        key,
        "PATCH",
        f"/rest/v1/etl_source_snapshots?run_id=eq.{query}",
        {"status": status},
        "return=minimal",
    )


PURGE_BATCH = 2000


def purge_staging(url: str, key: str, run_id: str) -> None:
    # 2026-11-03: one DELETE for a run's 88,630 rows hit the statement timeout
    # and left 99 MB behind. Delete one key range at a time along the primary
    # key (run_id, target_table, row_key), so every statement stays small.
    run = f"run_id=eq.{urllib.parse.quote(run_id)}"
    for table, _, _ in STAGED_TABLES:
        scope = f"{run}&target_table=eq.{urllib.parse.quote(table)}"
        while True:
            edge = request_json(
                url,
                key,
                "GET",
                f"/rest/v1/etl_staging_rows?select=row_key&{scope}"
                f"&order=row_key&offset={PURGE_BATCH - 1}&limit=1",
            ) or []
            # Plain operators take the value as is; quotes would become part of it.
            bound = f"&row_key=lte.{urllib.parse.quote(edge[0]['row_key'], safe='')}" if edge else ""
            request_json(
                url,
                key,
                "DELETE",
                f"/rest/v1/etl_staging_rows?{scope}{bound}",
                prefer="return=minimal",
                timeout=90,
            )
            if not edge:
                break
    # Anything staged under a table this build no longer stages.
    request_json(url, key, "DELETE", f"/rest/v1/etl_staging_rows?{run}", prefer="return=minimal", timeout=90)


KST = timezone(timedelta(hours=9))


def next_due_after(completed_at: datetime, cadence_unit: str, cadence_value: int) -> datetime | None:
    """When a source that just succeeded is due again.

    A monthly source is due at 00:00 KST on the 1st of a month, whatever day it
    finished. A fixed day count drifts: the Nov 6 recovery plus 27 days was Dec 3,
    a day after Dec 2's scheduled start, which then skips the month.

    ``cadence_value`` months are calendar-aligned: the next month after the one
    the run finished in whose number is a multiple of it. 1 is every month, 3 is
    March, June, September and December, 6 is June and December, 12 is December.
    So a run that finished late (a failure recovered on the 20th) does not move
    the next one later, and every source with the same cadence is due together.
    """
    if cadence_unit == "monthly":
        local = completed_at.astimezone(KST)
        step = min(max(int(cadence_value), 1), 12)
        year, month = local.year, local.month
        while True:
            year, month = (year + 1, 1) if month == 12 else (year, month + 1)
            if month % step == 0 or step == 1:
                break
        return local.replace(year=year, month=month, day=1,
                             hour=0, minute=0, second=0, microsecond=0)
    cadence_days = {"daily": 1, "weekly": 7, "annual": 365}.get(cadence_unit)
    return completed_at + timedelta(days=cadence_days * cadence_value) if cadence_days else None


def update_schedule(url: str, key: str, source_name: str, completed_at: datetime,
                    run_id: str | None = None) -> datetime | None:
    """Move one source's next_due_at after it succeeded; returns the new due time."""
    quoted = urllib.parse.quote(source_name, safe="")
    schedules = request_json(
        url,
        key,
        "GET",
        f"/rest/v1/etl_schedules?source_name=eq.{quoted}&select=cadence_unit,cadence_value",
    )
    if not schedules:
        return None
    next_due = next_due_after(completed_at, schedules[0]["cadence_unit"],
                              int(schedules[0]["cadence_value"]))
    payload = {
        "last_success_at": completed_at.isoformat(),
        "next_due_at": next_due.isoformat() if next_due else None,
        "updated_at": completed_at.isoformat(),
    }
    if run_id:
        payload["last_run_id"] = run_id
    request_json(
        url,
        key,
        "PATCH",
        f"/rest/v1/etl_schedules?source_name=eq.{quoted}",
        payload,
        "return=minimal",
    )
    return next_due


def update_schedules(url: str, key: str, run_id: str, manifest: dict[str, Any]) -> None:
    completed_at = datetime.now().astimezone()
    for snapshot in manifest["snapshots"]:
        update_schedule(url, key, snapshot["source_name"], completed_at, run_id)


def mark_source_refreshed(source_name: str) -> datetime | None:
    """For a source refreshed by hand (school notices): record it and move its due date.

    Uses SUPABASE_URL / SUPABASE_SERVICE_KEY like every loader. A missing schedule
    row (SQL 47 not applied) is a no-op.
    """
    url, key = uploader.credentials()
    due = update_schedule(url, key, source_name, datetime.now().astimezone())
    if due:
        print(f"etl_schedules: {source_name} refreshed; next due {due.date().isoformat()}")
    return due


def scope_checks(
    run_id: str,
    loaded: list[tuple[str, tuple[str, ...], list[dict[str, Any]]]],
    resolved_scope: dict[str, Any],
) -> list[dict[str, Any]]:
    """Per-region row counts, plus a guard against rows outside the scope."""
    checks: list[dict[str, Any]] = [
        {
            "run_id": run_id,
            "check_name": f"row_count:{table}",
            "scope_name": region or "(missing)",
            "status": "pass" if region in set(resolved_scope["regions"]) else "warn",
            "metric_value": count,
            "metric_unit": "rows",
        }
        for table, per_region in region_row_counts(loaded).items()
        for region, count in per_region.items()
    ]
    outside = out_of_scope_regions(loaded, resolved_scope)
    checks.append(
        {
            "run_id": run_id,
            "check_name": "rows_outside_declared_scope",
            "scope_name": "global",
            "status": "pass" if not outside else "warn",
            "metric_value": sum(outside.values()),
            "metric_unit": "rows",
        }
    )
    return checks


def staging_depth(url: str, key: str) -> int:
    """Staging rows left behind, from the planner estimate.

    An exact count scans the table, which is what timed out once staging had
    grown to millions of rows, so monitoring must not depend on it.
    """
    rows = request_json(url, key, "POST", "/rest/v1/rpc/etl_staging_depth", {}) or []
    if isinstance(rows, list) and rows:
        return int(rows[0].get("estimated_rows") or 0)
    return 0


def record_checks(
    url: str,
    key: str,
    run_id: str,
    row_counts: dict[str, int],
    serving_rows: int,
    staging_rows: int,
    loaded: list[tuple[str, tuple[str, ...], list[dict[str, Any]]]] | None = None,
    resolved_scope: dict[str, Any] | None = None,
    reconciled: dict[str, int] | None = None,
) -> None:
    checks = [
        {
            "run_id": run_id,
            "check_name": f"row_count:{table}",
            "scope_name": "global",
            "status": "pass",
            "metric_value": count,
            "metric_unit": "rows",
        }
        for table, count in row_counts.items()
    ]
    checks.extend(
        [
            {
                "run_id": run_id,
                "check_name": "serving_row_count",
                "scope_name": "global",
                "status": "pass",
                "metric_value": serving_rows,
                "metric_unit": "rows",
            },
            {
                "run_id": run_id,
                "check_name": "staging_rows_after_cleanup",
                "scope_name": "global",
                # Left as a warning this went unnoticed until staging reached
                # 3.3M rows and 95% of the database.
                "status": "pass" if staging_rows == 0 else "fail",
                "metric_value": staging_rows,
                "metric_unit": "rows",
            },
        ]
    )
    if loaded is not None and resolved_scope is not None:
        checks.extend(scope_checks(run_id, loaded, resolved_scope))
    checks.extend(
        {
            "run_id": run_id,
            "check_name": f"stale_rows_deleted:{table}",
            "scope_name": "global",
            # Expected after a K-apt regrouping, but worth a look every time.
            "status": "pass" if count == 0 else "warn",
            "metric_value": count,
            "metric_unit": "rows",
        }
        for table, count in (reconciled or {}).items()
    )
    request_json(
        url,
        key,
        "POST",
        "/rest/v1/etl_run_checks?on_conflict=run_id,check_name,scope_name",
        checks,
        "resolution=merge-duplicates,return=minimal",
    )


# Regrouping gives a complex a new canonical_complex_id (APT:... becomes KAPT:...
# once K-apt lists it), and an upsert cannot remove the old one. Rows this build
# no longer produces are deleted, children first, once nothing points at them.
# School rows are never deleted here: a vanished school cascades into the
# estimates, after-school and front-yard tables, so it stays a hard failure.
RECONCILED_TABLES = (
    ("apartment_assignment_schools", ("apt_cd", "school_id")),
    ("apartment_assignment_units", ("apt_cd",)),
    ("apartment_complex_master", ("canonical_complex_id",)),
)
# The first run on regrouped K-apt data left 1,055 of 20,683 capital complexes
# behind (5.1%). A larger share means the build lost rows, not that they moved.
RECONCILE_MAX_SHARE = 0.10
RECONCILE_DELETE_BATCH = 100


def remote_scope_keys(
    url: str, key: str, table: str, keys: tuple[str, ...], regions: list[str]
) -> set[tuple[str, ...]]:
    select = ",".join(keys)
    order = select
    if table == "apartment_assignment_schools":
        # Links carry no region; they belong to the scope through their unit.
        select += ",apartment_assignment_units!inner(region)"
    found: set[tuple[str, ...]] = set()
    for region in regions:
        quoted = urllib.parse.quote(region)
        region_filter = (
            f"apartment_assignment_units.region=eq.{quoted}"
            if table == "apartment_assignment_schools"
            else f"region=eq.{quoted}"
        )
        start = 0
        while True:
            rows = request_json(
                url,
                key,
                "GET",
                f"/rest/v1/{table}?select={select}&{region_filter}&order={order}"
                f"&offset={start}&limit=1000",
                timeout=90,
            ) or []
            found.update(tuple(str(row[column]) for column in keys) for row in rows)
            if len(rows) < 1000:
                break
            start += 1000
    return found


def postgrest_value(value: str) -> str:
    return '"' + value.replace("\\", "\\\\").replace('"', '\\"') + '"'


def delete_keys(
    url: str, key: str, table: str, keys: tuple[str, ...], identities: list[tuple[str, ...]]
) -> int:
    deleted = 0
    for start in range(0, len(identities), RECONCILE_DELETE_BATCH):
        batch = identities[start : start + RECONCILE_DELETE_BATCH]
        if len(keys) == 1:
            values = ",".join(postgrest_value(identity[0]) for identity in batch)
            condition = f"{keys[0]}=in.({urllib.parse.quote(values)})"
        else:
            terms = ",".join(
                "and(" + ",".join(
                    f"{column}.eq.{postgrest_value(value)}" for column, value in zip(keys, identity)
                ) + ")"
                for identity in batch
            )
            condition = f"or=({urllib.parse.quote(terms)})"
        rows = request_json(
            url,
            key,
            "DELETE",
            f"/rest/v1/{table}?{condition}&select={','.join(keys)}",
            prefer="return=representation",
            timeout=90,
        ) or []
        if len(rows) != len(batch):
            raise RuntimeError(f"{table}: deleted {len(rows)} of {len(batch)} stale rows in a batch")
        deleted += len(rows)
    return deleted


def find_stale_rows(
    url: str,
    key: str,
    loaded: list[tuple[str, tuple[str, ...], list[dict[str, Any]]]],
    regions: list[str],
) -> dict[str, list[tuple[str, ...]]]:
    """Rows in this scope that the build no longer produces, checked before any delete."""
    staged = {table: rows for table, _, rows in loaded}
    stale: dict[str, list[tuple[str, ...]]] = {}
    for table, keys in RECONCILED_TABLES:
        if table not in staged:
            continue
        expected = {tuple(str(row[column]) for column in keys) for row in staged[table]}
        found = sorted(remote_scope_keys(url, key, table, keys, regions) - expected)
        if len(found) > RECONCILE_MAX_SHARE * len(expected):
            raise RuntimeError(
                f"{table}: {len(found):,} remote rows in {regions} are missing from the build "
                f"(staged {len(expected):,}); over {RECONCILE_MAX_SHARE:.0%}, so nothing was deleted"
            )
        stale[table] = found
        sample = ", ".join("/".join(identity) for identity in found[:5])
        print(f"stale {table}: {len(found):,}" + (f" (e.g. {sample})" if found else ""))
    return stale


def rehearse_stale_rows(
    loaded: list[tuple[str, tuple[str, ...], list[dict[str, Any]]]],
    regions: list[str],
    slug: str,
) -> dict[str, Any]:
    """What an apply would delete as stale in this scope, read only.

    The 2026-11-02 failure (remote 21,738 != staged 20,683) was rows K-apt had
    regrouped under new ids; apply_run now deletes them. A rehearsal shows the
    same counts, and stops on the same 10% cap, without writing anything.
    A read that times out is recorded, not fatal: the apply retries it.
    """
    report: dict[str, Any] = {"scope": slug, "regions": regions, "checked_at": datetime.now().astimezone().isoformat()}
    try:
        url, key = uploader.credentials()
        stale = find_stale_rows(url, key, loaded, regions)
    except RuntimeError as error:
        if "nothing was deleted" in str(error):
            raise
        report["error"] = str(error)[:500]
        print(f"stale-row check skipped: {error}")
    else:
        report["stale_rows"] = {table: len(rows) for table, rows in stale.items()}
        report["examples"] = {table: ["/".join(identity) for identity in rows[:5]] for table, rows in stale.items()}
        # What an apply would write (etl_write_diff), read only: the same comparison
        # apply_run makes, so a rehearsal measures a run's write volume beforehand.
        writes = rows_to_write(url, key, loaded, regions)
        built = {table: len(rows) for table, _, rows in loaded}
        report["rows_to_write"] = {table: [len(rows), built[table]] for table, _, rows in writes}
    RUNTIME_DIR.mkdir(parents=True, exist_ok=True)
    path = RUNTIME_DIR / f"recurring_stale_{slug}_{datetime.now().date().isoformat()}.json"
    path.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    return report


def live_rows_for_scope(
    url: str, key: str, table: str, keys: tuple[str, ...], rows: list[dict[str, Any]], regions: list[str]
) -> dict[tuple[str, ...], dict[str, Any]]:
    """Production rows a scope's build would overwrite, by identity, with the built columns."""
    columns = diff.compared_columns(rows)
    get = lambda path: request_json(url, key, "GET", f"/rest/v1/{path}", timeout=90)  # noqa: E731
    if table in uploader.REGION_COLUMN_TABLES:
        live: dict[tuple[str, ...], dict[str, Any]] = {}
        for region in regions:
            live.update(diff.fetch_live_rows(get, table, keys, columns,
                                             filters=f"region=eq.{urllib.parse.quote(region)}"))
        return live
    return diff.fetch_live_rows(get, table, keys, columns, first_key_values=(row[keys[0]] for row in rows))


def rows_to_write(
    url: str,
    key: str,
    loaded: list[tuple[str, tuple[str, ...], list[dict[str, Any]]]],
    regions: list[str],
) -> list[tuple[str, tuple[str, ...], list[dict[str, Any]]]]:
    """Each table's new or changed rows; every row when production cannot be read.

    A read that fails (a timeout on a slow day) falls back to writing the whole
    table, which is what every apply did before 2026-12: slower and heavier, never
    wrong.
    """
    result = []
    for table, keys, rows in loaded:
        try:
            live = live_rows_for_scope(url, key, table, keys, rows, regions)
        except RuntimeError as error:
            print(f"could not read live {table} ({str(error)[:200]}); writing all {len(rows):,} rows")
            result.append((table, keys, rows))
            continue
        changed = diff.changed_rows(rows, keys, live)
        print(f"{table}: {len(changed):,} of {len(rows):,} rows new or changed")
        result.append((table, keys, changed))
    return result


def refresh_serving_changes(url: str, key: str) -> dict[str, int]:
    """Bring serving in line with the masters, writing only the rows that differ (SQL 48).

    Before SQL 48 the only refresh is the full DELETE + INSERT of every row, so
    the ledger counts the whole table twice.
    """
    try:
        rows = request_json(url, key, "POST", "/rest/v1/rpc/refresh_school_apartment_serving_changes",
                            {}, timeout=330) or []
    except RuntimeError as error:
        if "PGRST202" not in str(error) and "HTTP 404" not in str(error):
            raise
        total = uploader.refresh_serving(url, key)
        diff.record_writes("school_apartment_serving", 2 * total, note="full rebuild (SQL 48 not applied)")
        return {"inserted": total, "updated": 0, "deleted": total, "total": total, "full": 1}
    result = {name: int(rows[0][name]) for name in ("inserted", "updated", "deleted", "total")}
    diff.record_writes("school_apartment_serving", result["inserted"] + result["updated"] + result["deleted"])
    print(f"serving refreshed: +{result['inserted']:,} ~{result['updated']:,} -{result['deleted']:,} "
          f"(total {result['total']:,})")
    return result


def apply_run(
    manifest: dict[str, Any],
    loaded: list[tuple[str, tuple[str, ...], list[dict[str, Any]]]],
    batch_size: int,
    keep_staging: bool,
    trigger_type: str,
    attempt_number: int,
    suffix: str = "",
) -> None:
    resolved_scope = manifest.get("resolved_scope") or resolve_scope(manifest)
    url, key = uploader.credentials()
    row_counts = {table: len(rows) for table, _, rows in loaded}
    regions = list(resolved_scope["regions"])
    run_id = create_run(url, key, manifest, row_counts, trigger_type, attempt_number)
    print(f"created ETL run: {run_id}")
    try:
        archive_snapshots(url, key, run_id, manifest)
        # Read before any write: only new or changed rows are staged and upserted
        # (etl_write_diff). An unchanged row rewritten is a dead tuple, and the
        # 2026-12-02 apply rewrote about 360,000 of them for a few hundred changes.
        writes = rows_to_write(url, key, loaded, regions)
        for table, keys, rows in writes:
            stage_rows(url, key, run_id, table, keys, rows, batch_size)
            # Staged, then purged at the end of the run: two writes per row.
            diff.record_writes("etl_staging_rows", 2 * len(rows))
        # Measured before any write, so a share over the cap stops the run while
        # production still matches last month.
        stale = find_stale_rows(url, key, loaded, regions)
        built = {table: rows for table, _, rows in loaded}
        for table, keys, rows in writes:
            for start in range(0, len(rows), batch_size):
                uploader.upsert_batch(url, key, table, keys, rows[start : start + batch_size])
            diff.record_writes(table, len(rows))
            if table not in uploader.REGION_COLUMN_TABLES:
                remote_count = uploader.table_count(url, key, table)
                if remote_count < len(built[table]):
                    raise RuntimeError(
                        f"{table}: remote {remote_count:,} < staged {len(built[table]):,}; rows are missing"
                    )
            print(f"upserted {table}: {len(rows):,} of {len(built[table]):,} rows")
        reconciled: dict[str, int] = {}
        # Links and units first: the refresh must not rebuild Serving from them.
        # Masters wait until after it, because Serving rows cascade from them and
        # deleting a master the old Serving still shows would blank it on the site.
        for table, keys in RECONCILED_TABLES[:2]:
            if stale.get(table):
                reconciled[table] = delete_keys(url, key, table, keys, stale[table])
                diff.record_writes(table, reconciled[table])
                print(f"deleted stale {table}: {reconciled[table]:,} rows")
        serving_path = SERVING_OUTPUT if not suffix else SERVING_OUTPUT.with_name(
            f"{SERVING_OUTPUT.stem}{suffix}{SERVING_OUTPUT.suffix}"
        )
        expected_serving = len(uploader.load_rows(serving_path))

        def scope_serving() -> int:
            return sum(
                uploader.region_count(url, key, "school_apartment_serving", region)
                for region in regions
            )

        # Serving is built from the masters alone, so a scope that changed none of
        # them leaves it as it is. It is still counted below, and refreshed after
        # all if the count is off (production edited by hand since the last run).
        masters_changed = any(rows for _, _, rows in writes) or any(stale.values())
        if masters_changed:
            # The refresh covers every region at once, so its own total covers more
            # than this scope; the scope is what this run is accountable for.
            refresh_serving_changes(url, key)
        elif scope_serving() != expected_serving:
            print("no master changed, but serving does not match the build; refreshing it")
            refresh_serving_changes(url, key)
        else:
            print("no master changed in this scope; serving left as it is")
        master_table, master_keys = RECONCILED_TABLES[2]
        if stale.get(master_table):
            # Units still pointing at a stale master make this delete fail on the
            # foreign key, which is the guard against removing a live complex.
            reconciled[master_table] = delete_keys(url, key, master_table, master_keys, stale[master_table])
            diff.record_writes(master_table, reconciled[master_table])
            print(f"deleted stale {master_table}: {reconciled[master_table]:,} rows")
        # Production holds every promoted region, so verify this run's scope
        # rather than the whole table.
        for table, _, rows in loaded:
            if table in uploader.REGION_COLUMN_TABLES:
                remote_count = sum(uploader.region_count(url, key, table, region) for region in regions)
                if remote_count != len(rows):
                    raise RuntimeError(
                        f"{table}: remote {remote_count:,} for {regions} != staged {len(rows):,}"
                    )
                print(f"verified {table}: {remote_count:,} rows in scope")
        remote_serving = scope_serving()
        if remote_serving != expected_serving:
            raise RuntimeError(
                f"serving rows for {regions} {remote_serving:,} "
                f"!= expected {expected_serving:,}"
            )
        mark_snapshots(url, key, run_id, "validated")
        if not keep_staging:
            purge_staging(url, key, run_id)
        staging_rows = staging_depth(url, key)
        update_schedules(url, key, run_id, manifest)
        record_checks(
            url,
            key,
            run_id,
            row_counts,
            remote_serving,
            staging_rows,
            loaded,
            manifest.get("resolved_scope") or resolve_scope(manifest),
            reconciled,
        )
        uploader.finish_etl_run(url, key, run_id, "completed")
        print(f"completed ETL run; serving rows: {remote_serving:,}")
    except Exception as exc:
        mark_snapshots(url, key, run_id, "rejected")
        uploader.finish_etl_run(url, key, run_id, "failed", str(exc))
        if not keep_staging:
            # 2026-11-02: three failed attempts left 290,046 staged rows (270 MB)
            # and pushed the database over its 500 MB plan limit.
            try:
                purge_staging(url, key, run_id)
            except Exception as purge_error:  # the original failure matters more
                print(f"staging purge after failure also failed: {purge_error}")
                with contextlib.suppress(Exception):
                    print(f"staging left behind: ~{staging_depth(url, key):,} rows; truncate etl_staging_rows")
        raise


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--manifest", type=Path, default=DEFAULT_MANIFEST)
    parser.add_argument("--build", action="store_true", help="Rebuild outputs before validation")
    parser.add_argument("--apply", action="store_true", help="Archive, stage, and update Supabase")
    parser.add_argument("--batch-size", type=int, default=500)
    parser.add_argument("--keep-staging", action="store_true", help="Retain staged rows for debugging")
    parser.add_argument(
        "--regions", nargs="*", default=(),
        help="registry region names; default is the manifest scope",
    )
    parser.add_argument("--cities", nargs="*", default=(), help="restrict a single region to these cities")
    parser.add_argument("--trigger-type", choices=("manual", "scheduled", "retry"), default="manual")
    parser.add_argument(
        "--check-stale", action="store_true",
        help="without --apply: read production and report the rows an apply would delete as stale",
    )
    parser.add_argument("--attempt-number", type=int, default=1)
    args = parser.parse_args()
    if not 1 <= args.batch_size <= 1000:
        raise ValueError("batch-size must be between 1 and 1000")
    if args.attempt_number < 1:
        raise ValueError("attempt-number must be at least 1")
    manifest_path = args.manifest if args.manifest.is_absolute() else PROJECT_DIR / args.manifest
    manifest = load_manifest(manifest_path)
    if args.regions or args.cities:
        manifest["scope"] = {
            **manifest.get("scope", {}),
            "regions": (
                [{"region": args.regions[0], "cities": list(args.cities)}]
                if args.cities else list(args.regions)
            ),
        }
    resolved_scope = resolve_scope(manifest)
    # The scope comes from the manifest when no regions are given - the capital
    # manifest names its three regions. Falling back to the registry default here
    # would silently mean every production region.
    scope_regions = list(args.regions) or list(resolved_scope["regions"])
    scope_cities = list(args.cities) or [
        city for cities in resolved_scope.get("cities", {}).values() for city in cities
    ]
    scope_slug_value = scope_slug(list(build_scopes(load_registry(), scope_regions, scope_cities)))
    suffix = "" if scope_slug_value == "capital" else f"_{scope_slug_value}"
    manifest["resolved_scope"] = resolved_scope
    print(f"scope: {', '.join(resolved_scope['labels'])} (registry {resolved_scope['registry_version']})")
    if args.build:
        build_outputs(scope_regions, scope_cities)
    loaded = validate_outputs(suffix)
    for table, per_region in region_row_counts(loaded).items():
        print(f"  {table}: " + ", ".join(f"{region} {count:,}" for region, count in per_region.items()))
    outside = out_of_scope_regions(loaded, resolved_scope)
    if outside:
        print(f"  WARNING: rows outside the declared scope: {outside}")
    for snapshot in manifest["snapshots"]:
        body, compression, digest = snapshot_bytes(snapshot["resolved_path"])
        print(
            f"snapshot {snapshot['source_name']}: sha256={digest[:12]} "
            f"stored={len(body):,} compression={compression or 'source'}"
        )
    if not args.apply:
        if args.check_stale:
            rehearse_stale_rows(loaded, list(resolved_scope["regions"]), scope_slug_value)
        print("dry-run complete; apply SQL 11, then pass --apply")
        return
    apply_run(
        manifest,
        loaded,
        args.batch_size,
        args.keep_staging,
        args.trigger_type,
        args.attempt_number,
        suffix,
    )


if __name__ == "__main__":
    main()
