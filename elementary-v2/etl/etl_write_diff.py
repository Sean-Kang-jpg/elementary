"""Write only the rows that changed, and remember how much each run wrote.

2026-12-02's apply upserted every built row whether it had changed or not: about
360,000 apartment and school rows, 203,000 academy rows and 407,000 staged rows,
plus fourteen full rebuilds of serving. Postgres turns every one of those into a
dead tuple, so the database grew until SQL 42 rewrote eleven tables (154.7 MB).
Most of those rows were identical to what production already held.

``changed_rows`` compares a build with the live rows and keeps the new or
different ones. The comparison is deliberately loose only where PostgREST and
the builders disagree on representation (a CSV's "12" against JSON's 12, 1.50
against 1.5, "true" against true); anything else that differs is written. A
false "changed" costs one write; a false "unchanged" would leave stale data, so
every coercion is checked against the exact value it replaces.

The ledger (``record_writes`` / ``load_writes``) is a JSON-lines file in the
runtime folder. Every writer appends what it wrote; ``run_due_etl`` reads it to
decide which tables are worth rewriting to give space back (``tables_to_reclaim``).
"""

from __future__ import annotations

import json
import re
import urllib.parse
from datetime import datetime
from decimal import Decimal, InvalidOperation
from pathlib import Path
from typing import Any, Callable, Iterable

# Columns a writer stamps on every row; a difference in them alone is not a change.
STAMP_COLUMNS = frozenset({"updated_at", "source_as_of", "refreshed_at"})
FETCH_PAGE = 1000
IN_BATCH = 150

RUNTIME_DIR = Path(__file__).resolve().parent / "runtime"
LEDGER_PATH = RUNTIME_DIR / "recurring_writes.jsonl"


def _number(value: Any) -> Decimal | None:
    if isinstance(value, bool) or value is None:
        return None
    if isinstance(value, (int, float)):
        return Decimal(repr(value)) if isinstance(value, float) else Decimal(value)
    if isinstance(value, str):
        try:
            number = Decimal(value.strip())
        except InvalidOperation:
            return None
        return number if number.is_finite() else None
    return None


_TRUE = {"true", "t"}
_FALSE = {"false", "f"}


def values_equal(built: Any, live: Any) -> bool:
    """Whether a built value and the value PostgREST returned mean the same thing."""
    if built is None or built == "":
        return live is None or live == ""
    if live is None:
        return False
    if isinstance(built, bool) or isinstance(live, bool):
        def truth(value: Any) -> bool | None:
            if isinstance(value, bool):
                return value
            text = str(value).strip().lower()
            return True if text in _TRUE else False if text in _FALSE else None
        left, right = truth(built), truth(live)
        return left is not None and left == right
    if isinstance(built, (dict, list)) or isinstance(live, (dict, list)):
        if isinstance(built, str):
            try:
                built = json.loads(built)
            except ValueError:
                return False
        if isinstance(live, str):
            try:
                live = json.loads(live)
            except ValueError:
                return False
        if isinstance(built, dict) and isinstance(live, dict):
            return built.keys() == live.keys() and all(values_equal(built[k], live[k]) for k in built)
        if isinstance(built, list) and isinstance(live, list):
            return len(built) == len(live) and all(values_equal(a, b) for a, b in zip(built, live))
        return False
    if isinstance(built, str) and isinstance(live, str):
        return built == live
    # One side is a number: compare numerically only when both read as numbers.
    left, right = _number(built), _number(live)
    if left is not None and right is not None:
        if left == right:
            return True
        # A float has more digits than PostgREST gives back for a double precision
        # column: 126.84961990208397 is written, 126.849619902084 is read. Rewriting
        # it stores the same double, so 15 significant digits decide. On 2026-12-22
        # this alone made 58,000 of 74,000 academy addresses look changed.
        if isinstance(built, float) or isinstance(live, float):
            return _float_digits(left) == _float_digits(right)
        return False
    return str(built) == str(live)


FLOAT_DIGITS = 15


def _float_digits(number: Decimal) -> str:
    return f"{float(number):.{FLOAT_DIGITS}g}"


# build_operational_masters labels a K-apt value with its snapshot date
# (households_source = "kapt_2026_11_27"). Every new K-apt file changes that label
# on every complex while the value stays the same; the label alone is not a change.
DATED_SOURCE = re.compile(r"^kapt_\d{4}_\d{2}_\d{2}$")


