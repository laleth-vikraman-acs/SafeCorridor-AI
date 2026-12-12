"""Modular multilingual translation, language detection, and speech normalization pipeline."""

from __future__ import annotations

import hashlib
import json
import re
import threading
import time
from typing import Any

from google import genai
from google.genai import errors as genai_errors
from google.genai import types as genai_types

from safecorridor.chatbot_service import (
    _gemini_candidate_models,
    _sanitize_error_text,
    resolve_llm_config,
)
from safecorridor.language_registry import (
    describe_backend_voice_support,
    get_language,
)
from safecorridor.speech_normalizer import (
    indic_digits_to_ascii,
    normalize_for_speech,
    strip_markdown_for_tts,
)

CACHE_TTL_SEC = 7200.0
MAX_CACHE_ENTRIES = 400
MAX_LOCALIZE_CHARS = 6000

_CACHE_LOCK = threading.Lock()
_TRANSLATION_CACHE: dict[tuple[str, str, str], dict[str, Any]] = {}


class LocalizationError(Exception):
    """Typed, non-secret error raised when localization or translation fails."""

    def __init__(self, code: str, message: str, http_status: int = 502) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.http_status = http_status


def _cache_get(key: tuple[str, str, str]) -> dict[str, Any] | None:
    now_ts = time.time()
    with _CACHE_LOCK:
        entry = _TRANSLATION_CACHE.get(key)
        if not entry:
            return None
        if now_ts - entry["created_at"] > CACHE_TTL_SEC:
            _TRANSLATION_CACHE.pop(key, None)
            return None
        return dict(entry["payload"])


def _cache_put(key: tuple[str, str, str], payload: dict[str, Any]) -> None:
    now_ts = time.time()
    with _CACHE_LOCK:
        if len(_TRANSLATION_CACHE) >= MAX_CACHE_ENTRIES:
            oldest = sorted(_TRANSLATION_CACHE.items(), key=lambda kv: kv[1]["created_at"])
            for k, _ in oldest[: len(_TRANSLATION_CACHE) - MAX_CACHE_ENTRIES + 20]:
                _TRANSLATION_CACHE.pop(k, None)
        _TRANSLATION_CACHE[key] = {"created_at": now_ts, "payload": dict(payload)}


def clear_translation_cache_for_session(session_id: str | None) -> None:
    if not session_id:
        return
    with _CACHE_LOCK:
        keys = [k for k in _TRANSLATION_CACHE if k[0] == session_id]
        for k in keys:
            _TRANSLATION_CACHE.pop(k, None)


def detect_language(text: str) -> dict[str, Any]:
    """Detect language code from input text using Unicode script analysis + optional Gemini disambiguation."""
    sample = (text or "").strip()
    if not sample:
        return {"code": "en", "locale": "en-IN", "english_name": "English", "method": "default"}

    script_checks = [
        (r"[\u0B80-\u0BFF]", "ta"),
        (r"[\u0D00-\u0D7F]", "ml"),
        (r"[\u0C00-\u0C7F]", "te"),
        (r"[\u0C80-\u0CFF]", "kn"),
        (r"[\u0A80-\u0AFF]", "gu"),
        (r"[\u0B00-\u0B7F]", "or"),
        (r"[\u0A00-\u0A7F]", "pa"),
        (r"[\uABC0-\uABFF]", "mni"),
        (r"[\u1C50-\u1C7F]", "sat"),
    ]
    for pattern, code in script_checks:
        if re.search(pattern, sample):
            lang = get_language(code)
            assert lang is not None
            return {
                "code": lang["code"],
                "locale": lang["locale"],
                "english_name": lang["english_name"],
                "native_name": lang["native_name"],
                "method": "unicode_script",
            }

    ambiguous_family = None
    if re.search(r"[\u0900-\u097F]", sample):
        ambiguous_family = ("Devanagari", "hi")
    elif re.search(r"[\u0980-\u09FF]", sample):
        ambiguous_family = ("Bengali-Assamese", "bn")
    elif re.search(r"[\u0600-\u06FF]", sample):
        ambiguous_family = ("Perso-Arabic", "ur")

    if ambiguous_family is not None:
        family_name, default_code = ambiguous_family
        cfg = resolve_llm_config()
        if cfg["configured"] and cfg["provider"] == "gemini":
            try:
                client = genai.Client(
                    api_key=cfg["api_key"],
                    http_options=genai_types.HttpOptions(timeout=10000),
                )
                prompt = (
                    f"Identify the ISO language code of this {family_name} text from: "
                    "hi, mr, ne, sa, kok, brx, doi, mai, bn, as, mni, ur, ks, sd. "
                    "Reply with ONLY the short lowercase code.\n\nText: "
                    + sample[:300]
                )
                resp = client.models.generate_content(
                    model=_gemini_candidate_models(cfg["model"])[0],
                    contents=prompt,
                )
                code_guess = re.sub(r"[^a-z]", "", (resp.text or "").strip().lower())
                lang = get_language(code_guess)
                if lang:
                    return {
                        "code": lang["code"],
                        "locale": lang["locale"],
                        "english_name": lang["english_name"],
                        "native_name": lang["native_name"],
                        "method": "gemini_disambiguation",
                    }
            except Exception:
                pass
        lang = get_language(default_code)
        assert lang is not None
        return {
            "code": lang["code"],
            "locale": lang["locale"],
            "english_name": lang["english_name"],
            "native_name": lang["native_name"],
            "method": "script_default",
        }

    lang = get_language("en")
    assert lang is not None
    return {
        "code": "en",
        "locale": "en-IN",
        "english_name": "English",
        "native_name": lang["native_name"],
        "method": "latin_default",
    }


