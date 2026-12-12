"""Transparent, explainable risk scoring and geometry-based advisory speed engine."""

from __future__ import annotations

import math
from typing import Any

from safecorridor.config import DESIGN_ASSUMPTIONS, RISK_WEIGHTS


def _lerp_clamp(val: float, x0: float, y0: float, x1: float, y1: float) -> float:
    """Piecewise linear interpolation clamped to [min(y0,y1), max(y0,y1)]."""
    if x1 == x0:
        return y0
    t = max(0.0, min(1.0, (val - x0) / (x1 - x0)))
    return y0 + t * (y1 - y0)


def _score_curvature(min_r: float | None, deflection_deg: float | None) -> float:
    if min_r is None:
        d = float(deflection_deg or 0.0)
        return round(min(0.18, d / 120.0), 3)
    if min_r <= 35.0:
        base = 1.0
    elif min_r <= 70.0:
        base = _lerp_clamp(min_r, 35.0, 1.0, 70.0, 0.78)
    elif min_r <= 140.0:
        base = _lerp_clamp(min_r, 70.0, 0.78, 140.0, 0.48)
    elif min_r <= 280.0:
        base = _lerp_clamp(min_r, 140.0, 0.48, 280.0, 0.20)
    else:
        base = _lerp_clamp(min_r, 280.0, 0.20, 600.0, 0.04)

    deflect_bonus = min(0.12, max(0.0, ((deflection_deg or 0.0) - 25.0) / 300.0))
    return round(min(1.0, base + deflect_bonus), 3)


def _score_junction(nearest_j_m: float | None, count_100m: int) -> float:
    if nearest_j_m is None:
        return 0.0
    if nearest_j_m <= 20.0:
        base = 0.70
    elif nearest_j_m <= 60.0:
        base = _lerp_clamp(nearest_j_m, 20.0, 0.70, 60.0, 0.45)
    elif nearest_j_m <= 140.0:
        base = _lerp_clamp(nearest_j_m, 60.0, 0.45, 140.0, 0.15)
    else:
        base = 0.0
    density_bonus = min(0.30, max(0, count_100m - 1) * 0.15)
    return round(min(1.0, base + density_bonus), 3)


def _score_settlement(nearest_s_m: float | None) -> float:
    if nearest_s_m is None:
        return 0.0
    if nearest_s_m <= 100.0:
        return 0.92
    if nearest_s_m <= 250.0:
        return round(_lerp_clamp(nearest_s_m, 100.0, 0.92, 250.0, 0.62), 3)
    if nearest_s_m <= 500.0:
        return round(_lerp_clamp(nearest_s_m, 250.0, 0.62, 500.0, 0.25), 3)
    if nearest_s_m <= 800.0:
        return round(_lerp_clamp(nearest_s_m, 500.0, 0.25, 800.0, 0.05), 3)
    return 0.0


def _score_gradient(abs_grad: float | None, curve_after_descent: bool) -> float | None:
    if abs_grad is None:
        return None
    if abs_grad >= 8.0:
        base = 0.95
    elif abs_grad >= 5.0:
        base = _lerp_clamp(abs_grad, 5.0, 0.62, 8.0, 0.95)
    elif abs_grad >= 2.5:
        base = _lerp_clamp(abs_grad, 2.5, 0.28, 5.0, 0.62)
    else:
        base = _lerp_clamp(abs_grad, 0.0, 0.0, 2.5, 0.28)
    if curve_after_descent:
        base = max(base, 0.82)
    return round(min(1.0, base), 3)


def _score_context_and_condition(seg: dict[str, Any], flags: dict[str, bool]) -> float:
    val = 0.0
    if seg.get("sharp_bend_after_straight"):
        val += 0.40
    if seg.get("curve_near_crest"):
        val += 0.35
    if flags.get("is_wet"):
        val += 0.25
    if flags.get("is_fog"):
        val += 0.35
    if flags.get("is_night"):
        val += 0.20
    return round(min(1.0, val), 3)


def _risk_tier(score: float) -> str:
    if score >= 72.0:
        return "High"
    if score >= 52.0:
        return "Elevated"
    if score >= 30.0:
        return "Moderate"
    return "Low"


def _round_down_5(val_kmh: float) -> int:
    floored = int(math.floor(val_kmh / 5.0) * 5)
    return max(DESIGN_ASSUMPTIONS["min_advisory_kmh"], floored)


