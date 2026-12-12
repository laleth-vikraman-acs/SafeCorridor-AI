"""Extensible registry of English and Indian languages for SafeCorridor AI voice localization.

To add a new language, append a single entry to LANGUAGE_DEFINITIONS with its ISO 639
code, BCP-47 locale, native/English names, script metadata, and verified TTS voices.
"""

from __future__ import annotations

from typing import Any

LANGUAGE_DEFINITIONS: list[dict[str, Any]] = [
    {
        "code": "en",
        "locale": "en-IN",
        "native_name": "English (India)",
        "english_name": "English",
        "script": "Latin",
        "direction": "ltr",
        "bcp47_prefixes": ["en"],
        "edge_voices": [
            {"id": "en-IN-NeerjaExpressiveNeural", "label": "Neerja Expressive (en-IN, Female)", "gender": "Female"},
            {"id": "en-IN-PrabhatNeural", "label": "Prabhat (en-IN, Male)", "gender": "Male"},
            {"id": "en-US-JennyNeural", "label": "Jenny (en-US, Female)", "gender": "Female"},
        ],
        "gtts_code": "en",
    },
    {
        "code": "ta",
        "locale": "ta-IN",
        "native_name": "தமிழ்",
        "english_name": "Tamil",
        "script": "Tamil",
        "direction": "ltr",
        "bcp47_prefixes": ["ta"],
        "edge_voices": [
            {"id": "ta-IN-PallaviNeural", "label": "Pallavi (ta-IN, Female)", "gender": "Female"},
            {"id": "ta-IN-ValluvarNeural", "label": "Valluvar (ta-IN, Male)", "gender": "Male"},
        ],
        "gtts_code": "ta",
    },
    {
        "code": "ml",
        "locale": "ml-IN",
        "native_name": "മലയാളം",
        "english_name": "Malayalam",
        "script": "Malayalam",
        "direction": "ltr",
        "bcp47_prefixes": ["ml"],
        "edge_voices": [
            {"id": "ml-IN-SobhanaNeural", "label": "Sobhana (ml-IN, Female)", "gender": "Female"},
            {"id": "ml-IN-MidhunNeural", "label": "Midhun (ml-IN, Male)", "gender": "Male"},
        ],
        "gtts_code": "ml",
    },
    {
        "code": "hi",
        "locale": "hi-IN",
        "native_name": "हिन्दी",
        "english_name": "Hindi",
        "script": "Devanagari",
        "direction": "ltr",
        "bcp47_prefixes": ["hi"],
        "edge_voices": [
            {"id": "hi-IN-SwaraNeural", "label": "Swara (hi-IN, Female)", "gender": "Female"},
            {"id": "hi-IN-MadhurNeural", "label": "Madhur (hi-IN, Male)", "gender": "Male"},
        ],
        "gtts_code": "hi",
    },
    {
        "code": "te",
        "locale": "te-IN",
        "native_name": "తెలుగు",
        "english_name": "Telugu",
        "script": "Telugu",
        "direction": "ltr",
        "bcp47_prefixes": ["te"],
        "edge_voices": [
            {"id": "te-IN-ShrutiNeural", "label": "Shruti (te-IN, Female)", "gender": "Female"},
            {"id": "te-IN-MohanNeural", "label": "Mohan (te-IN, Male)", "gender": "Male"},
        ],
        "gtts_code": "te",
    },
    {
        "code": "gu",
        "locale": "gu-IN",
        "native_name": "ગુજરાતી",
        "english_name": "Gujarati",
        "script": "Gujarati",
        "direction": "ltr",
        "bcp47_prefixes": ["gu"],
        "edge_voices": [
            {"id": "gu-IN-DhwaniNeural", "label": "Dhwani (gu-IN, Female)", "gender": "Female"},
            {"id": "gu-IN-NiranjanNeural", "label": "Niranjan (gu-IN, Male)", "gender": "Male"},
        ],
        "gtts_code": "gu",
    },
    {
        "code": "or",
        "locale": "or-IN",
        "native_name": "ଓଡ଼ିଆ",
        "english_name": "Odia",
        "script": "Odia",
        "direction": "ltr",
        "bcp47_prefixes": ["or", "ory"],
        "edge_voices": [],
        "gtts_code": None,
    },
    {
        "code": "kn",
        "locale": "kn-IN",
        "native_name": "ಕನ್ನಡ",
        "english_name": "Kannada",
        "script": "Kannada",
        "direction": "ltr",
        "bcp47_prefixes": ["kn"],
        "edge_voices": [
            {"id": "kn-IN-SapnaNeural", "label": "Sapna (kn-IN, Female)", "gender": "Female"},
            {"id": "kn-IN-GaganNeural", "label": "Gagan (kn-IN, Male)", "gender": "Male"},
        ],
        "gtts_code": "kn",
    },
    {
        "code": "bn",
        "locale": "bn-IN",
        "native_name": "বাংলা",
        "english_name": "Bengali",
        "script": "Bengali",
        "direction": "ltr",
        "bcp47_prefixes": ["bn"],
        "edge_voices": [
            {"id": "bn-IN-TanishaaNeural", "label": "Tanishaa (bn-IN, Female)", "gender": "Female"},
            {"id": "bn-IN-BashkarNeural", "label": "Bashkar (bn-IN, Male)", "gender": "Male"},
        ],
        "gtts_code": "bn",
    },
    {
        "code": "mr",
        "locale": "mr-IN",
        "native_name": "मराठी",
        "english_name": "Marathi",
        "script": "Devanagari",
        "direction": "ltr",
        "bcp47_prefixes": ["mr"],
        "edge_voices": [
            {"id": "mr-IN-AarohiNeural", "label": "Aarohi (mr-IN, Female)", "gender": "Female"},
            {"id": "mr-IN-ManoharNeural", "label": "Manohar (mr-IN, Male)", "gender": "Male"},
        ],
        "gtts_code": "mr",
    },
    {
        "code": "pa",
        "locale": "pa-IN",
        "native_name": "ਪੰਜਾਬੀ",
        "english_name": "Punjabi",
        "script": "Gurmukhi",
        "direction": "ltr",
        "bcp47_prefixes": ["pa"],
        "edge_voices": [],
        "gtts_code": "pa",
    },
    {
        "code": "as",
        "locale": "as-IN",
        "native_name": "অসমীয়া",
        "english_name": "Assamese",
        "script": "Bengali-Assamese",
        "direction": "ltr",
        "bcp47_prefixes": ["as"],
        "edge_voices": [],
        "gtts_code": None,
    },
    {
        "code": "ur",
        "locale": "ur-IN",
        "native_name": "اردو",
        "english_name": "Urdu",
        "script": "Perso-Arabic",
        "direction": "rtl",
        "bcp47_prefixes": ["ur"],
        "edge_voices": [
            {"id": "ur-IN-GulNeural", "label": "Gul (ur-IN, Female)", "gender": "Female"},
            {"id": "ur-IN-SalmanNeural", "label": "Salman (ur-IN, Male)", "gender": "Male"},
        ],
        "gtts_code": "ur",
    },
    {
        "code": "sa",
        "locale": "sa-IN",
        "native_name": "संस्कृतम्",
        "english_name": "Sanskrit",
        "script": "Devanagari",
        "direction": "ltr",
        "bcp47_prefixes": ["sa"],
        "edge_voices": [],
        "gtts_code": None,
    },
    {
        "code": "kok",
        "locale": "kok-IN",
        "native_name": "कोंकणी",
        "english_name": "Konkani",
        "script": "Devanagari",
        "direction": "ltr",
        "bcp47_prefixes": ["kok"],
        "edge_voices": [],
        "gtts_code": None,
    },
    {
        "code": "ks",
        "locale": "ks-IN",
        "native_name": "کٲشُر / कॉशुर",
        "english_name": "Kashmiri",
        "script": "Perso-Arabic / Devanagari",
        "direction": "rtl",
        "bcp47_prefixes": ["ks"],
        "edge_voices": [],
        "gtts_code": None,
    },
    {
        "code": "ne",
        "locale": "ne-NP",
        "native_name": "नेपाली",
        "english_name": "Nepali",
        "script": "Devanagari",
        "direction": "ltr",
        "bcp47_prefixes": ["ne"],
        "edge_voices": [
            {"id": "ne-NP-HemkalaNeural", "label": "Hemkala (ne-NP, Female)", "gender": "Female"},
            {"id": "ne-NP-SagarNeural", "label": "Sagar (ne-NP, Male)", "gender": "Male"},
        ],
        "gtts_code": "ne",
    },
    {
        "code": "mni",
        "locale": "mni-IN",
        "native_name": "ꯃꯩꯇꯩꯂꯣꯟ / মৈতৈলোন্",
        "english_name": "Manipuri (Meitei)",
        "script": "Meitei Mayek / Bengali",
        "direction": "ltr",
        "bcp47_prefixes": ["mni"],
        "edge_voices": [],
        "gtts_code": None,
    },
    {
        "code": "brx",
        "locale": "brx-IN",
        "native_name": "बड़ो",
        "english_name": "Bodo",
        "script": "Devanagari",
        "direction": "ltr",
        "bcp47_prefixes": ["brx"],
        "edge_voices": [],
        "gtts_code": None,
    },
    {
        "code": "sat",
        "locale": "sat-IN",
        "native_name": "ᱥᱟᱱᱛᱟᱲᱤ",
        "english_name": "Santali",
        "script": "Ol Chiki",
        "direction": "ltr",
        "bcp47_prefixes": ["sat"],
        "edge_voices": [],
        "gtts_code": None,
    },
    {
        "code": "sd",
        "locale": "sd-IN",
        "native_name": "سنڌي / सिंधी",
        "english_name": "Sindhi",
        "script": "Perso-Arabic / Devanagari",
        "direction": "rtl",
        "bcp47_prefixes": ["sd"],
        "edge_voices": [],
        "gtts_code": None,
    },
    {
        "code": "doi",
        "locale": "doi-IN",
        "native_name": "डोगरी",
        "english_name": "Dogri",
        "script": "Devanagari",
        "direction": "ltr",
        "bcp47_prefixes": ["doi"],
        "edge_voices": [],
        "gtts_code": None,
    },
    {
        "code": "mai",
        "locale": "mai-IN",
        "native_name": "मैथिली",
        "english_name": "Maithili",
        "script": "Devanagari",
        "direction": "ltr",
        "bcp47_prefixes": ["mai"],
        "edge_voices": [],
        "gtts_code": None,
    },
]

