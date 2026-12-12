"""Verify live Gemini API configuration and multi-turn conversation against SafeCorridor AI.

Usage (after creating e:\\SafeCorridorAI\\.env with GEMINI_API_KEY=...):
    python scripts/verify_gemini_chat.py
"""

from __future__ import annotations

import os
import sys
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent.parent
if str(ROOT_DIR) not in sys.path:
    sys.path.insert(0, str(ROOT_DIR))

from app import app


def main() -> None:
    client = app.test_client()
    status = client.get("/api/chat/status").get_json()
    print("Chat Status:", status)
    if not status.get("configured"):
        print("\n[BLOCKED] No API key configured. Create e:\\SafeCorridorAI\\.env with:")
        print("  GEMINI_API_KEY=your_gemini_api_key_here")
        print("  SAFECORRIDOR_GEMINI_MODEL=gemini-3.8-flash")
        sys.exit(1)

    r1 = client.post(
        "/api/chat",
        json={
            "message": "Why is this segment ranked high and what drives its advisory speed?",
            "corridor_id": "mettupalayam_coonoor_nh181",
            "scenario": "monsoon_rain",
            "segment_id": "SEG-142",
        },
    )
    print("\nTurn 1 HTTP:", r1.status_code)
    j1 = r1.get_json()
    if r1.status_code != 200:
        print("Error:", j1)
        sys.exit(1)
    print("Turn 1 Reply:\n", j1["reply"])

    r2 = client.post(
        "/api/chat",
        json={
            "message": "How would dense fog instead of rain affect it? Answer in 2 concise sentences.",
            "corridor_id": "mettupalayam_coonoor_nh181",
            "scenario": "dense_fog",
            "segment_id": "SEG-142",
            "session_id": j1["session_id"],
        },
    )
    print("\nTurn 2 (Follow-up) HTTP:", r2.status_code)
    j2 = r2.get_json()
    if r2.status_code != 200:
        print("Error:", j2)
        sys.exit(1)
    print("Turn 2 Reply:\n", j2["reply"])


if __name__ == "__main__":
    main()
