# SafeCorridor AI

> **Explainable, condition-aware speed advisories for rural roads and highways**

| | |
|---|---|
| **Team** | HackPulse |
| **Institution** | Sri Krishna College of Engineering and Technology (SKCET), Coimbatore |
| **Event** | Road Safety Hackathon 2027 — IIT Madras |
| **Project type** | Full-stack geospatial prototype |

---

## Overview

SafeCorridor AI is a full-stack geospatial prototype that analyses rural roads and highway corridors in approximately **200 m segments**, screens for potential hazards, and generates explainable, condition-aware **informational speed advisories**.

The system uses a transparent Python geospatial pipeline and provides two complementary workflows:

### Authority Planning Dashboard
- Interactive Leaflet corridor map
- Fixed-weight, 0–100 screening risk index
- Ranked priority table for review
- Per-factor score breakdowns
- Inspection prompts to support preventive screening

### Simulated Driver Advisory Panel
- Audio-first lookahead HUD
- Browser Web Speech synthesis
- Proactive simulated warnings approximately 300–500 m ahead
- Scenario previews for clear, wet, foggy, and night-time conditions

> **Important:** SafeCorridor AI is a hackathon prototype for screening and demonstration. It is not a certified road-safety assessment system and does not replace posted speed limits, traffic signs, regulations, or professional engineering judgement.

---

## Features

- **Corridor-level geospatial analysis** using road network data
- **Segment-based screening** with interpretable risk-factor contributions
- **Condition-aware advisory simulation** for selected weather and lighting scenarios
- **Interactive map visualization** with risk-graded road polylines
- **Authority prioritization** through a ranked table and factor-level explanations
- **Data provenance indicators** distinguishing cached data, live feeds, simulated scenarios, and fallbacks
- **Multilingual AI assistant voice localization** with explicit language and voice-availability handling
- **Graceful offline/fallback behavior** when external data services are unavailable

---

## Technology Stack

| Layer | Technologies |
|---|---|
| Backend | Python, Flask |
| Geospatial processing | OSMnx, GeoPandas, Shapely, PyProj |
| Data analysis | Pandas, NumPy |
| Open data | OpenStreetMap; Open-Meteo Forecast and Elevation APIs |
| Frontend | HTML5, CSS3, Vanilla JavaScript |
| Mapping | Leaflet.js |
| Speech | Browser Web Speech API; supported backend TTS integrations |
| AI chat integrations | Gemini, OpenAI, and compatible API endpoints (configuration-dependent) |

---

## Architecture and Project Structure

```text
SafeCorridorAI/
├── app.py                         # Flask server and REST API
├── requirements.txt                # Python dependencies
├── README.md
├── safecorridor/
│   ├── __init__.py
│   ├── config.py                  # Fixed weights, defaults, demo corridors
│   ├── geo_pipeline.py            # OSM extraction, projection, segmentation
│   ├── feature_extractor.py       # Geometry and road-context indicators
│   ├── risk_engine.py             # Risk index, advisory logic, explanations
│   ├── weather_service.py         # Weather/solar context and fallbacks
│   ├── corridor_store.py          # Demo corridor loading and management
│   ├── chatbot_service.py         # Backend LLM integration and chat handling
│   ├── geocoding_service.py
│   ├── language_registry.py
│   ├── localization_service.py
│   ├── speech_normalizer.py
│   └── tts_service.py
├── scripts/
│   ├── build_demo_corridors.py    # Rebuild cached demonstration corridors
│   └── verify_gemini_chat.py      # Chat integration verification helper
├── data/
│   └── corridors/                 # Pre-extracted corridor JSON data
├── templates/
│   └── index.html                 # Main dashboard
└── static/
    ├── css/
    │   └── styles.css
    └── js/
        ├── app.js                 # API orchestration and scenario controls
        ├── map.js                 # Leaflet map and corridor rendering
        ├── authority.js            # Ranking and factor breakdown UI
        ├── driver.js                # Driver simulator and speech alerts
        ├── chat.js                  # Streaming chat UI
        ├── location_picker.js
        └── voice_localization.js
```

---

## Requirements

- Python **3.11 or later** recommended
- pip
- A modern browser with JavaScript enabled
- Internet access for live OpenStreetMap/Open-Meteo retrieval and optional hosted AI/TTS services

The project has been reported to run with Python 3.14 as well; dependency compatibility may vary by environment.

---

## Installation and Setup

### 1. Clone the repository

```bash
git clone https://github.com/laleth-vikraman-acs/SafeCorridor-AI.git
cd SafeCorridor-AI
```

### 2. Create and activate a virtual environment

**Windows (CMD):**

```cmd
python -m venv .venv
.venv\Scripts\activate
```

**Windows (PowerShell):**

```powershell
python -m venv .venv
.\.venv\Scripts\Activate.ps1
```

**macOS / Linux:**

```bash
python3 -m venv .venv
source .venv/bin/activate
```

### 3. Install dependencies

```bash
python -m pip install --upgrade pip
pip install -r requirements.txt
```

### 4. Configure optional AI chat

Live AI chat requires a provider API key. Create a `.env` file in the project root and configure one supported provider. **Never commit `.env` or expose provider keys in frontend code.**