def _contains_non_latin_indic_script(text: str) -> bool:
    return bool(re.search(r"[\u0600-\u06FF\u0900-\u0DFF\u1C50-\u1C7F\uABC0-\uABFF]", text or ""))


def _extract_numeric_tokens(text: str) -> list[str]:
    ascii_text = indic_digits_to_ascii(text)
    return re.findall(r"-?\d+(?:\.\d+)?", ascii_text)


def _translate_via_gemini(source_text: str, lang: dict[str, Any]) -> str:
    cfg = resolve_llm_config()
    if not cfg["configured"] or cfg["provider"] != "gemini":
        raise LocalizationError(
            "translation_unavailable",
            "Gemini API key is not configured for backend translation. Add GEMINI_API_KEY in `.env`.",
            http_status=503,
        )

    try:
        client = genai.Client(
            api_key=cfg["api_key"],
            http_options=genai_types.HttpOptions(timeout=25000),
        )
    except Exception as exc:
        raise LocalizationError(
            "translation_network_error",
            f"Unable to initialize translation client ({_sanitize_error_text(type(exc).__name__)}).",
            http_status=502,
        ) from exc

    system_prompt = (
        f"You are an expert Indian road-safety translator for {lang['english_name']} "
        f"({lang['native_name']}, locale {lang['locale']}, script {lang['script']}).\n\n"
        "TASK:\n"
        f"Translate the SafeCorridor AI assistant response into natural, conversational {lang['english_name']} "
        f"using proper native script ({lang['script']}).\n\n"
        "STRICT RULES:\n"
        "- NEVER use literal word-for-word robotic translation; phrase it naturally as a helpful Indian road-safety advisor.\n"
        "- CRITICAL NUMERIC FIDELITY: Keep ALL numbers, decimals, negative signs, percentages, ratios, speeds, distances, curve radii, coordinates, dates/times, and Segment IDs verbatim in standard ASCII digits (`0-9`) without rounding, changing, or spelling numbers out in words (e.g., keep `SEG-142`, `88.6/100`, `-5.5%`, `39.1 m`, `44.38 km`, `20 km/h`, `11.0168, 76.9558`, `2026-12-12 09:30` with exact digits).\n"
        "- Preserve safety boundaries accurately: heuristic risk index is NOT crash probability; advisory speed is NOT a certified safe speed; never exceed posted speed limits; clearly distinguish simulated weather from live observations.\n"
        "- Handle mixed-language technical terms naturally when an English acronym (e.g., OSM, SRTM, SEG-142, km/h) is clearest.\n"
        "- Remove markdown formatting (`**`, `#`, tables) and return clean prose sentences.\n"
        "- Return ONLY valid JSON with a single key `translated_text`."
    )

    gen_config = genai_types.GenerateContentConfig(
        system_instruction=system_prompt,
        temperature=0.1,
        max_output_tokens=1600,
        response_mime_type="application/json",
    )

    last_err: LocalizationError | None = None
    for model_name in _gemini_candidate_models(cfg["model"]):
        for attempt in range(2):
            try:
                resp = client.models.generate_content(
                    model=model_name,
                    contents=source_text,
                    config=gen_config,
                )
                raw = (resp.text or "").strip()
                parsed = json.loads(raw)
                translated = str(parsed.get("translated_text", "")).strip()
                if not translated:
                    raise LocalizationError(
                        "empty_translation",
                        f"Translation provider returned empty output for {lang['english_name']}.",
                        http_status=502,
                    )
                # Ensure ASCII digits are preserved uniformly if Gemini emitted regional numerals
                translated_ascii_digits = indic_digits_to_ascii(translated)
                source_nums = set(_extract_numeric_tokens(source_text))
                target_nums = set(_extract_numeric_tokens(translated_ascii_digits))
                if source_nums and not source_nums.issubset(target_nums) and attempt == 0:
                    last_err = LocalizationError(
                        "numeric_mismatch",
                        f"Translation altered numeric values for {lang['english_name']}. Retrying.",
                        http_status=502,
                    )
                    continue
                return translated_ascii_digits
            except LocalizationError:
                raise
            except json.JSONDecodeError:
                last_err = LocalizationError(
                    "invalid_translation_format",
                    f"Could not parse structured {lang['english_name']} translation response. Please retry.",
                    http_status=502,
                )
                break
            except genai_errors.APIError as exc:
                status = getattr(exc, "code", None) or 502
                if status in {401, 403}:
                    raise LocalizationError(
                        "invalid_api_key",
                        "Gemini API key rejected during translation.",
                        http_status=502,
                    ) from exc
                if status == 429:
                    last_err = LocalizationError(
                        "rate_limited",
                        "Translation rate limit or quota exceeded (HTTP 429). Please wait and retry.",
                        http_status=429,
                    )
                    if attempt == 1:
                        raise last_err from exc
                elif status in {404, 503}:
                    last_err = LocalizationError(
                        "model_unavailable",
                        f"Translation model unavailable (HTTP {status}).",
                        http_status=502,
                    )
                    break
                else:
                    raise LocalizationError(
                        "translation_error",
                        f"Translation failed (HTTP {status}).",
                        http_status=502,
                    ) from exc
            except Exception as exc:
                last_err = LocalizationError(
                    "translation_network_error",
                    f"Translation failed ({_sanitize_error_text(type(exc).__name__)}).",
                    http_status=502,
                )
                if attempt == 1:
                    raise last_err from exc
            time.sleep(0.5 * (attempt + 1))

    if last_err is not None:
        raise last_err
    raise LocalizationError("translation_failed", "Translation failed.", http_status=502)


