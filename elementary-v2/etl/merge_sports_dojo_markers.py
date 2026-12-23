"""Merge active sports-dojo permits into address-level education markers."""

from __future__ import annotations

import argparse
import csv
import hashlib
import json
from collections import Counter
from datetime import date
from pathlib import Path
from typing import Any

try:
    from region_registry import load_registry
except ImportError:  # imported as etl.merge_sports_dojo_markers
    from etl.region_registry import load_registry


BASE_DIR = Path(__file__).resolve().parent
ACADEMY_DIR = BASE_DIR / "runtime" / "academy"
DOJO_DIR = BASE_DIR / "runtime" / "sports_dojo"
INSTRUCTION_TYPE = "체육교습업"
ACTIVE_INSTRUCTION = "정상운영"


def normalize_address(value: str) -> str:
    """Same rule as academy_institutions.normalize_address: a merged region's prefix
    (`전남광주통합특별시`) is rewritten, so a dojo and an academy at one building share
    one address id whichever spelling their source uses."""
    text = " ".join(str(value or "").split())
    return load_registry().canonicalize_address(text) if text else text


def parse_object(value: str) -> dict[str, int]:
    parsed = json.loads(value or "{}")
    return {str(key): int(count) for key, count in parsed.items()}


def parse_array(value: str) -> list[dict[str, Any]]:
    # Keep every field the marker builder wrote. This used to rebuild each item from
    # name/type/realm only, which dropped `subjects` (and would drop `key`): the
    # 2026-10-06 refresh output carried no subjects for any of 134,556 academies.
    parsed = json.loads(value or "[]")
    return [
        {
            **item,
            "name": str(item.get("name") or ""),
            "type": str(item.get("type") or ""),
            "realm": str(item.get("realm") or ""),
        }
        for item in parsed
        if isinstance(item, dict)
    ]


def identity(item: dict[str, Any]) -> tuple:
    """Same institution: the same key, or for keyless rows the same name/type/realm."""
    return (item["key"],) if item.get("key") else ("", item["name"], item["type"], item["realm"])


def dojo_key(row: dict[str, Any]) -> str:
    # Same rule as academy_institutions.dojo_key (kept in step by a test). Inlined because
    # this module is also imported as etl.merge_sports_dojo_markers, where a bare import fails.
    return f"dojo:{row['source_id']}" if row.get("local_gov_code") and row.get("source_id") else ""


def district_from_address(address: str) -> str:
    parts = normalize_address(address).split()
    return parts[1] if len(parts) > 1 else ""


def dojo_marker(row: dict[str, Any], source_name: str) -> dict[str, Any]:
    address = normalize_address(row.get("road_address") or row.get("lot_address") or "")
    return {
        "address_id": hashlib.sha256(address.encode("utf-8")).hexdigest()[:24],
        "region": row["region"],
        "district": row.get("district") or district_from_address(address),
        "road_address": address,
        "longitude": row["longitude"],
        "latitude": row["latitude"],
        "geocode_status": "matched",
        "academy_count": 1,
        "institution_type_counts": {"체육도장업": 1},
        "realm_counts": {row["sport_type"]: 1},
        "institutions": [{
            "name": row["institution_name"],
            "type": "체육도장업",
            "realm": row["sport_type"],
            "subjects": ["sports"],
            **({"key": key} if (key := dojo_key(row)) else {}),
        }],
        "top_subjects": row["sport_type"],
        "source_snapshot": source_name,
    }


def instruction_marker(row: dict[str, Any], point: dict[str, str], source_name: str) -> dict[str, Any]:
    address = normalize_address(row["road_address"])
    return {
        "address_id": hashlib.sha256(address.encode("utf-8")).hexdigest()[:24],
        "region": row["region"],
        "district": district_from_address(address),
        "road_address": address,
        "longitude": float(point["longitude"]),
        "latitude": float(point["latitude"]),
        "geocode_status": "matched",
        "academy_count": 1,
        "institution_type_counts": {INSTRUCTION_TYPE: 1},
        "realm_counts": {row["sport_type"]: 1},
        "institutions": [{
            "name": row["institution_name"],
            "type": INSTRUCTION_TYPE,
            "realm": row["sport_type"],
            "subjects": ["sports"],
            "key": f"sports:{row['source_id']}",
        }],
        "top_subjects": row["sport_type"],
        "source_snapshot": source_name,
    }


def same_name_at_address(target: dict[str, Any], addition: dict[str, Any]) -> bool:
    # One class can also be a NEIS academy or a dojo at the same address. Different names
    # stay separate: a branch and a company name cannot be told apart from the source.
    name = "".join(addition["institutions"][0]["name"].split())
    return any("".join(item["name"].split()) == name for item in target["institutions"])