def _compute_advisory_speed(
    seg: dict[str, Any],
    flags: dict[str, bool],
) -> tuple[int | None, dict[str, Any]]:
    """Compute geometry-based informational advisory speed capped by posted or reference limit."""
    if not seg.get("geometry_complete"):
        return None, {
            "status": "skipped_incomplete_geometry",
            "reason": "Insufficient geometry vertices or segment length for reliable speed estimation.",
        }

    posted = seg.get("posted_maxspeed_kmh")
    highway = seg.get("highway", "default")
    ref_caps = DESIGN_ASSUMPTIONS["unmapped_rural_reference_caps_kmh"]
    ref_cap = ref_caps.get(highway, ref_caps["default"])
    effective_ceiling = posted if posted is not None else ref_cap

    candidates: list[tuple[str, float]] = [
        ("posted_or_reference_ceiling", float(effective_ceiling))
    ]

    e = DESIGN_ASSUMPTIONS["default_superelevation_e"]
    f_val = (
        DESIGN_ASSUMPTIONS["default_side_friction_f_wet"]
        if flags.get("is_wet")
        else DESIGN_ASSUMPTIONS["default_side_friction_f_dry"]
    )

    min_r = seg.get("min_curve_radius_m")
    curve_formula_kmh: float | None = None
    if min_r is not None and min_r < 500.0:
        curve_formula_kmh = math.sqrt(127.0 * float(min_r) * (e + f_val))
        candidates.append(("curve_equilibrium_formula", curve_formula_kmh))

    nearest_s = seg.get("nearest_settlement_m")
    if nearest_s is not None and nearest_s <= 160.0:
        candidates.append(("settlement_caution_cap", float(DESIGN_ASSUMPTIONS["settlement_caution_cap_kmh"])))

    nearest_j = seg.get("nearest_junction_m")
    if nearest_j is not None and nearest_j <= 40.0:
        candidates.append(("junction_caution_cap", float(DESIGN_ASSUMPTIONS["junction_caution_cap_kmh"])))

    limiting_source, raw_base = min(candidates, key=lambda item: item[1])

    # Documented operational caution step-downs
    step_downs: list[str] = []
    adjusted = raw_base

    grad = seg.get("gradient_pct")
    if grad is not None and grad <= -5.0 and min_r is not None and min_r < 220.0:
        adjusted -= 5.0
        step_downs.append("steep downhill curve (-5 km/h assumption)")

    if flags.get("is_wet") and limiting_source != "curve_equilibrium_formula":
        adjusted -= DESIGN_ASSUMPTIONS["condition_step_downs_kmh"]["wet"]
        step_downs.append(f"wet conditions (-{DESIGN_ASSUMPTIONS['condition_step_downs_kmh']['wet']} km/h assumption)")
    elif flags.get("is_wet") and limiting_source == "curve_equilibrium_formula":
        step_downs.append(f"wet friction assumption f={f_val}")

    if flags.get("is_fog"):
        adjusted -= DESIGN_ASSUMPTIONS["condition_step_downs_kmh"]["fog"]
        step_downs.append(f"fog visibility (-{DESIGN_ASSUMPTIONS['condition_step_downs_kmh']['fog']} km/h assumption)")

    if flags.get("is_night"):
        adjusted -= DESIGN_ASSUMPTIONS["condition_step_downs_kmh"]["night"]
        step_downs.append(f"night-time (-{DESIGN_ASSUMPTIONS['condition_step_downs_kmh']['night']} km/h assumption)")

    # Never exceed posted speed limit or reference ceiling
    capped = min(adjusted, float(effective_ceiling))
    advisory_kmh = _round_down_5(capped)
    if advisory_kmh > effective_ceiling:
        advisory_kmh = int(effective_ceiling)

    return advisory_kmh, {
        "status": "computed",
        "posted_limit_mapped": posted is not None,
        "posted_limit_kmh": posted,
        "reference_ceiling_kmh": effective_ceiling,
        "limiting_factor": limiting_source,
        "curve_formula_raw_kmh": round(curve_formula_kmh, 1) if curve_formula_kmh is not None else None,
        "superelevation_assumption_e": e,
        "friction_assumption_f": f_val,
        "documented_step_downs": step_downs,
    }


