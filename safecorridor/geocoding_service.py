"""OpenStreetMap hybrid geocoding & dynamic location recommendation service (Nominatim + Photon).

Provides location-independent, global autocomplete search and reverse geocoding backed by
OpenStreetMap data with:
- Multi-source dynamic retrieval (Nominatim + Photon OSM search)
- Category-balanced relevance ranking (cities, localities, landmarks, institutions, roads, junctions)
- Spatial & semantic deduplication plus unrelated-result filtering
- Rate-limited Nominatim access (>=1.05s spacing) and in-memory TTL caching
"""

from __future__ import annotations

import math
import re
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from typing import Any

import requests

NOMINATIM_SEARCH_URL = "https://nominatim.openstreetmap.org/search"
NOMINATIM_REVERSE_URL = "https://nominatim.openstreetmap.org/reverse"
PHOTON_SEARCH_URL = "https://photon.komoot.io/api/"
USER_AGENT = "SafeCorridorAI-LocationPicker/1.0 (https://github.com/Team-HackPulse/SafeCorridorAI)"

MIN_INTERVAL_SEC = 1.05
REQUEST_TIMEOUT_SEC = 8.0
CACHE_TTL_SEC = 3600.0
MAX_CACHE_ENTRIES = 300

_RATE_LOCK = threading.Lock()
_LAST_OUTBOUND_TS = 0.0

_CACHE_LOCK = threading.Lock()
_SEARCH_CACHE: dict[tuple[str, int], dict[str, Any]] = {}
_REVERSE_CACHE: dict[tuple[float, float], dict[str, Any]] = {}

_NOISY_OSM_TYPES = {
    "post_box",
    "waste_basket",
    "bench",
    "toilets",
    "bicycle_parking",
    "recycling",
    "vending_machine",
    "parking_space",
    "street_lamp",
    "fire_hydrant",
    "bollard",
    "gate",
}

_CITY_LOCALITY_TYPES = {
    "city",
    "town",
    "village",
    "hamlet",
    "municipality",
    "borough",
    "suburb",
    "neighbourhood",
    "quarter",
    "locality",
    "administrative",
    "district",
    "county",
    "state_district",
    "state",
    "island",
    "isolated_dwelling",
}

_ROAD_JUNCTION_TYPES = {
    "motorway",
    "trunk",
    "primary",
    "secondary",
    "tertiary",
    "unclassified",
    "residential",
    "service",
    "road",
    "track",
    "living_street",
    "motorway_link",
    "trunk_link",
    "primary_link",
    "secondary_link",
    "tertiary_link",
    "motorway_junction",
    "roundabout",
    "turning_circle",
    "traffic_signals",
    "crossing",
    "junction",
    "flyover",
}


class GeocodingError(Exception):
    """Typed error raised when geocoding inputs fail or upstream OSM services are unavailable."""

    def __init__(
        self,
        code: str,
        message: str,
        http_status: int = 502,
        retry_after_sec: int | None = None,
    ) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.http_status = http_status
        self.retry_after_sec = retry_after_sec


def _cache_get(cache: dict[Any, dict[str, Any]], key: Any) -> dict[str, Any] | None:
    now = time.time()
    with _CACHE_LOCK:
        entry = cache.get(key)
        if not entry:
            return None
        if now - entry["created_at"] > CACHE_TTL_SEC:
            cache.pop(key, None)
            return None
        return dict(entry["payload"])


def _cache_put(cache: dict[Any, dict[str, Any]], key: Any, payload: dict[str, Any]) -> None:
    now = time.time()
    with _CACHE_LOCK:
        if len(cache) >= MAX_CACHE_ENTRIES:
            oldest = sorted(cache.items(), key=lambda kv: kv[1]["created_at"])
            for k, _ in oldest[: len(cache) - MAX_CACHE_ENTRIES + 25]:
                cache.pop(k, None)
        cache[key] = {"created_at": now, "payload": dict(payload)}


