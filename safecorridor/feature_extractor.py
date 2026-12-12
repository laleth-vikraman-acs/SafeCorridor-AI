"""Deterministic geospatial feature extraction for road segments."""

from __future__ import annotations

import math
from typing import Any

from shapely.geometry import LineString, Point

from safecorridor.config import DESIGN_ASSUMPTIONS


def _sample_polyline_points(line: LineString, step_m: float) -> list[tuple[float, float]]:
    """Sample points along a UTM LineString at uniform chord spacing."""
    total_len = float(line.length)
    if total_len <= 0:
        return []
    n_steps = max(2, int(round(total_len / step_m)))
    pts: list[tuple[float, float]] = []
    for k in range(n_steps + 1):
        d = min(total_len, (k / n_steps) * total_len)
        pt = line.interpolate(d)
        pts.append((float(pt.x), float(pt.y)))
    return pts


def _compute_curvature_metrics(utm_coords: list[list[float]], length_m: float) -> dict[str, Any]:
    """Compute minimum curve radius (m) and total deflection angle (deg) in UTM space."""
    if not utm_coords or len(utm_coords) < 2 or length_m < 25.0:
        return {
            "geometry_complete": False,
            "min_curve_radius_m": None,
            "total_deflection_deg": None,
            "curvature_deg_per_100m": None,
            "curve_class": "Insufficient Geometry",
        }

    line = LineString([(p[0], p[1]) for p in utm_coords])
    pts = _sample_polyline_points(line, DESIGN_ASSUMPTIONS["chord_step_m"])
    if len(pts) < 3:
        pts = [(float(p[0]), float(p[1])) for p in utm_coords]

    if len(pts) < 3:
        return {
            "geometry_complete": True,
            "min_curve_radius_m": None,
            "total_deflection_deg": 0.0,
            "curvature_deg_per_100m": 0.0,
            "curve_class": "Straight",
        }

    radii: list[float] = []
    total_deflection = 0.0

    for i in range(1, len(pts) - 1):
        x1, y1 = pts[i - 1]
        x2, y2 = pts[i]
        x3, y3 = pts[i + 1]

        vx1, vy1 = x2 - x1, y2 - y1
        vx2, vy2 = x3 - x2, y3 - y2
        a = math.hypot(vx1, vy1)
        b = math.hypot(vx2, vy2)
        c = math.hypot(x3 - x1, y3 - y1)
        if a < 1.0 or b < 1.0 or c < 1.0:
            continue

        cross = vx1 * vy2 - vy1 * vx2
        dot = vx1 * vx2 + vy1 * vy2
        angle_rad = abs(math.atan2(cross, dot))
        angle_deg = math.degrees(angle_rad)
        total_deflection += angle_deg

        # Twice triangle area = |cross|
        twice_area = abs((x2 - x1) * (y3 - y1) - (y2 - y1) * (x3 - x1))
        if twice_area > 1e-2 and angle_deg >= 3.0:
            r = (a * b * c) / (2.0 * twice_area)
            if r >= 10.0:
                radii.append(r)

    min_r = round(min(radii), 1) if radii else None
    curv_per_100m = round((total_deflection / length_m) * 100.0, 1) if length_m > 0 else 0.0
    total_deflection_r = round(total_deflection, 1)

    if min_r is not None and min_r < 55:
        curve_class = "Hairpin / Very Sharp Bend"
    elif min_r is not None and min_r < 120:
        curve_class = "Sharp Curve"
    elif min_r is not None and min_r < 260:
        curve_class = "Moderate Curve"
    elif total_deflection_r >= 15.0:
        curve_class = "Gentle Bend"
    else:
        curve_class = "Straight"

    return {
        "geometry_complete": True,
        "min_curve_radius_m": min_r,
        "total_deflection_deg": total_deflection_r,
        "curvature_deg_per_100m": curv_per_100m,
        "curve_class": curve_class,
    }


def extract_corridor_features(corridor: dict[str, Any]) -> list[dict[str, Any]]:
    """Compute geometric, junction, settlement, gradient, and visibility features per segment."""
    segments = corridor.get("segments", [])
    junctions = corridor.get("junctions", [])
    settlements = corridor.get("settlements", [])

    j_pts = [(j, Point(j["utm_x"], j["utm_y"])) for j in junctions if "utm_x" in j and "utm_y" in j]
    s_pts = [(s, Point(s["utm_x"], s["utm_y"])) for s in settlements if "utm_x" in s and "utm_y" in s]

    enriched: list[dict[str, Any]] = []

    for seg in segments:
        utm_coords = seg.get("utm_coords", [])
        length_m = float(seg.get("length_m", 0.0) or 0.0)
        curv = _compute_curvature_metrics(utm_coords, length_m)

        line_utm = LineString([(p[0], p[1]) for p in utm_coords]) if len(utm_coords) >= 2 else None

        # Gradient calculation
        e_start = seg.get("elev_start_m")
        e_end = seg.get("elev_end_m")
        if e_start is not None and e_end is not None and length_m > 0:
            gradient_pct = round(((float(e_end) - float(e_start)) / length_m) * 100.0, 2)
        else:
            gradient_pct = None

        # Junction proximity & density
        nearest_j_m: float | None = None
        junctions_100m = 0
        if line_utm is not None and j_pts:
            dists = [float(line_utm.distance(pt)) for _, pt in j_pts]
            nearest_j_m = round(min(dists), 1)
            junctions_100m = sum(1 for d in dists if d <= 100.0)

        # Settlement proximity
        nearest_s_m: float | None = None
        nearest_s_name: str | None = None
        if line_utm is not None and s_pts:
            best_d = float("inf")
            best_name = None
            for s_obj, pt in s_pts:
                d = float(line_utm.distance(pt))
                if d < best_d:
                    best_d = d
                    best_name = s_obj.get("name")
            nearest_s_m = round(best_d, 1)
            nearest_s_name = best_name

        enriched.append(
            {
                **seg,
                **curv,
                "gradient_pct": gradient_pct,
                "abs_gradient_pct": round(abs(gradient_pct), 2) if gradient_pct is not None else None,
                "nearest_junction_m": nearest_j_m,
                "junctions_within_100m": junctions_100m,
                "nearest_settlement_m": nearest_s_m,
                "nearest_settlement_name": nearest_s_name,
                "sharp_bend_after_straight": False,
                "curve_near_crest": False,
                "curve_after_descent": False,
            }
        )

    # Sequential approach / visibility indicators across consecutive segments
    for idx, feat in enumerate(enriched):
        min_r = feat["min_curve_radius_m"]
        curv_100 = feat["curvature_deg_per_100m"] or 0.0
        grad = feat["gradient_pct"]

        if idx >= 2 and min_r is not None and (min_r < 140 or curv_100 > 22):
            prev1 = enriched[idx - 1]["curvature_deg_per_100m"] or 0.0
            prev2 = enriched[idx - 2]["curvature_deg_per_100m"] or 0.0
            if prev1 < 12.0 and prev2 < 12.0:
                feat["sharp_bend_after_straight"] = True

        if idx >= 1 and grad is not None:
            prev_grad = enriched[idx - 1]["gradient_pct"]
            if prev_grad is not None:
                if prev_grad >= 2.0 and grad <= -1.5 and min_r is not None and min_r < 240:
                    feat["curve_near_crest"] = True
                if prev_grad <= -4.0 and min_r is not None and min_r < 190:
                    feat["curve_after_descent"] = True

    return enriched
