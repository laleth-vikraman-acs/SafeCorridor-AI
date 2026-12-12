"""Locale-aware speech normalization for SafeCorridor AI multilingual voice output.

Handles markdown stripping, segment IDs, negative values, decimals, percentages,
fractions/ratios, speeds, distances, curve radii, coordinates, and dates/times.
"""

from __future__ import annotations

import re
from typing import Any

# Locale-specific spoken unit and symbol phrases
LOCALE_SPEECH_TERMS: dict[str, dict[str, str]] = {
    "en": {
        "segment": "Segment",
        "minus": "minus ",
        "point": " point ",
        "percent": " percent",
        "kmh": " kilometres per hour",
        "km": " kilometres",
        "m": " metres",
        "out_of": " out of ",
        "radius": "curve radius ",
        "deg": " degrees",
    },
    "ta": {
        "segment": "பிரிவு",
        "minus": "மைனஸ் ",
        "point": " புள்ளி ",
        "percent": " சதவீதம்",
        "kmh": " கிலோமீட்டர் வேகம்",
        "km": " கிலோமீட்டர்",
        "m": " மீட்டர்",
        "out_of": " நூறுக்கு ",  # handled specially in ratio formatter
        "out_of_pair": "{b}-க்கு {a}",
        "radius": "வளைவு ஆரம் ",
        "deg": " டிகிரி",
    },
    "ml": {
        "segment": "വിഭാഗം",
        "minus": "മൈനസ് ",
        "point": " പോയിന്റ് ",
        "percent": " ശതമാനം",
        "kmh": " കിലോമീറ്റർ വേഗത",
        "km": " കിലോമീറ്റർ",
        "m": " മീറ്റർ",
        "out_of_pair": "{b}-ൽ {a}",
        "radius": "വളവിന്റെ ആരം ",
        "deg": " ഡിഗ്രി",
    },
    "hi": {
        "segment": "खंड",
        "minus": "माइनस ",
        "point": " दशमलव ",
        "percent": " प्रतिशत",
        "kmh": " किलोमीटर प्रति घंटा",
        "km": " किलोमीटर",
        "m": " मीटर",
        "out_of_pair": "{b} में से {a}",
        "radius": "मोड़ त्रिज्या ",
        "deg": " डिग्री",
    },
    "te": {
        "segment": "విభాగం",
        "minus": "మైనస్ ",
        "point": " పాయింట్ ",
        "percent": " శాతం",
        "kmh": " కిలోమీటర్లు ప్రతి గంటకు",
        "km": " కిలోమీటర్లు",
        "m": " మీటర్లు",
        "out_of_pair": "{b}లో {a}",
        "radius": "మలుపు వ్యాసార్థం ",
        "deg": " డిగ్రీలు",
    },
    "gu": {
        "segment": "વિભાગ",
        "minus": "માઇનસ ",
        "point": " પોઇન્ટ ",
        "percent": " ટકા",
        "kmh": " કિલોમીટર પ્રતિ કલાક",
        "km": " કિલોમીટર",
        "m": " મીટર",
        "out_of_pair": "{b}માંથી {a}",
        "radius": "વળાંક ત્રિજ્યા ",
        "deg": " ડિગ્રી",
    },
    "or": {
        "segment": "ଅଂଶ",
        "minus": "ମାଇନସ୍ ",
        "point": " ଦଶମିକ ",
        "percent": " ପ୍ରତିଶତ",
        "kmh": " କିଲୋମିଟର ପ୍ରତି ଘଣ୍ଟା",
        "km": " କିଲୋମିଟର",
        "m": " ମିଟର",
        "out_of_pair": "{b} ରୁ {a}",
        "radius": "ବଙ୍କ ବ୍ୟାସାର୍ଦ୍ଧ ",
        "deg": " ଡିଗ୍ରୀ",
    },
    "kn": {
        "segment": "ವಿಭಾಗ",
        "minus": "ಮೈನಸ್ ",
        "point": " ಪಾಯಿಂಟ್ ",
        "percent": " ಶೇಕಡಾ",
        "kmh": " ಕಿಲೋಮೀಟರ್ ಪ್ರತಿ ಗಂಟೆಗೆ",
        "km": " ಕಿಲೋಮೀಟರ್",
        "m": " ಮೀಟರ್",
        "out_of_pair": "{b}ರಲ್ಲಿ {a}",
        "radius": "ತಿರುವು ತ್ರಿಜ್ಯ ",
        "deg": " ಡಿಗ್ರಿ",
    },
    "bn": {
        "segment": "অংশ",
        "minus": "মাইনাস ",
        "point": " দশমিক ",
        "percent": " শতাংশ",
        "kmh": " কিলোমিটার প্রতি ঘণ্টা",
        "km": " কিলোমিটার",
        "m": " মিটার",
        "out_of_pair": "{b} এর মধ্যে {a}",
        "radius": "বাঁকের ব্যাসার্ধ ",
        "deg": " ডিগ্রি",
    },
    "mr": {
        "segment": "विभाग",
        "minus": "मायनस ",
        "point": " दशांश ",
        "percent": " टक्के",
        "kmh": " किलोमीटर प्रति तास",
        "km": " किलोमीटर",
        "m": " मीटर",
        "out_of_pair": "{b} पैकी {a}",
        "radius": "वळण त्रिज्या ",
        "deg": " अंश",
    },
    "pa": {
        "segment": "ਹਿੱਸਾ",
        "minus": "ਮਾਈਨਸ ",
        "point": " ਦਸ਼ਮਲਵ ",
        "percent": " ਪ੍ਰਤੀਸ਼ਤ",
        "kmh": " ਕਿਲੋਮੀਟਰ ਪ੍ਰતિ ਘੰਟਾ",
        "km": " ਕਿਲੋਮੀਟਰ",
        "m": " ਮੀਟਰ",
        "out_of_pair": "{b} ਵਿੱਚੋਂ {a}",
        "radius": "ਮੋੜ ਦਾ ਅਰਧ ਵਿਆਸ ",
        "deg": " ਡਿਗਰੀ",
    },
    "as": {
        "segment": "অংশ",
        "minus": "মাইনাছ ",
        "point": " দশমিক ",
        "percent": " শতাংশ",
        "kmh": " কিলোমিটাৰ প্ৰতি ঘণ্টা",
        "km": " কিলোমিটাৰ",
        "m": " মিটাৰ",
        "out_of_pair": "{b} ৰ ভিতৰত {a}",
        "radius": "ভাঁজ ব্যাসাৰ্ধ ",
        "deg": " ডিগ্ৰী",
    },
    "ur": {
        "segment": "حصہ",
        "minus": "منفی ",
        "point": " اعشاریہ ",
        "percent": " فیصد",
        "kmh": " کلومیٹر فی گھنٹہ",
        "km": " کلومیٹر",
        "m": " میٹر",
        "out_of_pair": "{b} میں سے {a}",
        "radius": "موڑ کا رداس ",
        "deg": " ڈگری",
    },
    "ne": {
        "segment": "खण्ड",
        "minus": "माइनस ",
        "point": " दशमलव ",
        "percent": " प्रतिशत",
        "kmh": " किलोमिटर प्रति घण्टा",
        "km": " किलोमिटर",
        "m": " मिटर",
        "out_of_pair": "{b} मध्ये {a}",
        "radius": "मोडको अर्धव्यास ",
        "deg": " डिग्री",
    },
}