# Columns holding a list of institutions: the builder sorts them, but an item merged
# in later (a sports dojo) lands at the end, so the same list can come in another order.
UNORDERED_LIST_COLUMNS = frozenset({"institutions"})


def unordered_equal(built: Any, live: Any) -> bool:
    """The same items in any order (each list matched item for item with values_equal)."""
    if isinstance(built, str):
        try:
            built = json.loads(built)
        except ValueError:
            return False
    if isinstance(live, str):
        try:
            live = json.loads(live)
        except ValueError:
            return False
    if not isinstance(built, list) or not isinstance(live, list) or len(built) != len(live):
        return False
    remaining = list(live)
    for item in built:
        for index, candidate in enumerate(remaining):
            if values_equal(item, candidate):
                del remaining[index]
                break
        else:
            return False
    return True


def column_equal(column: str, built: Any, live: Any) -> bool:
    if column in UNORDERED_LIST_COLUMNS and not values_equal(built, live):
        return unordered_equal(built, live)
    if (
        column.endswith("_source")
        and isinstance(built, str) and isinstance(live, str)
        and DATED_SOURCE.match(built) and DATED_SOURCE.match(live)
    ):
        return True
    return values_equal(built, live)


def row_identity(row: dict[str, Any], keys: tuple[str, ...]) -> tuple[str, ...]:
    return tuple(str(row[column]) for column in keys)


def changed_rows(
    rows: Iterable[dict[str, Any]],
    keys: tuple[str, ...],
    live: dict[tuple[str, ...], dict[str, Any]],
    ignore: Iterable[str] = STAMP_COLUMNS,
) -> list[dict[str, Any]]:
    """Rows that are missing from ``live`` or differ from it in any built column."""
    skip = set(ignore)
    changed = []
    for row in rows:
        current = live.get(row_identity(row, keys))
        if current is None or any(
            column not in skip and (column not in current or not column_equal(column, value, current[column]))
            for column, value in row.items()
        ):
            changed.append(row)
    return changed


def explain_changes(
    rows: Iterable[dict[str, Any]],
    keys: tuple[str, ...],
    live: dict[tuple[str, ...], dict[str, Any]],
    ignore: Iterable[str] = STAMP_COLUMNS,
    samples: int = 3,
) -> dict[str, Any]:
    """Why rows count as changed: per column, how many rows differ there.

    For list columns it also counts the rows whose list holds the same items in
    another order, and for lists of objects which item fields differ. Read only;
    the rehearsal report carries it so a large "changed" count can be explained.
    """
    skip = set(ignore)
    missing = 0
    columns: dict[str, dict[str, Any]] = {}
    for row in rows:
        current = live.get(row_identity(row, keys))
        if current is None:
            missing += 1
            continue
        for column, value in row.items():
            if column in skip:
                continue
            if column in current and column_equal(column, value, current[column]):
                continue
            entry = columns.setdefault(column, {"rows": 0, "same_items_other_order": 0, "item_fields": {}, "samples": []})
            entry["rows"] += 1
            old = current.get(column)
            new, old = _decoded(value), _decoded(old)
            if isinstance(new, list) and isinstance(old, list):
                if _same_items(new, old):
                    entry["same_items_other_order"] += 1
                for field in _differing_item_fields(new, old):
                    entry["item_fields"][field] = entry["item_fields"].get(field, 0) + 1
            if len(entry["samples"]) < samples:
                entry["samples"].append({
                    "key": list(row_identity(row, keys)),
                    "built": json.dumps(new, ensure_ascii=False, sort_keys=True, default=str)[:400],
                    "live": json.dumps(old, ensure_ascii=False, sort_keys=True, default=str)[:400],
                })
    return {"missing_live": missing, "columns": dict(sorted(columns.items(), key=lambda item: -item[1]["rows"]))}


def _decoded(value: Any) -> Any:
    if isinstance(value, str) and value[:1] in "[{":
        try:
            return json.loads(value)
        except ValueError:
            return value
    return value


def _canonical(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False, sort_keys=True, default=str)


def _same_items(new: list, old: list) -> bool:
    return sorted(map(_canonical, new)) == sorted(map(_canonical, old))


