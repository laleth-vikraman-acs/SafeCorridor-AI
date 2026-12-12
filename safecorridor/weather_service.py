"""Open-Meteo weather and solar context service with graceful fallback and scenario modes."""

from __future__ import annotations

import time
from datetime import datetime, timezone, timedelta
from typing import Any

import requests

# Simple in-memory cache keyed by rounded (lat, lon)
_WEATHER_CACHE: dict[tuple[float, float], tuple[float, dict[str, Any]]] = {}
_CACHE_TTL_SEC = 300.0

WMO_WEATHER_LABELS = {
    0: "Clear sky",
    1: "Mainly clear",
    2: "Partly cloudy",
    3: "Overcast",
    45: "Fog",
    48: "Depositing rime fog",
    51: "Light drizzle",
    53: "Moderate drizzle",
    55: "Dense drizzle",
    61: "Slight rain",
    63: "Moderate rain",
    65: "Heavy rain",
    80: "Slight rain showers",
    81: "Moderate rain showers",
    82: "Violent rain showers",
    95: "Thunderstorm",
}

SCENARIO_DEFINITIONS = {
    "live": {
        "label": "Live Open-Meteo Feed",
        "description": "Real-time gridded weather and sunrise/sunset context from Open-Meteo.",
    },
    "clear_day": {
        "label": "Simulated: Dry Daylight",
        "description": "Baseline dry daylight conditions (no weather caution adjustments).",
    },
    "monsoon_rain": {
        "label": "Simulated: Monsoon Rainfall",
        "description": "Heavy rain scenario applying documented wet-road caution assumptions.",
    },
    "dense_fog": {
        "label": "Simulated: Dense Morning Fog",
        "description": "Low visibility (< 400 m) applying documented fog caution assumptions.",
    },
    "night_clear": {
        "label": "Simulated: Unlit Night-Time",
        "description": "Night-time visibility scenario applying documented night caution assumptions.",
    },
    "night_rain": {
        "label": "Simulated: Night-Time Rain",
        "description": "Combined night-time and rainfall scenario applying documented caution factors.",
    },
}


def _compute_is_night(sunrise_iso: str | None, sunset_iso: str | None, now_local: datetime | None = None) -> bool | None:
    """Determine astronomical night-time flag from Open-Meteo sunrise/sunset ISO timestamps."""
    if not sunrise_iso or not sunset_iso:
        return None
    try:
        sr = datetime.fromisoformat(sunrise_iso)
        ss = datetime.fromisoformat(sunset_iso)
        if now_local is None:
            ist = timezone(timedelta(hours=5, minutes=30))
            now_local = datetime.now(ist).replace(tzinfo=None)
        return not (sr <= now_local <= ss)
    except Exception:
        return None


def fetch_live_weather(lat: float, lon: float, timeout_sec: float = 6.0) -> dict[str, Any]:
    """Fetch current weather and sunrise/sunset from Open-Meteo with graceful fallback."""
    cache_key = (round(lat, 2), round(lon, 2))
    now_ts = time.time()
    if cache_key in _WEATHER_CACHE:
        cached_at, cached_payload = _WEATHER_CACHE[cache_key]
        if now_ts - cached_at < _CACHE_TTL_SEC:
            return dict(cached_payload)

    try:
        resp = requests.get(
            "https://api.open-meteo.com/v1/forecast",
            params={
                "latitude": round(lat, 4),
                "longitude": round(lon, 4),
                "current": "temperature_2m,precipitation,rain,weather_code,visibility,wind_speed_10m",
                "daily": "sunrise,sunset",
                "timezone": "Asia/Kolkata",
                "forecast_days": 1,
            },
            timeout=timeout_sec,
        )
        resp.raise_for_status()
        data = resp.json()
        current = data.get("current", {})
        daily = data.get("daily", {})

        rain_mm = float(current.get("rain", 0.0) or 0.0)
        precip_mm = float(current.get("precipitation", 0.0) or 0.0)
        vis_m = float(current.get("visibility", 10000.0) or 10000.0)
        wmo_code = int(current.get("weather_code", 0) or 0)
        temp_c = current.get("temperature_2m")
        wind_kmh = current.get("wind_speed_10m")

        sunrise = (daily.get("sunrise") or [None])[0]
        sunset = (daily.get("sunset") or [None])[0]
        is_night = _compute_is_night(sunrise, sunset)
        if is_night is None:
            ist = timezone(timedelta(hours=5, minutes=30))
            hr = datetime.now(ist).hour
            is_night = hr < 6 or hr >= 18

        is_wet = (rain_mm >= 0.2) or (precip_mm >= 0.2) or (wmo_code in {51, 53, 55, 61, 63, 65, 80, 81, 82, 95})
        is_fog = (vis_m < 1000.0) or (wmo_code in {45, 48})

        payload = {
            "mode": "live",
            "is_live": True,
            "is_simulated": False,
            "is_fallback": False,
            "source_label": "Open-Meteo Live Forecast API",
            "observed_at": current.get("time"),
            "temperature_c": round(float(temp_c), 1) if temp_c is not None else None,
            "rain_mm": round(max(rain_mm, precip_mm), 2),
            "visibility_m": round(vis_m, 0),
            "wind_speed_kmh": round(float(wind_kmh), 1) if wind_kmh is not None else None,
            "weather_code": wmo_code,
            "weather_summary": WMO_WEATHER_LABELS.get(wmo_code, f"WMO code {wmo_code}"),
            "sunrise": sunrise,
            "sunset": sunset,
            "flags": {
                "is_wet": bool(is_wet),
                "is_fog": bool(is_fog),
                "is_night": bool(is_night),
            },
            "note": "Gridded meteorological forecast; does not measure localized road-surface friction or street lighting.",
        }
        _WEATHER_CACHE[cache_key] = (now_ts, payload)
        return dict(payload)
    except Exception as exc:
        ist = timezone(timedelta(hours=5, minutes=30))
        now_ist = datetime.now(ist)
        is_night_est = now_ist.hour < 6 or now_ist.hour >= 18
        return {
            "mode": "fallback",
            "is_live": False,
            "is_simulated": False,
            "is_fallback": True,
            "source_label": "Offline Fallback Reference (Open-Meteo unavailable)",
            "observed_at": now_ist.strftime("%Y-%m-%dT%H:%M"),
            "temperature_c": None,
            "rain_mm": 0.0,
            "visibility_m": None,
            "wind_speed_kmh": None,
            "weather_code": None,
            "weather_summary": "Live weather feed unreachable — baseline dry assumption",
            "sunrise": None,
            "sunset": None,
            "flags": {
                "is_wet": False,
                "is_fog": False,
                "is_night": bool(is_night_est),
            },
            "note": f"Open-Meteo API unavailable ({type(exc).__name__}); using conservative astronomical time estimate only.",
        }


