"""Flask application serving SafeCorridor AI REST API and interactive dashboard."""

from __future__ import annotations

import math
import re
import time
from pathlib import Path
from typing import Any

import requests
from dotenv import load_dotenv
from flask import Flask, Response, jsonify, render_template, request, stream_with_context

load_dotenv(dotenv_path=Path(__file__).resolve().parent / ".env", override=False)

from safecorridor.chatbot_service import (
    ChatbotServiceError,
    answer_corridor_question,
    clear_session_messages,
    get_chat_status,
    reset_session,
    stream_corridor_chat,
)
from safecorridor.config import DESIGN_ASSUMPTIONS, RISK_WEIGHTS
from safecorridor.corridor_store import (
    delete_custom_corridor,
    extract_and_save_custom_corridor,
    list_corridors,
    load_corridor,
)
from safecorridor.feature_extractor import extract_corridor_features
from safecorridor.geo_pipeline import MAX_CORRIDOR_STRAIGHT_KM, haversine_km
from safecorridor.geocoding_service import (
    GeocodingError,
    reverse_geocode,
    search_locations,
)
from safecorridor.language_registry import list_languages_with_capabilities
from safecorridor.localization_service import (
    LocalizationError,
    clear_translation_cache_for_session,
    detect_language,
    localize_response,
)
from safecorridor.risk_engine import evaluate_corridor
from safecorridor.tts_service import TTSServiceError, synthesize_speech
from safecorridor.weather_service import SCENARIO_DEFINITIONS, get_condition_context

app = Flask(__name__)
app.config["TEMPLATES_AUTO_RELOAD"] = True
app.config["SEND_FILE_MAX_AGE_DEFAULT"] = 0


def _evaluate_corridor_payload(corridor_data: dict[str, Any], scenario: str) -> dict[str, Any]:
    features = extract_corridor_features(corridor_data)
    center = corridor_data.get("summary", {}).get("center", [11.3, 76.9])
    weather_ctx = get_condition_context(center[0], center[1], scenario=scenario)
    return evaluate_corridor(corridor_data, features, weather_ctx)


@app.route("/")
def index() -> str:
    return render_template("index.html")


@app.route("/api/health")
def health() -> Any:
    return jsonify({"status": "ok", "service": "SafeCorridor AI"})


@app.route("/api/corridors")
def api_list_corridors() -> Any:
    return jsonify(
        {
            "corridors": list_corridors(),
            "scenarios": SCENARIO_DEFINITIONS,
            "published_weights": RISK_WEIGHTS,
            "design_assumptions": DESIGN_ASSUMPTIONS,
        }
    )


@app.route("/api/corridors/<corridor_id>")
def api_get_corridor(corridor_id: str) -> Any:
    scenario = request.args.get("scenario", "live")
    force_refresh = request.args.get("refresh", "0") == "1"
    try:
        corridor_data = load_corridor(corridor_id, force_refresh=force_refresh)
    except KeyError:
        return jsonify({"error": f"Corridor '{corridor_id}' not found."}), 404
    except Exception as exc:
        return jsonify({"error": f"Failed to load corridor '{corridor_id}': {exc}"}), 502

    evaluated = _evaluate_corridor_payload(corridor_data, scenario=scenario)
    return jsonify(evaluated)


@app.route("/api/corridors/<corridor_id>", methods=["DELETE"])
def api_delete_corridor(corridor_id: str) -> Any:
    try:
        result = delete_custom_corridor(corridor_id)
    except PermissionError as exc:
        return jsonify({"error": str(exc)}), 403
    except KeyError as exc:
        return jsonify({"error": str(exc)}), 404
    except ValueError as exc:
        return jsonify({"error": str(exc)}), 400
    return jsonify(result), 200


def _load_evaluated_chat_corridor(corridor_id: Any, scenario: str) -> dict[str, Any] | None:
    if not corridor_id:
        return None
    try:
        corridor_data = load_corridor(str(corridor_id))
        return _evaluate_corridor_payload(corridor_data, scenario=scenario)
    except Exception:
        return None


@app.route("/api/chat/status", methods=["GET"])
def api_chat_status() -> Any:
    return jsonify(get_chat_status())


