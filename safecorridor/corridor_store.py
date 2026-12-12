"""Corridor storage, deduplication, protected deletion, and live OSMnx extraction."""

from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any

from safecorridor.config import DEMO_CORRIDORS
from safecorridor.geo_pipeline import extract_corridor_from_osm

BASE_DIR = Path(__file__).resolve().parent.parent
DATA_DIR = BASE_DIR / "data" / "corridors"
DATA_DIR.mkdir(parents=True, exist_ok=True)

DEMO_CORRIDOR_IDS = {c["id"] for c in DEMO_CORRIDORS}
_VALID_ID_RE = re.compile(r"^[A-Za-z0-9_-]+$")


def _custom_fingerprint(data: dict[str, Any]) -> tuple[str, float, float, float, float] | None:
    """Build a normalized fingerprint (name + start/end coords) to detect duplicate custom corridors."""
    name = re.sub(r"\s+", " ", str(data.get("name", "")).strip().lower())
    summary = data.get("summary") or {}
    start = summary.get("start")
    end = summary.get("end")
    if not (isinstance(start, list) and len(start) == 2 and isinstance(end, list) and len(end) == 2):
        return (name, 0.0, 0.0, 0.0, 0.0)
    try:
        return (
            name,
            round(float(start[0]), 4),
            round(float(start[1]), 4),
            round(float(end[0]), 4),
            round(float(end[1]), 4),
        )
    except (TypeError, ValueError):
        return (name, 0.0, 0.0, 0.0, 0.0)


def deduplicate_custom_corridors() -> list[str]:
    """Remove duplicate custom corridor JSON files, keeping the newest copy per fingerprint.

    Built-in demonstration corridors are never modified or deleted.
    Returns list of deleted duplicate corridor IDs.
    """
    seen: dict[tuple[str, float, float, float, float], tuple[float, Path]] = {}
    deleted_ids: list[str] = []

    for json_file in sorted(DATA_DIR.glob("*.json")):
        cid = json_file.stem
        if cid in DEMO_CORRIDOR_IDS:
            continue
        try:
            with json_file.open("r", encoding="utf-8") as f:
                data = json.load(f)
        except Exception:
            continue

        if data.get("is_demo_corridor") is True:
            continue

        fp = _custom_fingerprint(data)
        if fp is None:
            continue

        mtime = json_file.stat().st_mtime
        if fp not in seen:
            seen[fp] = (mtime, json_file)
        else:
            prev_mtime, prev_path = seen[fp]
            if mtime >= prev_mtime:
                try:
                    prev_path.unlink(missing_ok=True)
                    deleted_ids.append(prev_path.stem)
                except OSError:
                    pass
                seen[fp] = (mtime, json_file)
            else:
                try:
                    json_file.unlink(missing_ok=True)
                    deleted_ids.append(cid)
                except OSError:
                    pass

    return deleted_ids


def list_corridors() -> list[dict[str, Any]]:
    """Return metadata for predefined demonstration corridors and deduplicated custom corridors."""
    deduplicate_custom_corridors()

    items: list[dict[str, Any]] = []
    known_ids = set()

    for c in DEMO_CORRIDORS:
        known_ids.add(c["id"])
        cache_path = DATA_DIR / f"{c['id']}.json"
        meta = {
            "id": c["id"],
            "name": c["name"],
            "region": c["region"],
            "road_type": c["road_type"],
            "description": c["description"],
            "is_demo_corridor": True,
            "deletable": False,
            "is_cached": cache_path.exists(),
        }
        if cache_path.exists():
            try:
                with cache_path.open("r", encoding="utf-8") as f:
                    data = json.load(f)
                meta["summary"] = data.get("summary", {})
                meta["data_provenance"] = data.get("data_provenance", {})
            except Exception:
                pass
        items.append(meta)

    custom_entries: list[tuple[float, dict[str, Any]]] = []
    for json_file in sorted(DATA_DIR.glob("*.json")):
        cid = json_file.stem
        if cid in known_ids:
            continue
        try:
            with json_file.open("r", encoding="utf-8") as f:
                data = json.load(f)
            is_demo = bool(data.get("is_demo_corridor", False))
            meta = {
                "id": cid,
                "name": data.get("name", cid),
                "region": data.get("region", "Custom Region"),
                "road_type": data.get("road_type", "Custom OSM Corridor"),
                "description": data.get("description", ""),
                "is_demo_corridor": is_demo,
                "deletable": not is_demo,
                "is_cached": True,
                "summary": data.get("summary", {}),
                "data_provenance": data.get("data_provenance", {}),
            }
            custom_entries.append((json_file.stat().st_mtime, meta))
        except Exception:
            continue

    custom_entries.sort(key=lambda pair: pair[0], reverse=True)
    items.extend(meta for _, meta in custom_entries)
    return items


