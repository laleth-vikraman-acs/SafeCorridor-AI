"""Build and cache pre-extracted OpenStreetMap demonstration corridors.

Run from the project root:
    python scripts/build_demo_corridors.py
"""

from __future__ import annotations

import sys
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent.parent
if str(ROOT_DIR) not in sys.path:
    sys.path.insert(0, str(ROOT_DIR))

from safecorridor.config import DEMO_CORRIDORS
from safecorridor.corridor_store import load_corridor


def main() -> None:
    print("Building pre-extracted OpenStreetMap demonstration corridors...")
    for cfg in DEMO_CORRIDORS:
        cid = cfg["id"]
        print(f"-> Extracting {cid} ({cfg['name']})...")
        data = load_corridor(cid, force_refresh=True)
        summary = data["summary"]
        prov = data["data_provenance"]
        print(
            f"   OK: {summary['total_length_km']} km | "
            f"{summary['segment_count']} segments | "
            f"{summary['junction_count']} junctions | "
            f"{summary['settlement_count']} settlements | "
            f"elevation={prov['elevation_source']}"
        )
    print("All demonstration corridors cached in data/corridors/.")


if __name__ == "__main__":
    main()