@app.route("/api/chat/reset", methods=["POST"])
def api_chat_reset() -> Any:
    body = request.get_json(silent=True) or {}
    mode = str(body.get("mode", "new")).lower()
    clear_translation_cache_for_session(body.get("session_id"))
    if mode == "clear":
        sid = clear_session_messages(body.get("session_id"))
        return jsonify({"session_id": sid, "cleared": True, "reset": False})
    new_session_id = reset_session(body.get("session_id"))
    return jsonify({"session_id": new_session_id, "reset": True, "cleared": True})


@app.route("/api/chat", methods=["POST"])
def api_chat() -> Any:
    body = request.get_json(silent=True) or {}
    message = str(body.get("message", ""))
    corridor_id = body.get("corridor_id")
    scenario = str(body.get("scenario", "live"))
    segment_id = body.get("segment_id")
    session_id = body.get("session_id")
    regenerate = bool(body.get("regenerate", False))

    evaluated = _load_evaluated_chat_corridor(corridor_id, scenario)

    try:
        response = answer_corridor_question(
            question=message,
            corridor_data=evaluated,
            selected_segment_id=str(segment_id) if segment_id else None,
            session_id=str(session_id) if session_id else None,
            regenerate=regenerate,
        )
    except ChatbotServiceError as exc:
        return jsonify({"code": exc.code, "error": exc.message, "retryable": exc.retryable}), exc.http_status

    return jsonify(response)