def load_corridor(corridor_id: str, force_refresh: bool = False) -> dict[str, Any]:
    """Load a corridor from local cache or extract via OSMnx if missing/forced."""
    if not _VALID_ID_RE.fullmatch(corridor_id or ""):
        raise KeyError(f"Invalid corridor ID '{corridor_id}'.")

    cache_path = DATA_DIR / f"{corridor_id}.json"
    if cache_path.exists() and not force_refresh:
        with cache_path.open("r", encoding="utf-8") as f:
            return json.load(f)

    demo_cfg = next((c for c in DEMO_CORRIDORS if c["id"] == corridor_id), None)
    if demo_cfg is None:
        raise KeyError(f"Unknown corridor '{corridor_id}'.")

    corridor_data = extract_corridor_from_osm(
        corridor_id=demo_cfg["id"],
        name=demo_cfg["name"],
        region=demo_cfg["region"],
        road_type=demo_cfg["road_type"],
        description=demo_cfg["description"],
        start_latlon=demo_cfg["start"],
        end_latlon=demo_cfg["end"],
        bbox_pad_deg=demo_cfg.get("bbox_pad_deg", 0.025),
        source_label="OpenStreetMap via OSMnx (Pre-extracted Demo Corridor)",
    )
    save_corridor(corridor_data)
    return corridor_data


def extract_and_save_custom_corridor(
    corridor_id: str,
    name: str,
    start_lat: float,
    start_lon: float,
    end_lat: float,
    end_lon: float,
    region: str = "User-Specified Region",
) -> dict[str, Any]:
    """Extract an arbitrary live OSM corridor between two coordinates using OSMnx.

    Replaces any prior custom corridor with an identical name + endpoint fingerprint
    so duplicate entries do not accumulate.
    """
    corridor_data = extract_corridor_from_osm(
        corridor_id=corridor_id,
        name=name,
        region=region,
        road_type="Live OSMnx Extracted Corridor",
        description=(
            f"Live OpenStreetMap extraction between ({start_lat:.4f}, {start_lon:.4f}) "
            f"and ({end_lat:.4f}, {end_lon:.4f})."
        ),
        start_latlon=[start_lat, start_lon],
        end_latlon=[end_lat, end_lon],
        bbox_pad_deg=0.015,
        source_label="Live OpenStreetMap Fetch (OSMnx)",
    )
    corridor_data["is_demo_corridor"] = False

    new_fp = _custom_fingerprint(corridor_data)
    for json_file in DATA_DIR.glob("*.json"):
        if json_file.stem in DEMO_CORRIDOR_IDS or json_file.stem == corridor_id:
            continue
        try:
            with json_file.open("r", encoding="utf-8") as f:
                existing = json.load(f)
            if existing.get("is_demo_corridor") is True:
                continue
            if _custom_fingerprint(existing) == new_fp:
                json_file.unlink(missing_ok=True)
        except Exception:
            continue

    save_corridor(corridor_data)
    return corridor_data


def delete_custom_corridor(corridor_id: str) -> dict[str, Any]:
    """Permanently delete a user-created custom corridor JSON file.

    Raises:
        ValueError: If corridor_id has invalid characters.
        PermissionError: If corridor_id refers to a protected built-in demo corridor.
        KeyError: If no custom corridor exists with corridor_id.
    """
    if not _VALID_ID_RE.fullmatch(corridor_id or ""):
        raise ValueError("Invalid corridor identifier.")

    if corridor_id in DEMO_CORRIDOR_IDS:
        raise PermissionError(
            f"Built-in demonstration corridor '{corridor_id}' is protected and cannot be deleted."
        )

    target_path = DATA_DIR / f"{corridor_id}.json"
    if not target_path.exists():
        raise KeyError(f"Custom corridor '{corridor_id}' was not found.")

    try:
        with target_path.open("r", encoding="utf-8") as f:
            data = json.load(f)
    except Exception:
        data = {}

    if data.get("is_demo_corridor") is True:
        raise PermissionError(
            f"Corridor '{corridor_id}' is marked as a protected demonstration corridor."
        )

    target_path.unlink()
    return {
        "deleted": True,
        "corridor_id": corridor_id,
        "name": data.get("name", corridor_id),
    }


def save_corridor(corridor_data: dict[str, Any]) -> Path:
    """Persist extracted corridor JSON to disk."""
    cid = corridor_data["corridor_id"]
    out_path = DATA_DIR / f"{cid}.json"
    with out_path.open("w", encoding="utf-8") as f:
        json.dump(corridor_data, f, indent=2)
    return out_path