def _build_explanation_and_prompts(
    seg: dict[str, Any],
    advisory_kmh: int | None,
    flags: dict[str, bool],
    risk_tier: str,
) -> tuple[str, list[str], list[str]]:
    reasons: list[str] = []
    prompts: list[str] = []

    min_r = seg.get("min_curve_radius_m")
    if min_r is not None and min_r < 55:
        reasons.append(f"very sharp bend (R ≈ {min_r:.0f} m)")
        prompts.append("Inspect chevron alignment boards, curve warning signs, and edge delineators")
    elif min_r is not None and min_r < 140:
        reasons.append(f"sharp horizontal curve (R ≈ {min_r:.0f} m)")
        prompts.append("Check advance curve signage and road-edge shoulder condition")
    elif min_r is not None and min_r < 260:
        reasons.append(f"moderate curve (R ≈ {min_r:.0f} m)")

    if seg.get("sharp_bend_after_straight"):
        reasons.append("sudden bend following straight approach")
        prompts.append("Verify early advance speed-reduction markings ahead of approach transition")

    grad = seg.get("gradient_pct")
    if grad is not None:
        if seg.get("curve_after_descent"):
            reasons.append(f"curve after sustained downhill ({grad:+.1f}%)")
            prompts.append("Assess downhill braking distance, signage visibility, and guardrail condition")
        elif seg.get("curve_near_crest"):
            reasons.append("curve near vertical crest transition")
            prompts.append("Inspect crest stopping-sight distance and centreline no-overtaking markings")
        elif grad <= -5.0:
            reasons.append(f"steep downhill gradient ({grad:.1f}%)")
        elif grad >= 5.0:
            reasons.append(f"steep uphill gradient (+{grad:.1f}%)")

    nearest_j = seg.get("nearest_junction_m")
    if nearest_j is not None and nearest_j <= 60.0:
        reasons.append(f"junction proximity ({nearest_j:.0f} m)")
        prompts.append("Inspect junction sight triangles, vegetation clearance, and side-road stop/give-way signs")

    nearest_s = seg.get("nearest_settlement_m")
    s_name = seg.get("nearest_settlement_name")
    if nearest_s is not None and nearest_s <= 250.0:
        label = f"near {s_name}" if s_name else "settlement proximity"
        reasons.append(f"{label} ({nearest_s:.0f} m — vulnerable road users likely)")
        prompts.append("Consider pedestrian warning signs, transverse rumble strips, or street lighting audit")

    cond_labels: list[str] = []
    if flags.get("is_wet"):
        cond_labels.append("wet road caution")
    if flags.get("is_fog"):
        cond_labels.append("low-visibility fog")
    if flags.get("is_night"):
        cond_labels.append("night-time visibility")

    all_reasons = reasons + cond_labels
    if not all_reasons:
        all_reasons = ["gentle alignment with low mapped roadside friction"]

    if advisory_kmh is not None:
        summary = f"Advisory {advisory_kmh} km/h — " + "; ".join(all_reasons[:3]) + "."
    else:
        summary = "Advisory withheld (incomplete geometry) — " + "; ".join(all_reasons[:2]) + "."

    if not prompts and risk_tier in {"Elevated", "High"}:
        prompts.append("Prioritize field sight-distance and signage completeness verification")
    elif not prompts:
        prompts.append("Routine corridor monitoring; verify OSM speed-limit signage during field survey")

    return summary, all_reasons, prompts