@app.route("/api/chat/stream", methods=["POST"])
def api_chat_stream() -> Any:
    body = request.get_json(silent=True) or {}
    message = str(body.get("message", ""))
    corridor_id = body.get("corridor_id")
    scenario = str(body.get("scenario", "live"))
    segment_id = body.get("segment_id")
    session_id = body.get("session_id")
    regenerate = bool(body.get("regenerate", False))

    evaluated = _load_evaluated_chat_corridor(corridor_id, scenario)

    generator = stream_corridor_chat(
        question=message,
        corridor_data=evaluated,
        selected_segment_id=str(segment_id) if segment_id else None,
        session_id=str(session_id) if session_id else None,
        regenerate=regenerate,
    )
    return Response(
        stream_with_context(generator),
        mimetype="application/x-ndjson",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


@app.route("/api/voice/languages", methods=["GET"])
def api_voice_languages() -> Any:
    return jsonify({"languages": list_languages_with_capabilities()})


@app.route("/api/voice/detect", methods=["POST"])
def api_voice_detect() -> Any:
    body = request.get_json(silent=True) or {}
    text = str(body.get("text", ""))
    return jsonify(detect_language(text))


@app.route("/api/voice/localize", methods=["POST"])
def api_voice_localize() -> Any:
    body = request.get_json(silent=True) or {}
    text = str(body.get("text", ""))
    target_language = str(body.get("target_language", "en"))
    session_id = body.get("session_id")
    try:
        result = localize_response(
            source_text=text,
            target_language=target_language,
            session_id=str(session_id) if session_id else None,
        )
    except LocalizationError as exc:
        return jsonify({"code": exc.code, "error": exc.message}), exc.http_status
    return jsonify(result)


@app.route("/api/voice/synthesize", methods=["POST"])
def api_voice_synthesize() -> Any:
    body = request.get_json(silent=True) or {}
    text = str(body.get("text", ""))
    language = str(body.get("language", "en"))
    voice_id = body.get("voice_id")
    try:
        rate = float(body.get("rate", 1.0))
    except (TypeError, ValueError):
        rate = 1.0

    try:
        result = synthesize_speech(
            text=text,
            language_code=language,
            voice_id=str(voice_id) if voice_id else None,
            rate=rate,
        )
    except TTSServiceError as exc:
        return (
            jsonify({"code": exc.code, "error": exc.message, **exc.extra}),
            exc.http_status,
        )

    return Response(
        result["audio_bytes"],
        mimetype=result["mime_type"],
        headers={
            "X-TTS-Engine": result["engine"],
            "X-TTS-Voice": result["voice_id"],
            "X-TTS-Cache-Hit": "1" if result["cache_hit"] else "0",
            "Cache-Control": "no-store",
        },
    )


@app.route("/api/geocode/search", methods=["GET"])
def api_geocode_search() -> Any:
    query = request.args.get("q", "")
    try:
        limit = int(request.args.get("limit", 10))
    except (TypeError, ValueError):
        limit = 10
    try:
        payload = search_locations(query=query, limit=limit)
        return jsonify(payload)
    except GeocodingError as exc:
        resp_body: dict[str, Any] = {"code": exc.code, "error": exc.message}
        if exc.retry_after_sec is not None:
            resp_body["retry_after_sec"] = exc.retry_after_sec
        return jsonify(resp_body), exc.http_status


@app.route("/api/geocode/reverse", methods=["GET"])
def api_geocode_reverse() -> Any:
    lat_raw = request.args.get("lat")
    lon_raw = request.args.get("lon")
    try:
        payload = reverse_geocode(lat=lat_raw, lon=lon_raw)  # type: ignore[arg-type]
        return jsonify(payload)
    except GeocodingError as exc:
        resp_body = {"code": exc.code, "error": exc.message}
        if exc.retry_after_sec is not None:
            resp_body["retry_after_sec"] = exc.retry_after_sec
        return jsonify(resp_body), exc.http_status


@app.route("/api/corridors/extract", methods=["POST"])
def api_extract_custom_corridor() -> Any:
    body = request.get_json(silent=True) or {}
    try:
        name = str(body.get("name", "")).strip() or "Custom Rural Corridor"
        region = str(body.get("region", "")).strip() or "Custom OpenStreetMap Extract"
        start_lat = float(body["start_lat"])
        start_lon = float(body["start_lon"])
        end_lat = float(body["end_lat"])
        end_lon = float(body["end_lon"])
        scenario = str(body.get("scenario", "live"))
    except (KeyError, TypeError, ValueError):
        return (
            jsonify(
                {
                    "error": "Provide valid numeric start_lat, start_lon, end_lat, and end_lon coordinates."
                }
            ),
            400,
        )

    if (
        not all(math.isfinite(v) for v in (start_lat, start_lon, end_lat, end_lon))
        or not (-90.0 <= start_lat <= 90.0 and -90.0 <= end_lat <= 90.0)
        or not (-180.0 <= start_lon <= 180.0 and -180.0 <= end_lon <= 180.0)
    ):
        return (
            jsonify(
                {
                    "error": "Coordinates must be valid latitudes (-90 to 90) and longitudes (-180 to 180)."
                }
            ),
            400,
        )

    dist_km = haversine_km(start_lat, start_lon, end_lat, end_lon)
    if dist_km < 0.05:
        return (
            jsonify(
                {
                    "error": "Start and end locations are too close. Choose endpoints at least 0.1 km apart."
                }
            ),
            400,
        )

    if dist_km > MAX_CORRIDOR_STRAIGHT_KM:
        return (
            jsonify(
                {
                    "error": (
                        f"Maximum supported corridor distance is {int(MAX_CORRIDOR_STRAIGHT_KM)} km "
                        f"(selected straight-line span is {dist_km:.1f} km)."
                    )
                }
            ),
            400,
        )

    slug = re.sub(r"[^a-z0-9]+", "_", name.lower()).strip("_")[:32] or "custom"
    cid = f"custom_{slug}_{int(time.time())}"

    try:
        corridor_data = extract_and_save_custom_corridor(
            corridor_id=cid,
            name=name,
            start_lat=start_lat,
            start_lon=start_lon,
            end_lat=end_lat,
            end_lon=end_lon,
            region=region,
        )
    except (requests.Timeout, TimeoutError) as exc:
        return (
            jsonify(
                {
                    "error": (
                        "OpenStreetMap extraction timed out for this corridor. "
                        "Please retry or try a slightly shorter span."
                    ),
                    "detail": str(exc),
                }
            ),
            504,
        )
    except Exception as exc:
        return jsonify({"error": f"Live OSMnx extraction failed: {exc}"}), 502

    evaluated = _evaluate_corridor_payload(corridor_data, scenario=scenario)
    return jsonify(evaluated)


if __name__ == "__main__":
    app.run(host="127.0.0.1", port=5000, debug=True)
