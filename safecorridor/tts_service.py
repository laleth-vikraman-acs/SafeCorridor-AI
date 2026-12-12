"""Backend multilingual Text-to-Speech synthesis using edge-tts (neural) and gTTS.

Strictly refuses to synthesize a language with an unrelated voice (e.g., never
plays English or Hindi audio for Odia or Assamese).
"""

from __future__ import annotations

import asyncio
import hashlib
import io
import threading
import time
from typing import Any

import edge_tts
from gtts import gTTS

from safecorridor.language_registry import (
    describe_backend_voice_support,
    get_language,
)

MAX_TTS_CHARS = 3500
MAX_AUDIO_CACHE = 100
AUDIO_CACHE_TTL_SEC = 3600.0

_AUDIO_LOCK = threading.Lock()
_AUDIO_CACHE: dict[tuple[str, str, str, str], dict[str, Any]] = {}


class TTSServiceError(Exception):
    """Typed error for TTS synthesis failures or genuinely unsupported voices."""

    def __init__(
        self,
        code: str,
        message: str,
        http_status: int = 502,
        extra: dict[str, Any] | None = None,
    ) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.http_status = http_status
        self.extra = extra or {}


def _rate_float_to_edge_str(rate: float) -> str:
    pct = int(round((rate - 1.0) * 100))
    pct = max(-40, min(60, pct))
    return f"+{pct}%" if pct >= 0 else f"{pct}%"


async def _synthesize_edge_async(text: str, voice_id: str, rate_str: str) -> bytes:
    comm = edge_tts.Communicate(text=text, voice=voice_id, rate=rate_str)
    buf = bytearray()
    async for chunk in comm.stream():
        if chunk.get("type") == "audio":
            buf.extend(chunk["data"])
    return bytes(buf)


_EDGE_LOCK = threading.Lock()


def _synthesize_edge(text: str, voice_id: str, rate: float) -> bytes:
    rate_str = _rate_float_to_edge_str(rate)
    with _EDGE_LOCK:
        loop = asyncio.new_event_loop()
        try:
            return loop.run_until_complete(
                asyncio.wait_for(_synthesize_edge_async(text, voice_id, rate_str), timeout=26.0)
            )
        finally:
            try:
                loop.run_until_complete(loop.shutdown_asyncgens())
            except Exception:
                pass
            loop.close()


def _synthesize_gtts(text: str, gtts_code: str, rate: float) -> bytes:
    buf = io.BytesIO()
    slow = rate < 0.85
    tts = gTTS(text=text, lang=gtts_code, slow=slow)
    tts.write_to_fp(buf)
    return buf.getvalue()


def synthesize_speech(
    text: str,
    language_code: str,
    voice_id: str | None = None,
    rate: float = 1.0,
) -> dict[str, Any]:
    """Synthesize MP3 audio for `text` in `language_code` using a genuinely compatible voice."""
    cleaned = (text or "").strip()
    if not cleaned:
        raise TTSServiceError("empty_text", "No spoken text provided.", http_status=400)
    if len(cleaned) > MAX_TTS_CHARS:
        cleaned = cleaned[:MAX_TTS_CHARS]

    lang = get_language(language_code)
    if lang is None:
        raise TTSServiceError(
            "unsupported_language",
            f"Unsupported language '{language_code}'.",
            http_status=400,
        )

    support = describe_backend_voice_support(lang)
    if not support["backend_tts_supported"]:
        raise TTSServiceError(
            "voice_unavailable",
            support["availability_note"],
            http_status=422,
            extra={
                "language": lang["code"],
                "english_name": lang["english_name"],
                "native_name": lang["native_name"],
                "suggested_alternative_languages": ["hi", "en", "bn", "ta"],
            },
        )

    clamped_rate = max(0.7, min(1.5, float(rate or 1.0)))
    rate_key = f"{clamped_rate:.2f}"
    requested_voice = (voice_id or "").strip()

    edge_voices = lang.get("edge_voices") or []
    edge_ids = {v["id"] for v in edge_voices}
    gtts_code = lang.get("gtts_code")

    use_gtts_only = requested_voice == f"gtts:{gtts_code}" if gtts_code else False
    chosen_edge_id = None
    if not use_gtts_only and edge_voices:
        chosen_edge_id = requested_voice if requested_voice in edge_ids else edge_voices[0]["id"]

    cache_voice_key = (
        f"gtts:{gtts_code}" if use_gtts_only or not chosen_edge_id else chosen_edge_id
    )
    text_hash = hashlib.sha256(cleaned.encode("utf-8")).hexdigest()[:24]
    cache_key = (lang["code"], cache_voice_key, rate_key, text_hash)

    now_ts = time.time()
    with _AUDIO_LOCK:
        cached = _AUDIO_CACHE.get(cache_key)
        if cached and now_ts - cached["created_at"] < AUDIO_CACHE_TTL_SEC:
            return {
                "audio_bytes": cached["audio_bytes"],
                "mime_type": "audio/mpeg",
                "engine": cached["engine"],
                "voice_id": cached["voice_id"],
                "cache_hit": True,
            }

    audio_bytes = b""
    engine_used = ""
    voice_used = ""

    if chosen_edge_id:
        try:
            audio_bytes = _synthesize_edge(cleaned, chosen_edge_id, clamped_rate)
            engine_used = "edge_tts"
            voice_used = chosen_edge_id
        except Exception:
            audio_bytes = b""

    if not audio_bytes and gtts_code:
        try:
            audio_bytes = _synthesize_gtts(cleaned, gtts_code, clamped_rate)
            engine_used = "gtts"
            voice_used = f"gtts:{gtts_code}"
        except Exception as exc:
            raise TTSServiceError(
                "tts_synthesis_failed",
                f"Speech synthesis failed for {lang['english_name']}: {type(exc).__name__}",
                http_status=502,
            ) from exc

    if not audio_bytes:
        raise TTSServiceError(
            "tts_synthesis_failed",
            f"No audio bytes generated for {lang['english_name']}.",
            http_status=502,
        )

    with _AUDIO_LOCK:
        if len(_AUDIO_CACHE) >= MAX_AUDIO_CACHE:
            oldest = sorted(_AUDIO_CACHE.items(), key=lambda kv: kv[1]["created_at"])
            for k, _ in oldest[: len(_AUDIO_CACHE) - MAX_AUDIO_CACHE + 15]:
                _AUDIO_CACHE.pop(k, None)
        _AUDIO_CACHE[cache_key] = {
            "created_at": now_ts,
            "audio_bytes": audio_bytes,
            "engine": engine_used,
            "voice_id": voice_used,
        }

    return {
        "audio_bytes": audio_bytes,
        "mime_type": "audio/mpeg",
        "engine": engine_used,
        "voice_id": voice_used,
        "cache_hit": False,
    }