def evaluate_corridor(
    corridor: dict[str, Any],
    features: list[dict[str, Any]],
    weather_context: dict[str, Any],
) -> dict[str, Any]:
    """Score every segment transparently and attach advisories, breakdowns, and summaries."""
    flags = weather_context.get("flags", {"is_wet": False, "is_fog": False, "is_night": False})
    scored_segments: list[dict[str, Any]] = []

    elev_available_count = 0
    maxspeed_available_count = 0

    for seg in features:
        c_norm = _score_curvature(seg.get("min_curve_radius_m"), seg.get("total_deflection_deg"))
        j_norm = _score_junction(seg.get("nearest_junction_m"), seg.get("junctions_within_100m", 0))
        s_norm = _score_settlement(seg.get("nearest_settlement_m"))
        g_norm = _score_gradient(seg.get("abs_gradient_pct"), bool(seg.get("curve_after_descent")))
        ctx_norm = _score_context_and_condition(seg, flags)

        if g_norm is not None:
            elev_available_count += 1
            active_weights = dict(RISK_WEIGHTS)
        else:
            # Re-normalize remaining structural weights when elevation is unavailable
            avail_sum = sum(w for k, w in RISK_WEIGHTS.items() if k != "gradient")
            active_weights = {
                k: (round(w / avail_sum, 4) if k != "gradient" else 0.0)
                for k, w in RISK_WEIGHTS.items()
            }

        if seg.get("posted_maxspeed_kmh") is not None:
            maxspeed_available_count += 1

        contributions = {
            "curvature": round(c_norm * active_weights["curvature"] * 100.0, 1),
            "junction": round(j_norm * active_weights["junction"] * 100.0, 1),
            "settlement": round(s_norm * active_weights["settlement"] * 100.0, 1),
            "gradient": round((g_norm or 0.0) * active_weights["gradient"] * 100.0, 1),
            "context_condition": round(ctx_norm * active_weights["context_condition"] * 100.0, 1),
        }
        risk_score = round(min(100.0, sum(contributions.values())), 1)
        tier = _risk_tier(risk_score)

        advisory_kmh, speed_meta = _compute_advisory_speed(seg, flags)
        explanation, reason_tags, inspection_prompts = _build_explanation_and_prompts(
            seg, advisory_kmh, flags, tier
        )

        # Keep response compact by omitting raw UTM arrays from API output
        clean_seg = {k: v for k, v in seg.items() if k != "utm_coords"}
        clean_seg.update(
            {
                "risk_score": risk_score,
                "risk_tier": tier,
                "advisory_speed_kmh": advisory_kmh,
                "speed_calculation_meta": speed_meta,
                "factor_norms": {
                    "curvature": c_norm,
                    "junction": j_norm,
                    "settlement": s_norm,
                    "gradient": g_norm,
                    "context_condition": ctx_norm,
                },
                "effective_weights": active_weights,
                "factor_contributions": contributions,
                "explanation": explanation,
                "reason_tags": reason_tags,
                "inspection_prompts": inspection_prompts,
            }
        )
        scored_segments.append(clean_seg)

    ranked_segments = sorted(
        scored_segments,
        key=lambda s: (s["risk_score"], -(s["advisory_speed_kmh"] or 999)),
        reverse=True,
    )
    for rank_idx, seg in enumerate(ranked_segments, start=1):
        seg["risk_rank"] = rank_idx

    tier_counts = {"High": 0, "Elevated": 0, "Moderate": 0, "Low": 0}
    advisory_vals = []
    for s in scored_segments:
        tier_counts[s["risk_tier"]] += 1
        if s["advisory_speed_kmh"] is not None:
            advisory_vals.append(s["advisory_speed_kmh"])

    total_segs = len(scored_segments)
    avg_risk = round(sum(s["risk_score"] for s in scored_segments) / total_segs, 1) if total_segs else 0.0
    max_risk = max((s["risk_score"] for s in scored_segments), default=0.0)
    min_advisory = min(advisory_vals) if advisory_vals else None

    data_availability = {
        "road_geometry": "Available (OpenStreetMap)",
        "elevation_gradient": (
            f"Available ({elev_available_count}/{total_segs} segments)"
            if elev_available_count == total_segs and total_segs > 0
            else (
                f"Partial ({elev_available_count}/{total_segs} segments)"
                if elev_available_count > 0
                else "Unavailable (gradient weight re-normalized)"
            )
        ),
        "posted_speed_limits": (
            f"Mapped ({maxspeed_available_count}/{total_segs} segments)"
            if maxspeed_available_count > 0
            else "Not mapped in OSM (using rural road-class reference ceilings)"
        ),
        "junctions": (
            f"Available ({corridor['summary']['junction_count']} mapped)"
            if corridor["summary"]["junction_count"] > 0
            else "None mapped along route"
        ),
        "settlements": (
            f"Available ({corridor['summary']['settlement_count']} nearby)"
            if corridor["summary"]["settlement_count"] > 0
            else "None mapped within 1.2 km"
        ),
        "weather_context": weather_context.get("source_label", "Unavailable"),
        "superelevation_pavement": "Unmapped (using conservative e=0.04 assumption)",
    }

    return {
        "corridor_id": corridor["corridor_id"],
        "name": corridor["name"],
        "region": corridor["region"],
        "road_type": corridor["road_type"],
        "description": corridor["description"],
        "is_demo_corridor": corridor.get("is_demo_corridor", True),
        "data_provenance": corridor.get("data_provenance", {}),
        "data_availability": data_availability,
        "summary": {
            **corridor["summary"],
            "avg_risk_score": avg_risk,
            "max_risk_score": max_risk,
            "min_advisory_kmh": min_advisory,
            "high_or_elevated_count": tier_counts["High"] + tier_counts["Elevated"],
            "tier_counts": tier_counts,
        },
        "weather_context": weather_context,
        "published_weights": RISK_WEIGHTS,
        "design_assumptions": DESIGN_ASSUMPTIONS,
        "junctions": corridor.get("junctions", []),
        "settlements": corridor.get("settlements", []),
        "segments": scored_segments,
        "ranked_segments": [
            {
                "segment_id": s["segment_id"],
                "risk_rank": s["risk_rank"],
                "risk_score": s["risk_score"],
                "risk_tier": s["risk_tier"],
                "advisory_speed_kmh": s["advisory_speed_kmh"],
                "road_name": s["road_name"],
                "start_chainage_m": s["start_chainage_m"],
                "end_chainage_m": s["end_chainage_m"],
                "min_curve_radius_m": s["min_curve_radius_m"],
                "gradient_pct": s["gradient_pct"],
                "nearest_junction_m": s["nearest_junction_m"],
                "nearest_settlement_m": s["nearest_settlement_m"],
                "nearest_settlement_name": s["nearest_settlement_name"],
                "factor_contributions": s["factor_contributions"],
                "explanation": s["explanation"],
                "inspection_prompts": s["inspection_prompts"],
            }
            for s in ranked_segments
        ],
    }
