"""Build private address-level academy markers from NEIS rows and VWorld cache."""

from __future__ import annotations

import csv
import hashlib
import json
from datetime import date
from collections import Counter, defaultdict
from pathlib import Path

from academy_fees import fee_disclosure
from academy_institutions import neis_key, normalize_address
from academy_levels import classify_levels
from academy_subjects import classify

BASE_DIR = Path(__file__).resolve().parent
RUNTIME_DIR = BASE_DIR / "runtime" / "academy"
PROFILE_FILE = BASE_DIR / "academy_marker_profile.json"
# Adult vocational training (nursing, grooming, certificates) is not published; the
# frontend drops the same realm from rows built before this (dataService.ts).
EXCLUDED_REALMS = {"직업기술"}
INCHEON_DISTRICT_MAP = {"검단구": "서구", "서해구": "서구", "영종구": "중구", "제물포구": "중구"}


def latest_snapshot() -> Path:
    files = sorted(RUNTIME_DIR.glob("acainsti_scope_*.json"))
    if not files:
        files = sorted(RUNTIME_DIR.glob("acainsti_capital_*.json"))
    if not files:
        raise SystemExit("academy snapshot missing")
    return files[-1]


def district(row: dict) -> str:
    value = (row.get("ADMST_ZONE_NM") or "").strip()
    if not value:
        parts = normalize_address(row.get("FA_RDNMA", "")).split()
        value = parts[1] if len(parts) > 1 else ""
    return INCHEON_DISTRICT_MAP.get(value, value)


def split_subjects(value: str) -> list[str]:
    normalized = (value or "").replace("/", ",").replace("·", ",")
    return [item.strip() for item in normalized.split(",") if item.strip()]


def institution_list(rows: list[dict], today: date | None = None) -> list[dict]:
    """The institutions at one address, one entry per institution.

    key: the institution key shared with academy_institutions.py (neis:{교육청}-{지정번호}),
    so a timetable entry or a frontyard post can name the institution, not just its name.
    Rows without a key fall back to merging by name, type and realm as before.
    subjects: the name-derived categories the map colours and filters by
    (academy_subjects.py); realm alone files most academies as 입시.
    levels: the school levels the academy's own course list and fee items name
    (academy_levels.py), left out when they name none - most academies.
    fees: the education-office fee disclosure items whose name states the period they
    cover, with the NEIS load date (academy_fees.py). Left out when none does - most
    academies; 학원 rows carry no fee text in NEIS at all, only 교습소 do. A 기준일
    more than two years before `today` (default: the run date) is dropped.
    """
    by_identity: dict[tuple, dict] = {}
    for row in rows:
        name = (row.get("ACA_NM") or "이름 없음").strip()
        institution_type = (row.get("ACA_INSTI_SC_NM") or "미상").strip()
        realm = (row.get("REALM_SC_NM") or "미상").strip()
        key = neis_key(row)
        item = {"name": name, "type": institution_type, "realm": realm, "subjects": classify(name, realm, institution_type)}
        levels = classify_levels(str(row.get("LE_CRSE_LIST_NM") or ""), str(row.get("PSNBY_THCC_CNTNT") or ""), name)
        if levels:
            item["levels"] = levels
        fees = fee_disclosure(row, today)
        if fees:
            item["fees"] = fees
        if key:
            item["key"] = key
        by_identity.setdefault((key,) if key else ("", name, institution_type, realm), item)
    return sorted(by_identity.values(), key=lambda item: (item["name"], item["type"], item["realm"], item.get("key", "")))


def main() -> None:
    snapshot = latest_snapshot()
    geocode_file = RUNTIME_DIR / "academy_geocodes_all.csv"
    if not geocode_file.exists():
        raise SystemExit("academy_geocodes_all.csv missing")
    source_rows = json.loads(snapshot.read_text(encoding="utf-8"))
    academies = [row for row in source_rows if (row.get("REALM_SC_NM") or "").strip() not in EXCLUDED_REALMS]
    with geocode_file.open(encoding="utf-8-sig", newline="") as handle:
        geocodes = {row["address"]: row for row in csv.DictReader(handle)}

    grouped: dict[str, list[dict]] = defaultdict(list)
    for row in academies:
        address = normalize_address(row.get("FA_RDNMA", ""))
        if address:
            grouped[address].append(row)

    markers = []
    raw_spelling_hits = 0
    for address, rows in grouped.items():
        geocode = geocodes.get(address, {})
        if geocode.get("status") != "matched":
            # A cache written before the address rule (2026-12) may hold the source spelling.
            raw = " ".join((rows[0].get("FA_RDNMA") or "").split())
            if raw != address and geocodes.get(raw, {}).get("status") == "matched":
                geocode = geocodes[raw]
                raw_spelling_hits += 1
        institution_types = Counter(row.get("ACA_INSTI_SC_NM") or "미상" for row in rows)
        realms = Counter(row.get("REALM_SC_NM") or "미상" for row in rows)
        subjects = Counter(
            subject
            for row in rows
            for subject in split_subjects(row.get("LE_CRSE_LIST_NM") or row.get("LE_CRSE_NM") or "")
        )
        institutions = institution_list(rows)
        markers.append({
            "address_id": hashlib.sha256(address.encode("utf-8")).hexdigest()[:24],
            "region": rows[0]["_region"],
            "district": district(rows[0]),
            "road_address": address,
            "longitude": geocode.get("longitude", ""),
            "latitude": geocode.get("latitude", ""),
            "geocode_status": geocode.get("status", "missing"),
            "academy_count": len(rows),
            "institution_type_counts": json.dumps(dict(institution_types.most_common()), ensure_ascii=False),
            "realm_counts": json.dumps(dict(realms.most_common()), ensure_ascii=False),
            "institutions": json.dumps(institutions, ensure_ascii=False),
            "top_subjects": " | ".join(name for name, _ in subjects.most_common(5)),
            "source_snapshot": snapshot.name,
        })

    output = RUNTIME_DIR / f"academy_address_markers_{snapshot.stem.rsplit('_', 1)[-1]}.csv"
    fields = tuple(markers[0])
    with output.open("w", encoding="utf-8-sig", newline="") as handle:
        writer = csv.DictWriter(handle, fieldnames=fields)
        writer.writeheader()
        writer.writerows(sorted(markers, key=lambda row: (row["region"], row["district"], row["road_address"])))

    status_counts = Counter(row["geocode_status"] for row in markers)
    profile = {
        "snapshot": snapshot.name,
        "source_institutions": len(source_rows),
        "excluded_institutions": len(source_rows) - len(academies),
        "excluded_realms": sorted(EXCLUDED_REALMS),
        "address_markers": len(markers),
        "geocoded_markers": status_counts["matched"],
        "geocode_coverage": round(status_counts["matched"] / len(markers), 4),
        "geocode_statuses": dict(status_counts),
        "geocoded_by_source_spelling": raw_spelling_hits,
        "geocode_statuses_by_region": {
            region: dict(Counter(row["geocode_status"] for row in markers if row["region"] == region))
            for region in sorted({row["region"] for row in markers})
        },
        "institutions_per_marker": round(len(academies) / len(markers), 2),
        "output": output.name,
    }
    PROFILE_FILE.write_text(json.dumps(profile, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps(profile, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