def _respect_rate_limit() -> None:
    """Enforce >= MIN_INTERVAL_SEC gap between outbound requests to Nominatim."""
    global _LAST_OUTBOUND_TS
    with _RATE_LOCK:
        now = time.monotonic()
        elapsed = now - _LAST_OUTBOUND_TS
        if elapsed < MIN_INTERVAL_SEC:
            time.sleep(MIN_INTERVAL_SEC - elapsed)
        _LAST_OUTBOUND_TS = time.monotonic()


def _haversine_km(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    r = 6371.0
    d_lat = math.radians(lat2 - lat1)
    d_lon = math.radians(lon2 - lon1)
    a = (
        math.sin(d_lat / 2.0) ** 2
        + math.cos(math.radians(lat1)) * math.cos(math.radians(lat2)) * math.sin(d_lon / 2.0) ** 2
    )
    return 2.0 * r * math.atan2(math.sqrt(a), math.sqrt(max(0.0, 1.0 - a)))


def _extract_place_name(item: dict[str, Any]) -> str:
    namedetails = item.get("namedetails") or {}
    for k in ("name:en", "name", "official_name"):
        val = str(namedetails.get(k) or "").strip()
        if val:
            return val

    direct_name = str(item.get("name") or "").strip()
    if direct_name:
        return direct_name

    addr = item.get("address") or {}
    for key in (
        "amenity",
        "tourism",
        "building",
        "road",
        "neighbourhood",
        "suburb",
        "hamlet",
        "village",
        "town",
        "city",
        "municipality",
        "county",
        "state_district",
        "state",
    ):
        val = str(addr.get(key) or "").strip()
        if val:
            return val

    display = str(item.get("display_name") or "").strip()
    if display:
        return display.split(",", 1)[0].strip()
    return "Unnamed Location"


def _extract_context_subtitle(item: dict[str, Any]) -> str:
    addr = item.get("address") or {}
    parts = []
    for key in ("suburb", "village", "town", "city", "county", "state_district", "state", "country"):
        val = str(addr.get(key) or "").strip()
        if val and val not in parts:
            parts.append(val)
    type_label = str(item.get("type") or item.get("category") or "").replace("_", " ").strip()
    loc_summary = ", ".join(parts[:3])
    if type_label and loc_summary:
        return f"{type_label.title()} • {loc_summary}"
    if loc_summary:
        return loc_summary
    return type_label.title() if type_label else "OpenStreetMap Place"


def _classify_candidate(category: str, osm_type: str) -> tuple[str, str]:
    cat = (category or "").lower()
    typ = (osm_type or "").lower()

    if cat == "highway" or cat == "junction" or typ in _ROAD_JUNCTION_TYPES:
        if typ in {"motorway_junction", "roundabout", "turning_circle", "traffic_signals", "crossing", "junction"}:
            return "road_junction", "Junction"
        if typ in {"motorway", "trunk", "primary", "flyover"}:
            return "road_junction", "Highway"
        return "road_junction", "Road"

    if cat in {"place", "boundary"} or typ in _CITY_LOCALITY_TYPES:
        if typ in {"city", "town"}:
            return "city_locality", typ.title()
        if typ in {"suburb", "neighbourhood", "quarter", "locality", "village", "hamlet"}:
            return "city_locality", "Locality" if typ in {"suburb", "neighbourhood", "quarter", "locality"} else typ.title()
        if typ == "administrative":
            return "city_locality", "Region"
        return "city_locality", typ.replace("_", " ").title() or "Locality"

    if cat in {
        "amenity",
        "tourism",
        "historic",
        "leisure",
        "office",
        "building",
        "shop",
        "water",
        "natural",
        "aeroway",
        "railway",
        "public_transport",
        "healthcare",
    }:
        pretty = typ.replace("_", " ").strip()
        if pretty in {"yes", "building", ""}:
            pretty = cat.replace("_", " ")
        label_map = {
            "university": "University",
            "college": "College",
            "school": "School",
            "hospital": "Hospital",
            "bus station": "Bus Station",
            "station": "Railway Station",
            "aerodrome": "Airport",
            "reservoir": "Lake / Water",
            "attraction": "Landmark",
            "monument": "Landmark",
        }
        return "landmark_institution", label_map.get(pretty, pretty.title())

    return "other", (typ or cat or "Place").replace("_", " ").title()


def _perform_nominatim_get(url: str, params: dict[str, Any]) -> Any:
    _respect_rate_limit()
    try:
        resp = requests.get(
            url,
            params=params,
            headers={
                "User-Agent": USER_AGENT,
                "Accept": "application/json",
                "Accept-Language": "en",
            },
            timeout=REQUEST_TIMEOUT_SEC,
        )
    except requests.Timeout as exc:
        raise GeocodingError(
            "geocoding_timeout",
            "OpenStreetMap Nominatim timed out. Please retry or click directly on the map.",
            http_status=504,
        ) from exc
    except requests.RequestException as exc:
        raise GeocodingError(
            "geocoding_network_error",
            "Could not reach OpenStreetMap Nominatim service. Check internet connectivity or use manual coordinates.",
            http_status=503,
        ) from exc

    if resp.status_code == 429:
        raw_retry = resp.headers.get("Retry-After")
        try:
            retry_sec = int(float(raw_retry)) if raw_retry else 2
        except ValueError:
            retry_sec = 2
        raise GeocodingError(
            "geocoding_rate_limited",
            "OpenStreetMap geocoding rate limit reached. Please wait a moment and try again.",
            http_status=429,
            retry_after_sec=retry_sec,
        )
    if resp.status_code >= 500:
        raise GeocodingError(
            "geocoding_unavailable",
            f"OpenStreetMap Nominatim temporarily unavailable (HTTP {resp.status_code}).",
            http_status=503,
        )
    if not resp.ok:
        raise GeocodingError(
            "geocoding_error",
            f"Geocoding lookup failed (HTTP {resp.status_code}).",
            http_status=502,
        )

    try:
        return resp.json()
    except ValueError as exc:
        raise GeocodingError(
            "geocoding_invalid_response",
            "Received malformed response from OpenStreetMap Nominatim.",
            http_status=502,
        ) from exc


def _perform_photon_search(query: str, limit: int = 18) -> list[dict[str, Any]]:
    """Query OSM Photon autocomplete API cleanly; returns empty list on non-fatal upstream issues."""
    try:
        resp = requests.get(
            PHOTON_SEARCH_URL,
            params={"q": query, "limit": limit, "lang": "en"},
            headers={"User-Agent": USER_AGENT, "Accept": "application/json"},
            timeout=6.0,
        )
        if not resp.ok:
            return []
        data = resp.json()
        if not isinstance(data, dict):
            return []
        features = data.get("features")
        return features if isinstance(features, list) else []
    except Exception:
        return []


def _format_photon_address(props: dict[str, Any], place_name: str) -> str:
    street = str(props.get("street") or "").strip()
    housenum = str(props.get("housenumber") or "").strip()
    street_line = f"{housenum} {street}".strip() if street else ""

    raw_parts = [
        place_name,
        street_line,
        props.get("district") or props.get("locality"),
        props.get("city"),
        props.get("county"),
        props.get("state"),
        props.get("postcode"),
        props.get("country"),
    ]
    deduped: list[str] = []
    for p in raw_parts:
        s = str(p or "").strip()
        if s and s.lower() not in {x.lower() for x in deduped}:
            deduped.append(s)
    return ", ".join(deduped)


def _baseline_importance(osm_type: str, bucket: str) -> float:
    t = (osm_type or "").lower()
    if t == "city":
        return 0.68
    if t in {"town", "university", "aerodrome", "station"}:
        return 0.54
    if t in {"suburb", "college", "hospital", "bus_station", "trunk", "motorway"}:
        return 0.44
    if t in {"village", "locality", "neighbourhood", "primary", "market", "stadium", "park"}:
        return 0.36
    if bucket == "city_locality":
        return 0.32
    if bucket == "landmark_institution":
        return 0.30
    if bucket == "road_junction":
        return 0.28
    return 0.20


def _normalize_nominatim_item(item: dict[str, Any]) -> dict[str, Any] | None:
    try:
        lat = float(item["lat"])
        lon = float(item["lon"])
    except (KeyError, TypeError, ValueError):
        return None

    place_name = _extract_place_name(item)
    full_address = str(item.get("display_name") or "").strip() or f"{place_name} ({lat:.4f}, {lon:.4f})"
    category = str(item.get("category") or "")
    osm_type = str(item.get("type") or "")
    bucket, cat_label = _classify_candidate(category, osm_type)

    namedetails = item.get("namedetails") or {}
    aliases = [
        str(namedetails.get(k) or "").strip()
        for k in ("name", "name:en", "alt_name", "short_name", "old_name", "official_name")
        if namedetails.get(k)
    ]

    try:
        importance = float(item.get("importance") or 0.0)
    except (TypeError, ValueError):
        importance = _baseline_importance(osm_type, bucket)

    return {
        "place_id": item.get("place_id"),
        "place_name": place_name,
        "full_address": full_address,
        "subtitle": _extract_context_subtitle(item),
        "lat": round(lat, 6),
        "lon": round(lon, 6),
        "category": category,
        "type": osm_type,
        "bucket": bucket,
        "category_label": cat_label,
        "importance": importance,
        "aliases": aliases,
        "source": "nominatim",
    }


def _normalize_photon_feature(feat: dict[str, Any]) -> dict[str, Any] | None:
    geom = feat.get("geometry") or {}
    coords = geom.get("coordinates") or []
    if not isinstance(coords, list) or len(coords) < 2:
        return None
    try:
        lon = float(coords[0])
        lat = float(coords[1])
    except (TypeError, ValueError):
        return None

    props = feat.get("properties") or {}
    raw_name = str(props.get("name") or "").strip()
    if not raw_name:
        return None

    category = str(props.get("osm_key") or "")
    osm_type = str(props.get("osm_value") or "")
    bucket, cat_label = _classify_candidate(category, osm_type)
    full_address = _format_photon_address(props, raw_name)

    loc_parts = [
        str(props.get(k) or "").strip()
        for k in ("district", "city", "county", "state", "country")
        if str(props.get(k) or "").strip()
    ]
    dedup_loc: list[str] = []
    for lp in loc_parts:
        if lp.lower() != raw_name.lower() and lp.lower() not in {x.lower() for x in dedup_loc}:
            dedup_loc.append(lp)

    pretty_type = osm_type.replace("_", " ").title() if osm_type else cat_label
    loc_summary = ", ".join(dedup_loc[:3])
    subtitle = f"{pretty_type} • {loc_summary}" if (pretty_type and loc_summary) else (loc_summary or cat_label)

    return {
        "place_id": f"photon:{props.get('osm_type', '')}:{props.get('osm_id', '')}",
        "place_name": raw_name,
        "full_address": full_address,
        "subtitle": subtitle,
        "lat": round(lat, 6),
        "lon": round(lon, 6),
        "category": category,
        "type": osm_type,
        "bucket": bucket,
        "category_label": cat_label,
        "importance": _baseline_importance(osm_type, bucket),
        "aliases": [],
        "source": "photon",
    }


def _is_low_value_noise(cand: dict[str, Any], q_lower: str) -> bool:
    osm_type = (cand.get("type") or "").lower()
    if osm_type in _NOISY_OSM_TYPES and osm_type.replace("_", " ") not in q_lower:
        return True
    name = (cand.get("place_name") or "").strip()
    return not name or name.lower() == "unnamed location"


def _score_candidate(cand: dict[str, Any], q_lower: str, query_tokens: list[str]) -> tuple[float, float]:
    name_l = cand["place_name"].lower()
    addr_l = cand["full_address"].lower()
    allow_alias = (cand.get("category") or "").lower() in {"place", "boundary", "highway", "railway", "aeroway", "amenity"}
    aliases_l = [a.lower() for a in cand.get("aliases") or []] if allow_alias else []
    combined_haystack = " ".join([name_l, addr_l, *aliases_l])

    score = 0.0
    if name_l == q_lower or q_lower in aliases_l:
        score += 110.0
    elif name_l.startswith(q_lower) or any(a.startswith(q_lower) for a in aliases_l):
        score += 72.0
    elif q_lower in name_l:
        score += 48.0

    name_plus_alias = " ".join([name_l, *aliases_l])
    if query_tokens:
        name_hits = sum(1 for tok in query_tokens if tok in name_plus_alias)
        total_hits = sum(1 for tok in query_tokens if tok in combined_haystack)
        name_ratio = name_hits / len(query_tokens)
        total_ratio = total_hits / len(query_tokens)
        score += 42.0 * name_ratio + 26.0 * total_ratio
    else:
        total_ratio = 1.0 if q_lower in combined_haystack else 0.0

    # Penalize unrelated matches whose name, aliases, and full address contain zero query tokens
    if total_ratio == 0.0:
        score -= 85.0

    # Geographic importance + OSM tier balance
    score += float(cand.get("importance") or 0.0) * 35.0
    t_l = (cand.get("type") or "").lower()
    if t_l == "city":
        score += 22.0
    elif t_l in {"town", "university", "aerodrome", "station"}:
        score += 18.0
    elif t_l in {"suburb", "college", "hospital", "bus_station", "trunk", "motorway"}:
        score += 14.0
    elif cand["bucket"] == "city_locality" and t_l != "administrative":
        score += 10.0
    elif cand["bucket"] == "landmark_institution":
        score += 9.0
    elif cand["bucket"] == "road_junction":
        score += 7.0
    elif t_l == "administrative":
        score += 4.0

    return score, total_ratio


def _canonical_name(name: str) -> str:
    s = name.lower().strip()
    for prefix in ("town of ", "city of "):
        if s.startswith(prefix):
            s = s[len(prefix) :]
    for suffix in (" municipal corporation", " municipality", " district", " metropolitan area"):
        if s.endswith(suffix):
            s = s[: -len(suffix)]
    s = re.sub(r"[^a-z0-9]+", " ", s).strip()
    return s


def _deduplicate_candidates(scored: list[dict[str, Any]]) -> list[dict[str, Any]]:
    kept: list[dict[str, Any]] = []
    for cand in scored:
        c_norm = _canonical_name(cand["place_name"])
        matched_prev: dict[str, Any] | None = None
        for prev in kept:
            p_norm = _canonical_name(prev["place_name"])
            dist_km = _haversine_km(cand["lat"], cand["lon"], prev["lat"], prev["lon"])

            if c_norm and c_norm == p_norm:
                max_dup_km = 4.5 if cand["bucket"] in {"city_locality", "road_junction"} else 0.5
                if dist_km <= max_dup_km and (cand["bucket"] == prev["bucket"] or dist_km <= 0.6):
                    matched_prev = prev
                    break
                if cand["full_address"].lower() == prev["full_address"].lower():
                    matched_prev = prev
                    break
            elif dist_km <= 0.12 and (c_norm in p_norm or p_norm in c_norm) and cand["bucket"] == prev["bucket"]:
                matched_prev = prev
                break

        if matched_prev is None:
            kept.append(cand)
        elif cand.get("source") == "nominatim" and len(cand["full_address"]) > len(matched_prev["full_address"]):
            matched_prev["full_address"] = cand["full_address"]
    return kept


def _select_balanced_results(deduped: list[dict[str, Any]], limit: int) -> list[dict[str, Any]]:
    """Select top ranked results while preserving multi-category diversity on broad queries."""
    if len(deduped) <= limit:
        return deduped

    by_bucket: dict[str, list[dict[str, Any]]] = {
        "city_locality": [],
        "landmark_institution": [],
        "road_junction": [],
        "other": [],
    }
    for item in deduped:
        by_bucket.setdefault(item["bucket"], []).append(item)

    chosen: list[dict[str, Any]] = []
    chosen_ids: set[int] = set()

    # Guarantee top match leads first
    top = deduped[0]
    chosen.append(top)
    chosen_ids.add(id(top))

    # Reserve up to 3 top city/localities, 3 landmarks/institutions, 2 roads/junctions when available
    quotas = [("city_locality", 3), ("landmark_institution", 3), ("road_junction", 2), ("other", 1)]
    for bucket, quota in quotas:
        count_in_bucket = sum(1 for c in chosen if c["bucket"] == bucket)
        for cand in by_bucket.get(bucket, []):
            if count_in_bucket >= quota or len(chosen) >= limit:
                break
            if id(cand) not in chosen_ids:
                chosen.append(cand)
                chosen_ids.add(id(cand))
                count_in_bucket += 1

    # Fill remaining slots strictly by global relevance score
    for cand in deduped:
        if len(chosen) >= limit:
            break
        if id(cand) not in chosen_ids:
            chosen.append(cand)
            chosen_ids.add(id(cand))

    chosen.sort(key=lambda x: x["relevance_score"], reverse=True)
    return chosen


def search_locations(query: str, limit: int = 10) -> dict[str, Any]:
    """Search global OpenStreetMap sources dynamically and return deduplicated, category-ranked matches."""
    cleaned = " ".join(str(query or "").split())
    if len(cleaned) < 2:
        raise GeocodingError(
            "query_too_short",
            "Enter at least 2 characters to search for a place or address.",
            http_status=400,
        )
    if len(cleaned) > 160:
        cleaned = cleaned[:160]

    clamped_limit = max(1, min(15, int(limit or 10)))
    cache_key = (cleaned.lower(), clamped_limit)
    cached = _cache_get(_SEARCH_CACHE, cache_key)
    if cached is not None:
        cached["cache_hit"] = True
        return cached

    nom_params = {
        "q": cleaned,
        "format": "jsonv2",
        "addressdetails": 1,
        "namedetails": 1,
        "dedupe": 1,
        "limit": max(12, clamped_limit),
    }

    nom_raw: Any = None
    nom_error: GeocodingError | None = None
    photon_raw: list[dict[str, Any]] = []

    def _run_nom() -> Any:
        return _perform_nominatim_get(NOMINATIM_SEARCH_URL, nom_params)

    def _run_photon() -> list[dict[str, Any]]:
        return _perform_photon_search(cleaned, limit=max(16, clamped_limit + 6))

    with ThreadPoolExecutor(max_workers=2) as pool:
        fut_nom = pool.submit(_run_nom)
        fut_pho = pool.submit(_run_photon)
        try:
            nom_raw = fut_nom.result()
        except GeocodingError as exc:
            nom_error = exc
        photon_raw = fut_pho.result()

    if nom_raw is not None and not isinstance(nom_raw, list):
        nom_error = GeocodingError(
            "geocoding_invalid_response",
            "Unexpected geocoding search payload format.",
            http_status=502,
        )
        nom_raw = None

    # If Nominatim failed AND Photon returned nothing, propagate typed Nominatim error
    if nom_raw is None and not photon_raw and nom_error is not None:
        raise nom_error

    candidates: list[dict[str, Any]] = []
    if isinstance(nom_raw, list):
        for item in nom_raw:
            norm = _normalize_nominatim_item(item)
            if norm is not None:
                candidates.append(norm)
    for feat in photon_raw:
        norm = _normalize_photon_feature(feat)
        if norm is not None:
            candidates.append(norm)

    q_lower = cleaned.lower()
    query_tokens = [tok for tok in re.findall(r"[a-z0-9]+", q_lower) if len(tok) >= 2]
    filtered = [c for c in candidates if not _is_low_value_noise(c, q_lower)]

    scored: list[dict[str, Any]] = []
    for c in filtered:
        sc, ratio = _score_candidate(c, q_lower, query_tokens)
        c["relevance_score"] = round(sc, 2)
        c["token_ratio"] = ratio
        scored.append(c)

    # Filter out completely unrelated zero-token matches when relevant matches exist
    relevant = [c for c in scored if c["token_ratio"] > 0.0]
    pool_list = relevant if relevant else scored
    pool_list.sort(key=lambda x: x["relevance_score"], reverse=True)

    deduped = _deduplicate_candidates(pool_list)
    selected = _select_balanced_results(deduped, clamped_limit)

    results_out = [
        {
            "place_id": item["place_id"],
            "place_name": item["place_name"],
            "full_address": item["full_address"],
            "subtitle": item["subtitle"],
            "lat": item["lat"],
            "lon": item["lon"],
            "category": item["category"],
            "type": item["type"],
            "category_group": item["bucket"],
            "category_label": item["category_label"],
            "relevance_score": item["relevance_score"],
        }
        for item in selected
    ]

    payload = {
        "query": cleaned,
        "count": len(results_out),
        "ambiguous": len(results_out) > 1,
        "results": results_out,
        "cache_hit": False,
        "provider": "OpenStreetMap (Nominatim + Photon)",
    }
    _cache_put(_SEARCH_CACHE, cache_key, payload)
    return payload


def reverse_geocode(lat: float | str | None, lon: float | str | None) -> dict[str, Any]:
    """Reverse geocode (lat, lon) via OpenStreetMap Nominatim, handling unmapped areas gracefully."""
    try:
        lat_val = float(lat)  # type: ignore[arg-type]
        lon_val = float(lon)  # type: ignore[arg-type]
    except (TypeError, ValueError) as exc:
        raise GeocodingError(
            "invalid_coordinates",
            "Provide valid numeric 'lat' and 'lon' query parameters.",
            http_status=400,
        ) from exc

    if not math.isfinite(lat_val) or not math.isfinite(lon_val) or not (-90.0 <= lat_val <= 90.0) or not (-180.0 <= lon_val <= 180.0):
        raise GeocodingError(
            "invalid_coordinates",
            "Latitude must be between -90 and 90 and longitude between -180 and 180.",
            http_status=400,
        )

    lat = lat_val
    lon = lon_val

    cache_key = (round(lat, 4), round(lon, 4))
    cached = _cache_get(_REVERSE_CACHE, cache_key)
    if cached is not None:
        cached["lat"] = round(lat, 6)
        cached["lon"] = round(lon, 6)
        cached["cache_hit"] = True
        return cached

    raw = _perform_nominatim_get(
        NOMINATIM_REVERSE_URL,
        {
            "lat": f"{lat:.6f}",
            "lon": f"{lon:.6f}",
            "format": "jsonv2",
            "zoom": 18,
            "addressdetails": 1,
            "namedetails": 1,
        },
    )

    if not isinstance(raw, dict) or raw.get("error") or not str(raw.get("display_name") or "").strip():
        payload = {
            "available": False,
            "place_name": "Address unavailable at this coordinate",
            "full_address": f"No mapped OpenStreetMap street address found at {lat:.4f}, {lon:.4f}. Manual coordinates remain usable.",
            "subtitle": "Unmapped / off-road location",
            "lat": round(lat, 6),
            "lon": round(lon, 6),
            "cache_hit": False,
            "provider": "OpenStreetMap Nominatim",
        }
        _cache_put(_REVERSE_CACHE, cache_key, payload)
        return payload

    place_name = _extract_place_name(raw)
    full_address = str(raw.get("display_name") or "").strip()
    payload = {
        "available": True,
        "place_name": place_name,
        "full_address": full_address,
        "subtitle": _extract_context_subtitle(raw),
        "lat": round(lat, 6),
        "lon": round(lon, 6),
        "cache_hit": False,
        "provider": "OpenStreetMap Nominatim",
    }
    _cache_put(_REVERSE_CACHE, cache_key, payload)
    return payload