def _differing_item_fields(new: list, old: list) -> set[str]:
    """Fields that differ between items matched by "key" (or "name"), plus added/removed."""
    def index(items: list) -> dict[str, dict]:
        found = {}
        for item in items:
            if isinstance(item, dict):
                found[str(item.get("key") or item.get("name"))] = item
        return found
    left, right = index(new), index(old)
    fields = set()
    if left.keys() - right.keys():
        fields.add("(item added)")
    if right.keys() - left.keys():
        fields.add("(item removed)")
    for identity in left.keys() & right.keys():
        a, b = left[identity], right[identity]
        for field in a.keys() | b.keys():
            if field not in a or field not in b or not values_equal(a[field], b[field]):
                fields.add(field)
    return fields


def compared_columns(rows: list[dict[str, Any]], ignore: Iterable[str] = STAMP_COLUMNS) -> list[str]:
    skip = set(ignore)
    columns: dict[str, None] = {}
    for row in rows:
        for column in row:
            if column not in skip:
                columns.setdefault(column, None)
    return list(columns)


def fetch_live_rows(
    get: Callable[[str], list[dict[str, Any]] | None],
    table: str,
    keys: tuple[str, ...],
    columns: list[str],
    first_key_values: Iterable[str] | None = None,
    filters: str = "",
) -> dict[tuple[str, ...], dict[str, Any]]:
    """Live rows by identity, read a page at a time.

    ``get`` takes a PostgREST path (``/rest/v1/...`` is the caller's) and returns
    the decoded rows. With ``first_key_values`` the read is narrowed to those
    values of the first key column, ``IN_BATCH`` at a time; otherwise ``filters``
    (for example ``region=eq.…``) narrows it.
    """
    select = ",".join(dict.fromkeys([*keys, *columns]))
    order = ",".join(keys)
    found: dict[tuple[str, ...], dict[str, Any]] = {}

    def read(condition: str) -> None:
        start = 0
        while True:
            page = get(
                f"{table}?select={select}{'&' + condition if condition else ''}"
                f"&order={order}&offset={start}&limit={FETCH_PAGE}"
            ) or []
            for row in page:
                found[row_identity(row, keys)] = row
            if len(page) < FETCH_PAGE:
                return
            start += FETCH_PAGE

    if first_key_values is None:
        read(filters)
        return found
    values = sorted(set(str(value) for value in first_key_values))
    for start in range(0, len(values), IN_BATCH):
        quoted = ",".join(
            '"' + value.replace("\\", "\\\\").replace('"', '\\"') + '"' for value in values[start : start + IN_BATCH]
        )
        read(f"{keys[0]}=in.({urllib.parse.quote(quoted, safe=',')})")
    return found


# --- write ledger -------------------------------------------------------------

def reset_ledger(path: Path | None = None) -> None:
    (path or LEDGER_PATH).unlink(missing_ok=True)


def record_writes(table: str, rows: int, path: Path | None = None, note: str = "") -> None:
    """Append what one writer wrote to one table (upserts, inserts and deletes together)."""
    if rows <= 0:
        return
    path = path or LEDGER_PATH
    path.parent.mkdir(parents=True, exist_ok=True)
    entry = {"table": table, "rows": int(rows), "at": datetime.now().astimezone().isoformat()}
    if note:
        entry["note"] = note
    with path.open("a", encoding="utf-8") as handle:
        handle.write(json.dumps(entry, ensure_ascii=False) + "\n")


def load_writes(path: Path | None = None) -> dict[str, int]:
    totals: dict[str, int] = {}
    path = path or LEDGER_PATH
    if not path.is_file():
        return totals
    for line in path.read_text(encoding="utf-8").splitlines():
        if line.strip():
            entry = json.loads(line)
            totals[entry["table"]] = totals.get(entry["table"], 0) + int(entry["rows"])
    return totals


# A rewrite (CLUSTER) locks the table for seconds and itself writes the whole
# table again, so it pays only when a run left a large share of it dead.
# Autovacuum makes smaller churn reusable in place without growing the file.
RECLAIM_MIN_SHARE = 0.20


def tables_to_reclaim(
    writes: dict[str, int], sizes: dict[str, int], candidates: Iterable[str], min_share: float = RECLAIM_MIN_SHARE
) -> list[str]:
    """Tables whose rows written this run reach ``min_share`` of their live rows.

    A table with an unknown size is reclaimed when anything was written to it,
    which is what every apply did before this rule.
    """
    chosen = []
    for table in candidates:
        written = writes.get(table, 0)
        if written <= 0:
            continue
        size = sizes.get(table)
        if size is None or size <= 0 or written >= min_share * size:
            chosen.append(table)
    return chosen