_INDIC_ZERO_BASES = (
    0x0966,  # Devanagari (Hindi, Marathi, Nepali, Sanskrit, Konkani, Bodo, Dogri, Maithili)
    0x09E6,  # Bengali & Assamese
    0x0A66,  # Gurmukhi (Punjabi)
    0x0AE6,  # Gujarati
    0x0B66,  # Odia
    0x0BE6,  # Tamil
    0x0C66,  # Telugu
    0x0CE6,  # Kannada
    0x0D66,  # Malayalam
    0x0660,  # Arabic-Indic
    0x06F0,  # Extended Arabic-Indic (Urdu, Kashmiri, Sindhi)
)

_INDIC_DIGIT_TRANS: dict[int, str] = {}
for _base in _INDIC_ZERO_BASES:
    for _offset in range(10):
        _INDIC_DIGIT_TRANS[_base + _offset] = str(_offset)


def indic_digits_to_ascii(text: str) -> str:
    """Convert regional Indic/Arabic-Indic numerals to ASCII digits for uniform regex & TTS handling."""
    return (text or "").translate(_INDIC_DIGIT_TRANS)


def _terms_for(lang_code: str) -> dict[str, str]:
    base = (lang_code or "en").split("-", 1)[0].lower()
    return LOCALE_SPEECH_TERMS.get(base, LOCALE_SPEECH_TERMS["hi"] if base in {"sa", "kok", "mai", "doi", "brx"} else LOCALE_SPEECH_TERMS["en"])


def strip_markdown_for_tts(text: str) -> str:
    """Remove markdown syntax, tables, and LaTeX markup cleanly while preserving content."""
    s = str(text or "")
    # Replace LaTeX curve equilibrium formula with readable phrase
    s = re.sub(r"\$\$[\s\S]*?\$\$", " curve speed equilibrium formula ", s)
    s = re.sub(r"\$([^$\n]+)\$", lambda m: " " + m.group(1).replace("\\cdot", " times ").replace("\\times", " times ").replace("\\sqrt", "square root of ") + " ", s)
    s = re.sub(r"```[\s\S]*?```", " ", s)
    s = re.sub(r"`([^`]+)`", r"\1", s)
    s = re.sub(r"^#{1,6}\s*", "", s, flags=re.M)
    s = re.sub(r"\*\*([^*]+)\*\*", r"\1", s)
    s = re.sub(r"\*([^*]+)\*", r"\1", s)
    s = re.sub(r"^\s*[-*•]\s+", "", s, flags=re.M)
    s = re.sub(r"\|", ", ", s)
    s = re.sub(r"-{3,}", " ", s)
    s = re.sub(r"\s+", " ", s).strip()
    return s


