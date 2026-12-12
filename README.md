# SafeCorridor AI

**Explainable, Condition-Aware Speed Advisory System for Rural Roads**

- **Team:** HackPulse
- **Institution:** Sri Krishna College of Engineering and Technology (SKCET), Coimbatore
- **Event:** Road Safety Hackathon 2027, IIT Madras

---

## Overview

SafeCorridor AI is a functional full-stack geospatial prototype that analyses rural road and highway corridors at the segment level (200 m segments) to screen for potential hazards and generate explainable, condition-aware informational speed advisories.

It serves two complementary workflows from a single transparent Python geospatial pipeline:
1. **Authority Planning Dashboard:** Interactive Leaflet corridor map, fixed-weight 0–100 screening risk index, ranked priority table, per-factor score breakdowns, and inspection prompts.
2. **Simulated Driver Advisory Panel:** Audio-first lookahead HUD using Web Speech synthesis to preview proactive 300–500 m advance warnings under clear, wet, foggy, and night-time conditions.

---

## Technology Stack

- **Backend:** Python, Flask
- **Geospatial Processing:** OSMnx, GeoPandas, Shapely, PyProj, Pandas, NumPy
- **Open Data Feeds:** OpenStreetMap (road geometry, junctions, settlements, mapped speed limits), Open-Meteo Forecast & Elevation APIs (with graceful offline fallbacks)
- **Frontend:** HTML5, CSS3, Vanilla JavaScript, Leaflet.js, Browser Web Speech API

---

## Project Structure

```text
SafeCorridorAI/
├── app.py                        # Flask REST API and dashboard server
├── requirements.txt              # Python dependencies
├── README.md                     # Setup, architecture, and integrity notes
├── safecorridor/
│   ├── __init__.py
│   ├── config.py                 # Published fixed weights, engineering defaults, demo corridors
│   ├── geo_pipeline.py           # OSMnx extraction, GeoPandas UTM projection, 200 m segmentation
│   ├── feature_extractor.py      # Curve radius, gradient, junction, settlement & visibility indicators
│   ├── risk_engine.py            # 0-100 transparent risk score, advisory speed & explanations
│   ├── weather_service.py        # Open-Meteo weather/solar context + fallback + simulated scenarios
│   ├── corridor_store.py         # Bundled demo corridor loader, deduplication & custom delete
│   └── chatbot_service.py        # Secure streaming LLM integration, session memory & grounding
├── scripts/
│   └── build_demo_corridors.py   # Reproducible script to extract & cache OSM demo corridors
├── data/
│   └── corridors/                # Pre-extracted OpenStreetMap demo corridor JSON files
├── templates/
│   └── index.html                # Responsive dual-mode dashboard
└── static/
    ├── css/styles.css            # Navy, teal, and light-surface road-safety UI theme
    └── js/
        ├── app.js                # API orchestration, corridor delete & scenario controls
        ├── map.js                # Leaflet interactive map & risk-graded polylines
        ├── authority.js          # Ranked table, factor breakdown & data availability UI
        ├── driver.js             # Condition-aware simulated drive HUD & Web Speech alerts
        └── chat.js               # Streaming floating AI chat widget & markdown renderer
```

---

## Setup & Execution Instructions

### 1. Install Dependencies

Python 3.11+ is recommended (verified on Python 3.14). From the project root (`e:\SafeCorridorAI`):

```powershell
pip install -r requirements.txt
```

### 2. Pre-Extracted Demonstration Corridors (Optional Refresh)

Three Tamil Nadu rural demonstration corridors extracted from OpenStreetMap and Open-Meteo Elevation are bundled in `data/corridors/`:
- **Mettupalayam – Kallar – Coonoor Ghat (NH-181)**
- **Pollachi – Aliyar – Monkey Falls Foothill (SH-15)**
- **Mahabalipuram – Kalpakkam Coastal Rural Stretch (ECR)**

To re-extract and refresh these corridors directly from OpenStreetMap via OSMnx:

```powershell
python scripts/build_demo_corridors.py
```

### 3. Configure the AI Assistant (Optional, Required for Live AI Chat)

