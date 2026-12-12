"""Published configuration, fixed scoring weights, and documented engineering assumptions.

All weights and assumptions are fixed prior to evaluation and are never tuned
against historical crash or blackspot datasets.
"""

from __future__ import annotations

# Fixed, published 0-100 screening risk index weights (sum = 1.00)
RISK_WEIGHTS = {
    "curvature": 0.35,
    "junction": 0.20,
    "settlement": 0.20,
    "gradient": 0.15,
    "context_condition": 0.10,
}

# Documented engineering design assumptions (explicitly not empirical measurements)
DESIGN_ASSUMPTIONS = {
    "segment_length_m": 200,
    "min_segment_length_m": 45,
    "chord_step_m": 25.0,
    "default_superelevation_e": 0.04,
    "default_side_friction_f_dry": 0.14,
    "default_side_friction_f_wet": 0.10,
    "unmapped_rural_reference_caps_kmh": {
        "trunk": 80,
        "trunk_link": 60,
        "primary": 70,
        "primary_link": 50,
        "secondary": 60,
        "secondary_link": 45,
        "tertiary": 50,
        "tertiary_link": 40,
        "unclassified": 45,
        "residential": 35,
        "default": 60,
    },
    "settlement_caution_cap_kmh": 45,
    "junction_caution_cap_kmh": 50,
    "condition_step_downs_kmh": {
        "wet": 5,
        "fog": 10,
        "night": 5,
    },
    "min_advisory_kmh": 20,
    "disclaimer": (
        "INFORMATIONAL PROTOTYPE ONLY: SafeCorridor AI risk scores are transparent "
        "heuristic screening indices, not crash probabilities. Advisory speeds are "
        "condition-aware informational guidance and are NOT certified safe speeds. "
        "Advisories never override posted speed limits, traffic signs, or road laws."
    ),
}

# Predefined demonstration corridors in Tamil Nadu (relevant to IIT Madras & SKCET)
DEMO_CORRIDORS = [
    {
        "id": "mettupalayam_coonoor_nh181",
        "name": "Mettupalayam – Kallar – Coonoor Ghat (NH-181)",
        "region": "Coimbatore / Nilgiris District, Tamil Nadu",
        "road_type": "Rural Hill / Ghat Trunk Corridor",
        "description": (
            "Winding rural ghat ascent with sharp curves, sustained gradients, "
            "and foothill settlement transitions near Kallar and Burliar."
        ),
        "start": [11.3005, 76.9380],  # Mettupalayam outer
        "end": [11.3445, 76.8095],    # Coonoor approach
        "bbox_pad_deg": 0.012,
        "length_target_km": 22.0,
    },
    {
        "id": "pollachi_aliyar_sh15",
        "name": "Pollachi – Aliyar – Monkey Falls Foothill (SH-15 / Valparai Rd)",
        "region": "Coimbatore District, Tamil Nadu",
        "road_type": "Rural State Highway & Foothill Approach",
        "description": (
            "Rural two-lane corridor transitioning from agricultural plains and village "
            "settlements (Aliyar) into curved foothills."
        ),
        "start": [10.5620, 77.0110],  # South of Pollachi towards Aliyar
        "end": [10.4640, 76.9685],    # Aliyar / Monkey Falls foothill stretch
        "bbox_pad_deg": 0.012,
        "length_target_km": 15.0,
    },
    {
        "id": "ecr_mahabalipuram_kalpakkam",
        "name": "Mahabalipuram – Kalpakkam Coastal Rural Stretch (ECR)",
        "region": "Chengalpattu District, Tamil Nadu (near Chennai)",
        "road_type": "Rural Coastal Highway",
        "description": (
            "Coastal rural highway near IIT Madras featuring high-speed straights, "
            "village settlement entries, unchannelised junctions, and coastal weather exposure."
        ),
        "start": [12.6208, 80.1920],  # Mamallapuram / Mahabalipuram
        "end": [12.5220, 80.1550],    # Kalpakkam / Sadras corridor
        "bbox_pad_deg": 0.012,
        "length_target_km": 13.0,
    },
]