def normalize_for_speech(text: str, lang_code: str = "en") -> str:
    """Apply locale-aware speech normalization for SafeCorridor AI numbers, IDs, and units."""
    t = _terms_for(lang_code)
    s = indic_digits_to_ascii(strip_markdown_for_tts(text))

    # 1. Segment identifiers: SEG-142 -> "<Segment> 1 4 2" (avoid "Segment Segment 1 4 2" duplication)
    def _seg_repl(m: re.Match[str]) -> str:
        digits = " ".join(list(m.group(1)))
        trailing_space = " " if m.group(0).endswith("-") else ""
        prefix = m.string[max(0, m.start() - 24) : m.start()].lower()
        existing_seg_words = (
            "segment", "பிரிவு", "பகுதி", "സെഗ്മെന്റ്", "വിഭാഗം", "सेगमेंट", "खंड",
            "సెగ్మెంట్", "విభాగం", "સેગમેન્ટ", "વિભાગ", "ସେଗମେଣ୍ଟ", "ଅଂଶ",
            "ವಿಭಾಗ", "সেগমেন্ট", "অংশ", "विभाग", "ਸੈਗਮੈਂਟ", "ਹਿੱਸਾ",
        )
        if any(prefix.rstrip().endswith(w) for w in existing_seg_words):
            return f"{digits}{trailing_space}"
        return f"{t['segment']} {digits}{trailing_space}"

    s = re.sub(r"\bSEG[-_\s]?(\d+)(?:-(?=\w))?", _seg_repl, s, flags=re.I)

    # 2. Curve radius shorthand: R_min = 39.1 m / R ≈ 39 m / R=39.1m
    s = re.sub(r"\bR(?:_min)?\s*[=≈:]\s*", t["radius"], s)

    # 3. ISO dates & timestamps: 2026-12-11T18:45 or 2026-12-12 09:30 -> spoken cleanly without false minus signs
    s = re.sub(
        r"\b(\d{4})-(\d{2})-(\d{2})(?:[T\s](\d{2}):(\d{2})(?::\d{2})?)?",
        lambda m: f"{m.group(1)} {m.group(2)} {m.group(3)}"
        + (f", {m.group(4)}:{m.group(5)}" if m.group(4) else ""),
        s,
    )

    # 4. Ratios / scores like 88.6/100 or 3/4
    def _ratio_repl(m: re.Match[str]) -> str:
        a, b = m.group(1), m.group(2)
        if "out_of_pair" in t:
            return t["out_of_pair"].format(a=a, b=b)
        return f"{a}{t['out_of']}{b}"

    s = re.sub(r"\b(\d+(?:\.\d+)?)\s*/\s*(\d+(?:\.\d+)?)(?=\b|[\s,.;:!?()\-]|[^\x00-\x7F]|$)", _ratio_repl, s)

    # 5. Speed, distance, percentage, degree units (English abbreviations + common Indic abbreviations)
    s = re.sub(r"(\d+(?:\.\d+)?)\s*km\s*/\s*(?:h|hr)\b", rf"\1{t['kmh']}", s, flags=re.I)
    s = re.sub(r"(\d+(?:\.\d+)?)\s*(?:km\b|கி\.மீ\.?|कि\.?मी\.?|కి\.మీ\.?|ಕಿ\.ಮೀ\.?|કિ\.મી\.?|কি\.মি\.?|ਕਿ\.ਮੀ\.?|കി\.മീ\.?)", rf"\1{t['km']}", s, flags=re.I)
    s = re.sub(r"(\d+(?:\.\d+)?)\s*m(?![a-zA-Z])(?=$|[\s,.;:!?()\-]|[^\x00-\x7F])", rf"\1{t['m']}", s)
    s = re.sub(r"(\d+(?:\.\d+)?)\s*%", rf"\1{t['percent']}", s)
    s = re.sub(r"(\d+(?:\.\d+)?)\s*°", rf"\1{t['deg']}", s)

    # 6. Negative numbers (-5.5 -> minus 5.5)
    s = re.sub(r"(^|[\s(,;:])-(\d+(?:\.\d+)?)", rf"\1{t['minus']}\2", s)

    # 7. Decimals: 88.6 -> 88 <point> 6; multi-digit fractions like 11.0168 or 44.38 -> 11 <point> 0 1 6 8
    def _dec_repl(m: re.Match[str]) -> str:
        whole, frac = m.group(1), m.group(2)
        spoken_frac = " ".join(list(frac)) if len(frac) >= 2 else frac
        return f"{whole}{t['point']}{spoken_frac}"

    s = re.sub(r"\b(\d+)\.(\d+)\b", _dec_repl, s)

    # Clean repeated spaces/punctuation
    s = re.sub(r"\s+([,.;:!?])", r"\1", s)
    s = re.sub(r"\s+", " ", s).strip()
    return s