def add_instruction(markers: dict[str, dict[str, Any]], rows: list[dict[str, Any]],
                    geocodes: dict[str, dict[str, str]], source_name: str) -> dict[str, int]:
    counts = Counter(rows=len(rows))
    for row in rows:
        if row.get("business_status") != ACTIVE_INSTRUCTION:
            continue
        counts["active"] += 1
        point = geocodes.get(normalize_address(row["road_address"]))
        if not point or point.get("status") != "matched":
            counts["not_geocoded"] += 1
            continue
        marker = instruction_marker(row, point, source_name)
        existing = markers.get(marker["address_id"])
        if not existing:
            markers[marker["address_id"]] = marker
            counts["new_address_markers"] += 1
        elif same_name_at_address(existing, marker):
            counts["same_name_skipped"] += 1
        else:
            merge_marker(existing, marker)
            counts["merged_into_existing_addresses"] += 1
    return dict(counts)


def read_geocodes(path: Path) -> dict[str, dict[str, str]]:
    with path.open(encoding="utf-8-sig", newline="") as handle:
        return {row["address"]: row for row in csv.DictReader(handle)}


def academy_marker(row: dict[str, str]) -> dict[str, Any]:
    return {
        **row,
        "academy_count": int(row["academy_count"]),
        "institution_type_counts": parse_object(row["institution_type_counts"]),
        "realm_counts": parse_object(row["realm_counts"]),
        "institutions": parse_array(row.get("institutions", "[]")),
    }


def merge_marker(target: dict[str, Any], addition: dict[str, Any]) -> None:
    target["academy_count"] += addition["academy_count"]
    for field in ("institution_type_counts", "realm_counts"):
        counts = Counter(target[field])
        counts.update(addition[field])
        target[field] = dict(counts)
    known = {identity(item) for item in target["institutions"]}
    target["institutions"].extend(item for item in addition["institutions"] if identity(item) not in known)
    subjects = [item.strip() for item in str(target.get("top_subjects") or "").split("|") if item.strip()]
    if addition["top_subjects"] not in subjects:
        subjects.append(addition["top_subjects"])
    target["top_subjects"] = " | ".join(subjects[:5])
    target["source_snapshot"] = f"{target['source_snapshot']}+{addition['source_snapshot']}"


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--academy-markers", type=Path, required=True)
    parser.add_argument("--sports-dojos", type=Path, required=True)
    parser.add_argument("--sports-instruction", type=Path, help="collect_sports_instruction_snapshot.py output")
    parser.add_argument("--geocodes", type=Path, help="address cache for --sports-instruction")
    parser.add_argument("--as-of", default=date.today().strftime("%Y%m%d"))
    args = parser.parse_args(argv)
    if bool(args.sports_instruction) != bool(args.geocodes):
        parser.error("--sports-instruction and --geocodes go together")

    with args.academy_markers.open(encoding="utf-8-sig", newline="") as handle:
        markers = {row["address_id"]: academy_marker(row) for row in csv.DictReader(handle)}
    dojo_rows = json.loads(args.sports_dojos.read_text(encoding="utf-8"))
    eligible = [
        row for row in dojo_rows
        if row.get("business_status") == "영업/정상"
        and row.get("latitude") is not None
        and normalize_address(row.get("road_address") or row.get("lot_address") or "")
    ]

    added = 0
    merged = 0
    for row in eligible:
        marker = dojo_marker(row, args.sports_dojos.name)
        existing = markers.get(marker["address_id"])
        if existing:
            merge_marker(existing, marker)
            merged += 1
        else:
            markers[marker["address_id"]] = marker
            added += 1
    academy_and_dojo_markers = len(markers)
    instruction = add_instruction(
        markers, json.loads(args.sports_instruction.read_text(encoding="utf-8")),
        read_geocodes(args.geocodes), args.sports_instruction.name,
    ) if args.sports_instruction else None

    output = ACADEMY_DIR / f"education_facility_markers_{args.as_of}.csv"
    fields = (
        "address_id", "region", "district", "road_address", "longitude", "latitude",
        "geocode_status", "academy_count", "institution_type_counts", "realm_counts",
        "institutions", "top_subjects", "source_snapshot",
    )
    with output.open("w", encoding="utf-8-sig", newline="") as handle:
        writer = csv.DictWriter(handle, fieldnames=fields)
        writer.writeheader()
        for marker in sorted(markers.values(), key=lambda item: (item["region"], item["district"], item["road_address"])):
            serialized = dict(marker)
            for field in ("institution_type_counts", "realm_counts", "institutions"):
                serialized[field] = json.dumps(serialized[field], ensure_ascii=False, sort_keys=True)
            writer.writerow(serialized)

    profile = {
        "academy_markers": academy_and_dojo_markers - added,
        "sports_dojo_rows": len(dojo_rows),
        "eligible_active_geocoded_dojos": len(eligible),
        "new_address_markers": added,
        "merged_into_existing_addresses": merged,
        "sports_instruction": instruction,
        "combined_markers": len(markers),
        "output": output.name,
    }
    profile_path = ACADEMY_DIR / f"education_facility_marker_profile_{args.as_of}.json"
    profile_path.write_text(json.dumps(profile, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps(profile, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