Copy `.env.example` to `.env` in `e:\SafeCorridorAI` and set **one** LLM provider key (kept strictly on the Flask backend, never exposed to the browser):

- **Google Gemini (Google AI Studio):**
  ```env
  GEMINI_API_KEY=your_gemini_api_key_here
  SAFECORRIDOR_GEMINI_MODEL=gemini-3.5-flash-lite
  ```
- **OpenAI:**
  ```env
  OPENAI_API_KEY=your_openai_api_key_here
  SAFECORRIDOR_LLM_MODEL=gpt-4o-mini
  ```
- **Groq / OpenRouter / Any OpenAI-Compatible Endpoint (including local Ollama):**
  ```env
  GROQ_API_KEY=your_groq_api_key_here
  # OR set SAFECORRIDOR_LLM_API_KEY, SAFECORRIDOR_LLM_BASE_URL, and SAFECORRIDOR_LLM_MODEL
  ```

If no API key is configured, the chat panel explicitly displays `API Key Required` with setup instructions instead of faking an AI model.

### 4. Run the Application

```powershell
python app.py
```

Then open your browser to:

```text
http://127.0.0.1:5000
```

---

## Scientific & Technical Integrity

- **Not Crash Probabilities:** The 0–100 Screening Risk Index is a transparent, fixed-weight heuristic index (`Curvature 35%`, `Junction Proximity 20%`, `Settlement Proximity 20%`, `Gradient 15%`, `Approach & Conditions 10%`). Weights are published in `safecorridor/config.py` and are never tuned to historical crash records.
- **Not Certified Safe Speeds:** Curve advisory speeds apply `v = sqrt(127 * R * (e + f))` using conservative documented assumptions (`e = 0.04`, dry `f = 0.14`, wet `f = 0.10`) and are strictly capped so they never exceed mapped OSM `maxspeed` tags (or conservative rural road-class reference ceilings when unmapped).
- **Documented Condition Assumptions:** Wet, fog, and night-time caution adjustments are explicit engineering design assumptions, not empirical pavement-friction measurements.
- **Honest Provenance & Fallbacks:** Pre-extracted demo corridors, live Open-Meteo feeds, simulated weather scenarios, and fallback conditions are each clearly badged in the UI. Missing attributes (such as unmapped OSM `maxspeed` or unavailable elevation) are surfaced explicitly rather than fabricated.
- **Informational Boundary:** SafeCorridor AI advisories are strictly informational for hackathon demonstration and preventive authority screening, and never override posted speed limits, traffic signs, or traffic regulations.

---

## Multilingual Indian Voice Localization (AI Chatbot)

The AI assistant's voice localization bar (`Voice` in the chat header) supports **English (`en-IN`) + 22 scheduled Indian languages** via a modular pipeline (`Response -> Language Selection -> Gemini Translation -> Locale Speech Normalization -> Compatible Voice Selection -> Audio Synthesis`):

- **Searchable 23-Language Selector:** Displays native script, English name, locale (`ta-IN`, `ml-IN`, `hi-IN`, `te-IN`, `gu-IN`, `or-IN`, `kn-IN`, `bn-IN`, `mr-IN`, `pa-IN`, etc.), optional prompt language auto-detection, and live voice support badges.
- **Original Text Preserved:** Written chatbot answers remain untouched while localized native-script previews and locale-normalized speech scripts (`SEG-142` digit-by-digit, decimals, negative gradients, ratios, `km/h`, `km`, `m`, coordinates, timestamps) appear in a collapsible preview.
- **Honest Voice Engine Selection:** Uses strictly language-matched browser voices where available, Microsoft Neural TTS (`edge-tts`) for `en`, `ta`, `ml`, `hi`, `te`, `gu`, `kn`, `bn`, `mr`, `ur`, `ne`, and `gTTS` for `pa` (plus fallback). For languages without compatible browser or backend voices (e.g. Odia, Assamese, Sanskrit, Konkani, Kashmiri, Manipuri, Bodo, Santali, Sindhi, Dogri, Maithili), translated text is displayed alongside a clear `Text Only` voice availability message without silently substituting an unrelated voice.