Example Gemini configuration:

```env
GEMINI_API_KEY=your_gemini_api_key_here
SAFECORRIDOR_GEMINI_MODEL=your_supported_gemini_model
```

Example OpenAI configuration:

```env
OPENAI_API_KEY=your_openai_api_key_here
SAFECORRIDOR_LLM_MODEL=gpt-4o-mini
```

For Groq, OpenRouter, Ollama, or another OpenAI-compatible endpoint, configure the provider-specific key and/or the application's compatible endpoint settings, such as:

```env
SAFECORRIDOR_LLM_API_KEY=your_api_key
SAFECORRIDOR_LLM_BASE_URL=your_compatible_base_url
SAFECORRIDOR_LLM_MODEL=your_model_name
```

Use the exact environment-variable names supported by the configured provider path in the current code. If no key is configured, the chat panel is designed to indicate that an API key is required rather than pretending a live model is running.

### 5. Run the application

```bash
python app.py
```

Open:

```text
http://127.0.0.1:5000
```

---

## Demonstration Corridor Data

Pre-extracted corridor JSON files are included under `data/corridors/` for demonstration and fallback use. Examples include:

- Mettupalayam–Coonoor / NH-181
- Pollachi–Aliyar / SH-15
- Mahabalipuram–Kalpakkam / ECR
- Additional saved custom demonstration corridors

### Refresh cached demonstration corridors

To re-extract and refresh the configured demonstration corridors using OSMnx and the available elevation service:

```bash
python scripts/build_demo_corridors.py
```

External API availability, rate limits, and source-data coverage may affect extraction results.

---

## Risk Index and Advisory Methodology

### Screening Risk Index

The prototype uses a transparent, fixed-weight **0–100 heuristic screening index**. The configured factor weights are:

| Factor | Weight |
|---|---:|
| Curvature | 35% |
| Junction proximity | 20% |
| Settlement proximity | 20% |
| Gradient | 15% |
| Approach and conditions | 10% |

The weights are defined in `safecorridor/config.py`. The index is intended to help compare and screen segments; it is **not a crash probability**, validated prediction, or empirically calibrated risk estimate.

### Curve-speed calculation

The curve advisory calculation uses:

```text
v = sqrt(127 × R × (e + f))
```

where the implementation applies documented engineering assumptions, including:

- Superelevation assumption: `e = 0.04`
- Dry friction assumption: `f = 0.14`
- Wet friction assumption: `f = 0.10`

Advisories are capped so they do not exceed mapped OpenStreetMap `maxspeed` values or conservative road-class reference ceilings when mapped limits are unavailable.

These values are design assumptions in a prototype and should not be interpreted as site-measured pavement properties or certified design values.

### Conditions and uncertainty

- Wet, fog, and night-time adjustments are explicit engineering assumptions, not measured local friction or visibility.
- Missing OSM attributes, including `maxspeed`, and unavailable elevation values should be surfaced as unavailable rather than fabricated.
- Cached demo data, live weather, simulated scenarios, and fallback values are distinguished in the interface.
- Open-data completeness and accuracy vary by location.

---

## Multilingual Voice Localization (AI Chatbot)

The chatbot voice-localization pipeline is designed around:

**Response → Language Selection → Translation → Locale Speech Normalization → Compatible Voice Selection → Audio Synthesis**

Capabilities described in the prototype include:

- Searchable language selection with native scripts, language names, and locale codes
- English (India) and a set of Indian-language options
- Optional prompt-language detection
- Voice-support indicators for available engines
- Preservation of the original written chatbot response while presenting localized preview text
- Speech normalization for items such as segment IDs, digits, decimals, gradients, ratios, units, coordinates, and timestamps
- Language-matched browser voices where available, with supported backend TTS integrations and explicit fallback messaging

Voice availability depends on the browser, operating system, installed voices, and configured backend services. For languages without a compatible speech engine, the interface should communicate text-only availability instead of silently using an unrelated voice.

---

## Data Sources

- **OpenStreetMap:** Road geometry and mapped road attributes, including junction and settlement context where available
- **Open-Meteo:** Forecast and elevation services, subject to network availability and service limits
- **Cached corridor JSON:** Bundled demonstration inputs for repeatable local exploration

Please review the terms and attribution requirements of each data provider when deploying or redistributing the application.

---

## Limitations and Safety

- This is a **prototype**, not a certified driver-assistance, navigation, or road-design product.
- Risk scores are heuristic screening indicators and are not validated against crash datasets.
- Advisory speeds are estimates based on simplified assumptions and incomplete open data.
- The simulator and speech warnings are demonstrations; they are not connected to a certified vehicle system or guaranteed real-time positioning.
- Always obey posted speed limits, road signs, traffic laws, and official instructions.
- Do not use prototype outputs as the sole basis for road engineering, enforcement, or driver decisions.

---

## Team

**HackPulse**  
Sri Krishna College of Engineering and Technology (SKCET), Coimbatore  
Road Safety Hackathon 2027 — IIT Madras

---

## License

No license has been specified yet. Unless a license is added to this repository, reuse and redistribution permissions are not explicitly granted. Add an appropriate `LICENSE` file before inviting external reuse.
