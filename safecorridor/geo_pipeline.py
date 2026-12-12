"""Geospatial pipeline for extracting, projecting, and segmenting rural road corridors."""

from __future__ import annotations

import math
import re
import tempfile
import xml.etree.ElementTree as ET
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import geopandas as gpd
import networkx as nx
import osmnx as ox
import requests
from pyproj import Transformer
from shapely.geometry import LineString, Point
from shapely.ops import substring

from safecorridor.config import DESIGN_ASSUMPTIONS

MAX_CORRIDOR_STRAIGHT_KM = 100.0


def haversine_km(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    """Compute straight-line great-circle distance in kilometres between two WGS84 points."""
    r_km = 6371.0
    d_lat = math.radians(lat2 - lat1)
    d_lon = math.radians(lon2 - lon1)
    a = (
        math.sin(d_lat / 2.0) ** 2
        + math.cos(math.radians(lat1)) * math.cos(math.radians(lat2)) * math.sin(d_lon / 2.0) ** 2
    )
    return 2.0 * r_km * math.atan2(math.sqrt(a), math.sqrt(max(0.0, 1.0 - a)))

DRIVEABLE_HIGHWAYS = {
    "motorway",
    "trunk",
    "primary",
    "secondary",
    "tertiary",
    "unclassified",
    "residential",
    "motorway_link",
    "trunk_link",
    "primary_link",
    "secondary_link",
    "tertiary_link",
}

OSM_HEADERS = {
    "User-Agent": "SafeCorridorAI-HackPulse/0.1 (IIT-Madras-Road-Safety-Hackathon)"
}


def parse_maxspeed_kmh(raw_maxspeed: Any) -> int | None:
    """Parse an OSM maxspeed tag into integer km/h if mapped, else None."""
    if raw_maxspeed is None:
        return None
    if isinstance(raw_maxspeed, list):
        vals = [parse_maxspeed_kmh(item) for item in raw_maxspeed]
        valid = [v for v in vals if v is not None]
        return min(valid) if valid else None
    text = str(raw_maxspeed).strip().lower()
    if not text or text in {"none", "nan", "signals", "variable", "walk"}:
        return None
    match = re.search(r"(\d+(?:\.\d+)?)", text)
    if not match:
        return None
    val = float(match.group(1))
    if "mph" in text:
        val *= 1.60934
    val_int = int(round(val))
    return val_int if 10 <= val_int <= 140 else None


def normalize_highway_tag(raw_highway: Any) -> str:
    """Normalize OSM highway attribute to a primary lowercase string."""
    if isinstance(raw_highway, list) and raw_highway:
        return str(raw_highway[0]).lower()
    if raw_highway is None:
        return "unclassified"
    val = str(raw_highway).lower()
    return "unclassified" if val in {"nan", "none", ""} else val


def normalize_name_tag(raw_name: Any) -> str:
    """Normalize OSM road name attribute."""
    if isinstance(raw_name, list) and raw_name:
        return str(raw_name[0])
    if raw_name is None:
        return "Unnamed Rural Road"
    val = str(raw_name).strip()
    return "Unnamed Rural Road" if val.lower() in {"nan", "none", ""} else val


def fetch_elevations_open_meteo(
    latlons: list[tuple[float, float]],
    timeout_sec: float = 12.0,
) -> tuple[list[float | None], str]:
    """Fetch terrain elevation (meters) from Open-Meteo Elevation API in deduplicated batches."""
    if not latlons:
        return [], "unavailable"

    # Deduplicate adjacent segment boundary points to reduce API batches on long corridors (~33% fewer calls)
    unique_points: list[tuple[float, float]] = []
    coord_to_idx: dict[tuple[float, float], int] = {}
    point_indices: list[int] = []
    for lat, lon in latlons:
        key = (round(lat, 5), round(lon, 5))
        if key not in coord_to_idx:
            coord_to_idx[key] = len(unique_points)
            unique_points.append(key)
        point_indices.append(coord_to_idx[key])

    unique_elevs: list[float | None] = []
    batch_size = 95
    try:
        import time

        with requests.Session() as session:
            for i in range(0, len(unique_points), batch_size):
                if i > 0:
                    time.sleep(0.45)
                batch = unique_points[i : i + batch_size]
                lats = ",".join(f"{lat:.5f}" for lat, _ in batch)
                lons = ",".join(f"{lon:.5f}" for _, lon in batch)
                resp = session.get(
                    "https://api.open-meteo.com/v1/elevation",
                    params={"latitude": lats, "longitude": lons},
                    timeout=timeout_sec,
                )
                resp.raise_for_status()
                payload = resp.json()
                elevs = payload.get("elevation")
                if not isinstance(elevs, list) or len(elevs) != len(batch):
                    return [None] * len(latlons), "unavailable"
                for val in elevs:
                    unique_elevs.append(float(val) if val is not None else None)
        return [unique_elevs[idx] for idx in point_indices], "Open-Meteo Elevation (Copernicus/SRTM DEM)"
    except Exception:
        return [None] * len(latlons), "unavailable"


def _orient_edge_coords(
    coords: list[tuple[float, float]],
    u_xy: tuple[float, float],
    v_xy: tuple[float, float],
) -> list[tuple[float, float]]:
    """Ensure edge polyline runs from u_xy toward v_xy."""
    if len(coords) < 2:
        return [u_xy, v_xy]
    d_start_to_u = math.hypot(coords[0][0] - u_xy[0], coords[0][1] - u_xy[1])
    d_end_to_u = math.hypot(coords[-1][0] - u_xy[0], coords[-1][1] - u_xy[1])
    if d_end_to_u < d_start_to_u:
        return list(reversed(coords))
    return coords


def _get_osrm_guide_points(
    start_lat: float,
    start_lon: float,
    end_lat: float,
    end_lon: float,
) -> tuple[list[tuple[float, float]], float]:
    """Sample overlapping guide waypoints along the real curved corridor up to 100 km."""
    straight_km = haversine_km(start_lat, start_lon, end_lat, end_lon)
    # Use wider tile spacing with larger overlapping tiles for >35 km corridors to keep request counts fast
    sample_step_deg = 0.021 if straight_km > 35.0 else 0.015
    recommended_half_deg = 0.0175 if straight_km > 35.0 else 0.015

    try:
        url = (
            f"https://router.project-osrm.org/route/v1/driving/"
            f"{start_lon:.6f},{start_lat:.6f};{end_lon:.6f},{end_lat:.6f}"
            f"?overview=simplified&geometries=geojson"
        )
        r = requests.get(url, headers=OSM_HEADERS, timeout=12)
        if r.status_code == 200:
            routes = r.json().get("routes", [])
            if routes:
                coords = routes[0]["geometry"]["coordinates"]
                if len(coords) >= 2:
                    sampled = [(float(coords[0][1]), float(coords[0][0]))]
                    for lon_c, lat_c in coords[1:-1]:
                        last_lat, last_lon = sampled[-1]
                        if math.hypot(lat_c - last_lat, lon_c - last_lon) >= sample_step_deg:
                            sampled.append((float(lat_c), float(lon_c)))
                    sampled.append((float(coords[-1][1]), float(coords[-1][0])))
                    return sampled, recommended_half_deg
    except Exception:
        pass
    span = max(abs(end_lat - start_lat), abs(end_lon - start_lon))
    n_tiles = max(3, min(70, int(math.ceil(span / sample_step_deg)) + 1))
    return (
        [
            (
                start_lat + (k / (n_tiles - 1)) * (end_lat - start_lat),
                start_lon + (k / (n_tiles - 1)) * (end_lon - start_lon),
            )
            for k in range(n_tiles)
        ],
        recommended_half_deg,
    )


def _fetch_single_osm_tile(
    clat: float,
    clon: float,
    tile_half_deg: float,
) -> bytes:
    """Download one OSM v0.6 XML bounding box tile, retrying with tighter bounds on node overflow."""
    west = clon - tile_half_deg
    south = clat - tile_half_deg
    east = clon + tile_half_deg
    north = clat + tile_half_deg

    url = f"https://api.openstreetmap.org/api/0.6/map?bbox={west:.6f},{south:.6f},{east:.6f},{north:.6f}"
    resp = requests.get(url, headers=OSM_HEADERS, timeout=30)
    if resp.status_code != 200:
        tight = tile_half_deg * 0.55
        url_tight = (
            f"https://api.openstreetmap.org/api/0.6/map?"
            f"bbox={clon - tight:.6f},{clat - tight:.6f},{clon + tight:.6f},{clat + tight:.6f}"
        )
        resp = requests.get(url_tight, headers=OSM_HEADERS, timeout=30)
        resp.raise_for_status()
    return resp.content


def _download_corridor_osm_xml(
    start_lat: float,
    start_lon: float,
    end_lat: float,
    end_lon: float,
    out_xml_path: Path,
    tile_half_deg: float = 0.015,
) -> None:
    """Fetch overlapping OSM v0.6 XML tiles along the corridor (up to 100 km) and merge elements."""
    guide_points, adaptive_half_deg = _get_osrm_guide_points(start_lat, start_lon, end_lat, end_lon)
    effective_half = max(tile_half_deg, adaptive_half_deg)

    merged_root = ET.Element("osm", {"version": "0.6", "generator": "SafeCorridorAI"})
    seen_elements: set[tuple[str, str]] = set()
    tiles_ok = 0

    with ThreadPoolExecutor(max_workers=3) as pool:
        tile_payloads = list(
            pool.map(
                lambda pt: _fetch_single_osm_tile(pt[0], pt[1], effective_half),
                guide_points,
            )
        )

    for raw_xml in tile_payloads:
        tiles_ok += 1
        tile_root = ET.fromstring(raw_xml)
        for elem in tile_root:
            if elem.tag not in {"node", "way", "relation"}:
                continue
            eid = elem.attrib.get("id")
            if not eid:
                continue
            key = (elem.tag, eid)
            if key in seen_elements:
                continue
            seen_elements.add(key)
            merged_root.append(elem)

    if tiles_ok == 0:
        raise RuntimeError("No OSM tiles could be fetched from api.openstreetmap.org.")

    tree = ET.ElementTree(merged_root)
    tree.write(out_xml_path, encoding="utf-8", xml_declaration=True)


def _filter_driveable_graph(G: nx.MultiDiGraph) -> nx.MultiDiGraph:
    """Keep driveable highway edges and largest connected component."""
    keep_edges = []
    for u, v, k, data in G.edges(keys=True, data=True):
        hw = normalize_highway_tag(data.get("highway"))
        if hw in DRIVEABLE_HIGHWAYS:
            keep_edges.append((u, v, k))
    G_sub = G.edge_subgraph(keep_edges).copy()
    G_sub.graph.update(G.graph)
    if len(G_sub.nodes) > 0 and len(G_sub.edges) > 0:
        G_sub = ox.truncate.largest_component(G_sub, strongly=False)
    return G_sub


def extract_corridor_from_osm(
    corridor_id: str,
    name: str,
    region: str,
    road_type: str,
    description: str,
    start_latlon: list[float],
    end_latlon: list[float],
    bbox_pad_deg: float = 0.015,
    segment_length_m: int | None = None,
    source_label: str = "Live OpenStreetMap Fetch (OSMnx)",
) -> dict[str, Any]:
    """Extract a road corridor via OSMnx, project via GeoPandas, and split into segments."""
    seg_len = segment_length_m or DESIGN_ASSUMPTIONS["segment_length_m"]
    min_seg_len = DESIGN_ASSUMPTIONS["min_segment_length_m"]

    start_lat, start_lon = start_latlon
    end_lat, end_lon = end_latlon

    ox.settings.use_cache = True
    ox.settings.log_console = False

    with tempfile.TemporaryDirectory() as tmpdir:
        xml_path = Path(tmpdir) / f"{corridor_id}.osm"
        _download_corridor_osm_xml(
            start_lat=start_lat,
            start_lon=start_lon,
            end_lat=end_lat,
            end_lon=end_lon,
            out_xml_path=xml_path,
            tile_half_deg=max(0.014, bbox_pad_deg),
        )

        # Build street graph from downloaded OSM XML via OSMnx
        G_raw = ox.graph_from_xml(
            xml_path,
            bidirectional=False,
            simplify=True,
            retain_all=True,
        )
        G = _filter_driveable_graph(G_raw)
        if len(G.nodes) == 0 or len(G.edges) == 0:
            raise ValueError("Extracted OSM graph contains no driveable road edges.")

        orig_node = ox.distance.nearest_nodes(G, X=start_lon, Y=start_lat)
        dest_node = ox.distance.nearest_nodes(G, X=end_lon, Y=end_lat)
        route_nodes = ox.shortest_path(G, orig_node, dest_node, weight="length")

        # Fallback: if one-way direction prevents path, try undirected connectivity
        if not route_nodes or len(route_nodes) < 2:
            G_bi = ox.graph_from_xml(
                xml_path,
                bidirectional=True,
                simplify=True,
                retain_all=True,
            )
            G_bi = _filter_driveable_graph(G_bi)
            orig_node = ox.distance.nearest_nodes(G_bi, X=start_lon, Y=start_lat)
            dest_node = ox.distance.nearest_nodes(G_bi, X=end_lon, Y=end_lat)
            route_nodes = ox.shortest_path(G_bi, orig_node, dest_node, weight="length")
            G = G_bi

        if not route_nodes or len(route_nodes) < 2:
            raise ValueError("No driveable OSM route found between the specified endpoints.")

        edge_records: list[dict[str, Any]] = []
        stitched_coords_4326: list[tuple[float, float]] = []

        for u, v in zip(route_nodes[:-1], route_nodes[1:]):
            edge_dict = G.get_edge_data(u, v)
            if not edge_dict:
                continue
            best_edge = min(edge_dict.values(), key=lambda d: d.get("length", float("inf")))
            u_data = G.nodes[u]
            v_data = G.nodes[v]
            u_xy = (float(u_data["x"]), float(u_data["y"]))
            v_xy = (float(v_data["x"]), float(v_data["y"]))

            geom = best_edge.get("geometry")
            if geom is not None and isinstance(geom, LineString):
                coords = [(float(x), float(y)) for x, y in geom.coords]
            else:
                coords = [u_xy, v_xy]
            coords = _orient_edge_coords(coords, u_xy, v_xy)

            if stitched_coords_4326 and stitched_coords_4326[-1] == coords[0]:
                stitched_coords_4326.extend(coords[1:])
            else:
                stitched_coords_4326.extend(coords)

            edge_records.append(
                {
                    "u": int(u),
                    "v": int(v),
                    "highway": normalize_highway_tag(best_edge.get("highway")),
                    "maxspeed_kmh": parse_maxspeed_kmh(best_edge.get("maxspeed")),
                    "road_name": normalize_name_tag(best_edge.get("name")),
                    "geometry": LineString(coords),
                }
            )

        if len(stitched_coords_4326) < 2:
            raise ValueError("Extracted route polyline has fewer than 2 coordinates.")

        edges_gdf = gpd.GeoDataFrame(edge_records, crs="EPSG:4326")
        utm_crs = edges_gdf.estimate_utm_crs()
        edges_utm = edges_gdf.to_crs(utm_crs)

        corridor_gdf_4326 = gpd.GeoDataFrame(
            [{"geometry": LineString(stitched_coords_4326)}], crs="EPSG:4326"
        )
        corridor_utm_geom: LineString = corridor_gdf_4326.to_crs(utm_crs).geometry.iloc[0]
        to_wgs84 = Transformer.from_crs(utm_crs, "EPSG:4326", always_xy=True)

        # Junction nodes along route (degree / street_count >= 3)
        route_node_set = set(route_nodes)
        junctions_utm: list[dict[str, Any]] = []
        for node_id in route_nodes:
            ndata = G.nodes[node_id]
            sc = int(ndata.get("street_count", 0) or G.degree(node_id))
            if sc >= 3:
                pt_gdf = gpd.GeoDataFrame(
                    [{"geometry": Point(float(ndata["x"]), float(ndata["y"]))}],
                    crs="EPSG:4326",
                ).to_crs(utm_crs)
                pt_utm = pt_gdf.geometry.iloc[0]
                junctions_utm.append(
                    {
                        "node_id": int(node_id),
                        "lat": float(ndata["y"]),
                        "lon": float(ndata["x"]),
                        "utm_x": float(pt_utm.x),
                        "utm_y": float(pt_utm.y),
                        "street_count": sc,
                        "type": "highway_junction" if sc >= 4 else "side_road_junction",
                    }
                )

        # Nearby settlements & residential zones from the same OSM XML via OSMnx
        settlements_utm: list[dict[str, Any]] = []
        settlements_status = "OpenStreetMap (place / residential tags)"
        try:
            places_gdf = ox.features_from_xml(
                xml_path,
                tags={
                    "place": ["village", "town", "hamlet", "suburb", "neighbourhood", "city"],
                    "landuse": "residential",
                },
            )
            if not places_gdf.empty:
                places_utm = places_gdf.to_crs(utm_crs)
                seen_names: set[str] = set()
                for _, row in places_utm.iterrows():
                    geom = row.geometry
                    if geom is None or geom.is_empty:
                        continue
                    centroid_utm = geom.centroid
                    dist_to_corridor = centroid_utm.distance(corridor_utm_geom)
                    if dist_to_corridor > 1200:
                        continue
                    place_tag = str(row.get("place", "") or "").lower()
                    landuse_tag = str(row.get("landuse", "") or "").lower()
                    raw_pname = row.get("name")
                    pname = (
                        str(raw_pname).strip()
                        if raw_pname is not None
                        and str(raw_pname).strip().lower() not in {"nan", "none", ""}
                        else ("Residential Zone" if landuse_tag == "residential" else "Mapped Settlement")
                    )
                    key = f"{pname}:{round(centroid_utm.x / 200)}:{round(centroid_utm.y / 200)}"
                    if key in seen_names:
                        continue
                    seen_names.add(key)
                    lon_c, lat_c = to_wgs84.transform(centroid_utm.x, centroid_utm.y)
                    settlements_utm.append(
                        {
                            "name": pname,
                            "place_type": place_tag if place_tag and place_tag != "nan" else landuse_tag,
                            "lat": float(lat_c),
                            "lon": float(lon_c),
                            "utm_x": float(centroid_utm.x),
                            "utm_y": float(centroid_utm.y),
                        }
                    )
        except Exception:
            settlements_status = "unavailable_or_empty"

    # Partition corridor into uniform segments
    total_len_m = float(corridor_utm_geom.length)
    cut_distances = list(range(0, int(total_len_m), seg_len))
    if not cut_distances:
        cut_distances = [0]

    raw_segments: list[dict[str, Any]] = []
    for start_d in cut_distances:
        end_d = min(float(start_d + seg_len), total_len_m)
        if end_d - start_d < min_seg_len and raw_segments:
            prev = raw_segments[-1]
            prev["end_m"] = end_d
            prev["utm_geom"] = substring(corridor_utm_geom, prev["start_m"], end_d)
            continue
        seg_geom = substring(corridor_utm_geom, float(start_d), end_d)
        if seg_geom.is_empty or seg_geom.length < 10:
            continue
        raw_segments.append(
            {
                "segment_index": len(raw_segments) + 1,
                "start_m": float(start_d),
                "end_m": end_d,
                "utm_geom": seg_geom,
            }
        )

    # Fetch elevation for segment boundaries + midpoints
    elev_query_points: list[tuple[float, float]] = []
    for seg in raw_segments:
        g = seg["utm_geom"]
        coords = list(g.coords)
        p_start = coords[0]
        p_mid = g.interpolate(0.5, normalized=True)
        p_end = coords[-1]
        for px, py in [p_start, (p_mid.x, p_mid.y), p_end]:
            lon_w, lat_w = to_wgs84.transform(px, py)
            elev_query_points.append((lat_w, lon_w))

    elevations, elevation_source = fetch_elevations_open_meteo(elev_query_points)

    segments_out: list[dict[str, Any]] = []
    mapped_maxspeed_count = 0

    for i, seg in enumerate(raw_segments):
        g_utm: LineString = seg["utm_geom"]
        mid_utm = g_utm.interpolate(0.5, normalized=True)

        edge_dists = edges_utm.geometry.distance(mid_utm)
        nearest_edge = edges_utm.loc[edge_dists.idxmin()]

        maxspeed_kmh = (
            int(nearest_edge["maxspeed_kmh"])
            if nearest_edge["maxspeed_kmh"] is not None
            and not (isinstance(nearest_edge["maxspeed_kmh"], float) and math.isnan(nearest_edge["maxspeed_kmh"]))
            else None
        )
        if maxspeed_kmh is not None:
            mapped_maxspeed_count += 1

        wgs84_coords = [
            [round(lon_w, 6), round(lat_w, 6)]
            for lon_w, lat_w in (to_wgs84.transform(x, y) for x, y in g_utm.coords)
        ]
        mid_lon, mid_lat = to_wgs84.transform(mid_utm.x, mid_utm.y)

        e_start = elevations[i * 3] if i * 3 < len(elevations) else None
        e_mid = elevations[i * 3 + 1] if i * 3 + 1 < len(elevations) else None
        e_end = elevations[i * 3 + 2] if i * 3 + 2 < len(elevations) else None

        segments_out.append(
            {
                "segment_id": f"SEG-{seg['segment_index']:03d}",
                "segment_index": seg["segment_index"],
                "start_chainage_m": round(seg["start_m"], 1),
                "end_chainage_m": round(seg["end_m"], 1),
                "length_m": round(float(g_utm.length), 1),
                "road_name": str(nearest_edge["road_name"]),
                "highway": str(nearest_edge["highway"]),
                "posted_maxspeed_kmh": maxspeed_kmh,
                "elev_start_m": round(e_start, 1) if e_start is not None else None,
                "elev_mid_m": round(e_mid, 1) if e_mid is not None else None,
                "elev_end_m": round(e_end, 1) if e_end is not None else None,
                "midpoint": [round(mid_lat, 6), round(mid_lon, 6)],
                "utm_coords": [[round(x, 2), round(y, 2)] for x, y in g_utm.coords],
                "coordinates_geojson": wgs84_coords,
            }
        )

    center_pt = corridor_utm_geom.interpolate(0.5, normalized=True)
    center_lon, center_lat = to_wgs84.transform(center_pt.x, center_pt.y)

    return {
        "corridor_id": corridor_id,
        "name": name,
        "region": region,
        "road_type": road_type,
        "description": description,
        "is_demo_corridor": True,
        "data_provenance": {
            "geometry_source": source_label,
            "elevation_source": elevation_source,
            "settlement_source": settlements_status,
            "extracted_at_utc": datetime.now(timezone.utc).isoformat(),
            "utm_crs": str(utm_crs),
            "route_node_count": len(route_node_set),
            "mapped_maxspeed_segments": mapped_maxspeed_count,
            "total_segments": len(segments_out),
        },
        "summary": {
            "total_length_km": round(total_len_m / 1000.0, 2),
            "segment_length_target_m": seg_len,
            "segment_count": len(segments_out),
            "junction_count": len(junctions_utm),
            "settlement_count": len(settlements_utm),
            "center": [round(center_lat, 6), round(center_lon, 6)],
            "start": [round(start_lat, 6), round(start_lon, 6)],
            "end": [round(end_lat, 6), round(end_lon, 6)],
        },
        "junctions": junctions_utm,
        "settlements": settlements_utm,
        "segments": segments_out,
    }