def localize_response(
    source_text: str,
    target_language: str,
    session_id: str | None = None,
) -> dict[str, Any]:
    """Run the full localization pipeline: translate -> speech normalize -> cache."""
    cleaned = (source_text or "").strip()
    if not cleaned:
        raise LocalizationError("empty_text", "No text provided to localize.", http_status=400)
    if len(cleaned) > MAX_LOCALIZE_CHARS:
        cleaned = cleaned[:MAX_LOCALIZE_CHARS]

    lang = get_language(target_language)
    if lang is None:
        raise LocalizationError(
            "unsupported_language",
            f"Unsupported language '{target_language}'. Please choose a supported language from the list.",
            http_status=400,
        )

    sess_key = (session_id or "global").strip() or "global"
    text_hash = hashlib.sha256(cleaned.encode("utf-8")).hexdigest()[:24]
    cache_key = (sess_key, lang["code"], text_hash)

    cached = _cache_get(cache_key)
    if cached is not None:
        cached["cache_hit"] = True
        return cached

    if lang["code"] == "en" and not _contains_non_latin_indic_script(cleaned):
        display_text = strip_markdown_for_tts(cleaned)
        spoken_text = normalize_for_speech(cleaned, "en")
    else:
        display_text = _translate_via_gemini(cleaned, lang)
        # Deterministically apply locale-aware unit/decimal/negative/ratio/ID expansion from verified digits
        spoken_text = normalize_for_speech(display_text, lang["code"])

    payload = {
        "target_language": lang["code"],
        "locale": lang["locale"],
        "native_name": lang["native_name"],
        "english_name": lang["english_name"],
        "script": lang["script"],
        "direction": lang["direction"],
        "translated_text": display_text,
        "spoken_text": spoken_text,
        "cache_hit": False,
        "voice_support": describe_backend_voice_support(lang),
    }
    _cache_put(cache_key, payload)
    return payload