def get_condition_context(lat: float, lon: float, scenario: str = "live") -> dict[str, Any]:
    """Return either live Open-Meteo conditions or an explicitly labeled simulated scenario."""
    scenario = (scenario or "live").strip().lower()
    if scenario == "live":
        return fetch_live_weather(lat, lon)

    presets = {
        "clear_day": {
            "weather_summary": "Simulated dry daylight",
            "temperature_c": 29.0,
            "rain_mm": 0.0,
            "visibility_m": 15000.0,
            "wind_speed_kmh": 8.0,
            "flags": {"is_wet": False, "is_fog": False, "is_night": False},
        },
        "monsoon_rain": {
            "weather_summary": "Simulated heavy monsoon rain",
            "temperature_c": 23.0,
            "rain_mm": 8.5,
            "visibility_m": 2500.0,
            "wind_speed_kmh": 22.0,
            "flags": {"is_wet": True, "is_fog": False, "is_night": False},
        },
        "dense_fog": {
            "weather_summary": "Simulated dense morning fog",
            "temperature_c": 16.0,
            "rain_mm": 0.0,
            "visibility_m": 320.0,
            "wind_speed_kmh": 4.0,
            "flags": {"is_wet": False, "is_fog": True, "is_night": False},
        },
        "night_clear": {
            "weather_summary": "Simulated unlit night-time",
            "temperature_c": 21.0,
            "rain_mm": 0.0,
            "visibility_m": 10000.0,
            "wind_speed_kmh": 6.0,
            "flags": {"is_wet": False, "is_fog": False, "is_night": True},
        },
        "night_rain": {
            "weather_summary": "Simulated night-time rainfall",
            "temperature_c": 20.0,
            "rain_mm": 6.2,
            "visibility_m": 1800.0,
            "wind_speed_kmh": 19.0,
            "flags": {"is_wet": True, "is_fog": False, "is_night": True},
        },
    }

    preset = presets.get(scenario, presets["clear_day"])
    defn = SCENARIO_DEFINITIONS.get(scenario, SCENARIO_DEFINITIONS["clear_day"])
    return {
        "mode": scenario,
        "is_live": False,
        "is_simulated": True,
        "is_fallback": False,
        "source_label": defn["label"],
        "observed_at": "Simulated Scenario",
        "temperature_c": preset["temperature_c"],
        "rain_mm": preset["rain_mm"],
        "visibility_m": preset["visibility_m"],
        "wind_speed_kmh": preset["wind_speed_kmh"],
        "weather_code": None,
        "weather_summary": preset["weather_summary"],
        "sunrise": None,
        "sunset": None,
        "flags": dict(preset["flags"]),
        "note": defn["description"] + " (Demo scenario using documented caution assumptions.)",
    }