LANGUAGES_BY_CODE: dict[str, dict[str, Any]] = {lang["code"]: lang for lang in LANGUAGE_DEFINITIONS}


def get_language(code_or_locale: str | None) -> dict[str, Any] | None:
    """Lookup a language definition by ISO code (e.g. 'ta') or locale (e.g. 'ta-IN')."""
    if not code_or_locale:
        return None
    norm = str(code_or_locale).strip().lower()
    if norm in LANGUAGES_BY_CODE:
        return LANGUAGES_BY_CODE[norm]
    base = norm.split("-", 1)[0].split("_", 1)[0]
    return LANGUAGES_BY_CODE.get(base)


def describe_backend_voice_support(lang: dict[str, Any]) -> dict[str, Any]:
    """Return honest backend voice support capabilities for a language."""
    edge_voices = lang.get("edge_voices") or []
    gtts_code = lang.get("gtts_code")
    if edge_voices:
        return {
            "backend_tts_supported": True,
            "primary_backend": "edge_tts",
            "fallback_backend": "gtts" if gtts_code else None,
            "voice_count": len(edge_voices) + (1 if gtts_code else 0),
            "support_label": "Neural + Browser",
            "availability_note": f"Neural backend voices ({len(edge_voices)}) available for {lang['english_name']}.",
        }
    if gtts_code:
        return {
            "backend_tts_supported": True,
            "primary_backend": "gtts",
            "fallback_backend": None,
            "voice_count": 1,
            "support_label": "Standard TTS + Browser",
            "availability_note": f"Standard backend voice (gTTS) available for {lang['english_name']}.",
        }
    return {
        "backend_tts_supported": False,
        "primary_backend": None,
        "fallback_backend": None,
        "voice_count": 0,
        "support_label": "Text-Only (OS Voice Optional)",
        "availability_note": (
            f"No backend TTS voice exists for {lang['english_name']} ({lang['locale']}). "
            "Localized text is provided; audio plays only if your browser/OS has a native voice installed for this language."
        ),
    }


def list_languages_with_capabilities() -> list[dict[str, Any]]:
    """Return full language catalog with backend voice metadata."""
    out: list[dict[str, Any]] = []
    for lang in LANGUAGE_DEFINITIONS:
        item = dict(lang)
        item["voice_support"] = describe_backend_voice_support(lang)
        out.append(item)
    return out
