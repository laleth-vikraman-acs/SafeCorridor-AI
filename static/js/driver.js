/**
 * SafeCorridor AI — Simulated Driver Advisory Panel
 * Condition-aware HUD with multilingual Indian localization and strict single-utterance interruption.
 */
window.SafeCorridorDriver = (function () {
  const DRIVER_PREFS_KEY = "safecorridor_driver_voice_prefs";

  // Exact 14 languages supported in the Driver Advisory Simulator
  const DRIVER_LANGUAGE_CODES = [
    "en",
    "ta",
    "ml",
    "hi",
    "te",
    "gu",
    "or",
    "kn",
    "bn",
    "mr",
    "pa",
    "as",
    "ur",
    "mni",
  ];

  // Fallback metadata if /api/voice/languages has not yet loaded
  const FALLBACK_LANGUAGES = [
    { code: "en", locale: "en-IN", native_name: "English (India)", english_name: "English", direction: "ltr", bcp47_prefixes: ["en"], edge_voices: [{ id: "en-IN-NeerjaExpressiveNeural", label: "Neerja Expressive (en-IN, Female)" }], gtts_code: "en", voice_support: { backend_tts_supported: true } },
    { code: "ta", locale: "ta-IN", native_name: "தமிழ்", english_name: "Tamil", direction: "ltr", bcp47_prefixes: ["ta"], edge_voices: [{ id: "ta-IN-PallaviNeural", label: "Pallavi (ta-IN, Female)" }], gtts_code: "ta", voice_support: { backend_tts_supported: true } },
    { code: "ml", locale: "ml-IN", native_name: "മലയാളം", english_name: "Malayalam", direction: "ltr", bcp47_prefixes: ["ml"], edge_voices: [{ id: "ml-IN-SobhanaNeural", label: "Sobhana (ml-IN, Female)" }], gtts_code: "ml", voice_support: { backend_tts_supported: true } },
    { code: "hi", locale: "hi-IN", native_name: "हिन्दी", english_name: "Hindi", direction: "ltr", bcp47_prefixes: ["hi"], edge_voices: [{ id: "hi-IN-SwaraNeural", label: "Swara (hi-IN, Female)" }], gtts_code: "hi", voice_support: { backend_tts_supported: true } },
    { code: "te", locale: "te-IN", native_name: "తెలుగు", english_name: "Telugu", direction: "ltr", bcp47_prefixes: ["te"], edge_voices: [{ id: "te-IN-ShrutiNeural", label: "Shruti (te-IN, Female)" }], gtts_code: "te", voice_support: { backend_tts_supported: true } },
    { code: "gu", locale: "gu-IN", native_name: "ગુજરાતી", english_name: "Gujarati", direction: "ltr", bcp47_prefixes: ["gu"], edge_voices: [{ id: "gu-IN-DhwaniNeural", label: "Dhwani (gu-IN, Female)" }], gtts_code: "gu", voice_support: { backend_tts_supported: true } },
    { code: "or", locale: "or-IN", native_name: "ଓଡ଼ିଆ", english_name: "Odia", direction: "ltr", bcp47_prefixes: ["or", "ory"], edge_voices: [], gtts_code: null, voice_support: { backend_tts_supported: false } },
    { code: "kn", locale: "kn-IN", native_name: "ಕನ್ನಡ", english_name: "Kannada", direction: "ltr", bcp47_prefixes: ["kn"], edge_voices: [{ id: "kn-IN-SapnaNeural", label: "Sapna (kn-IN, Female)" }], gtts_code: "kn", voice_support: { backend_tts_supported: true } },
    { code: "bn", locale: "bn-IN", native_name: "বাংলা", english_name: "Bengali", direction: "ltr", bcp47_prefixes: ["bn"], edge_voices: [{ id: "bn-IN-TanishaaNeural", label: "Tanishaa (bn-IN, Female)" }], gtts_code: "bn", voice_support: { backend_tts_supported: true } },
    { code: "mr", locale: "mr-IN", native_name: "मराठी", english_name: "Marathi", direction: "ltr", bcp47_prefixes: ["mr"], edge_voices: [{ id: "mr-IN-AarohiNeural", label: "Aarohi (mr-IN, Female)" }], gtts_code: "mr", voice_support: { backend_tts_supported: true } },
    { code: "pa", locale: "pa-IN", native_name: "ਪੰਜਾਬੀ", english_name: "Punjabi", direction: "ltr", bcp47_prefixes: ["pa"], edge_voices: [], gtts_code: "pa", voice_support: { backend_tts_supported: true } },
    { code: "as", locale: "as-IN", native_name: "অসমীয়া", english_name: "Assamese", direction: "ltr", bcp47_prefixes: ["as"], edge_voices: [], gtts_code: null, voice_support: { backend_tts_supported: false } },
    { code: "ur", locale: "ur-IN", native_name: "اردو", english_name: "Urdu", direction: "rtl", bcp47_prefixes: ["ur"], edge_voices: [{ id: "ur-IN-GulNeural", label: "Gul (ur-IN, Female)" }], gtts_code: "ur", voice_support: { backend_tts_supported: true } },
    { code: "mni", locale: "mni-IN", native_name: "ꯃꯩꯇꯩꯂꯣꯟ / মৈতৈলোন্", english_name: "Manipuri (Meitei)", direction: "ltr", bcp47_prefixes: ["mni"], edge_voices: [], gtts_code: null, voice_support: { backend_tts_supported: false } },
  ];

  const LOOKAHEAD_HORIZON_M = 500;
  const LOOKAHEAD_FALLBACK_SEGMENTS = 2;
  const DRIVE_STEP_M = 45;
  const INTER_SEGMENT_GAP_MAX_M = 50;

  let initialized = false;
  let corridorMeta = null;
  let weatherContext = null;
  let segments = [];
  let netSegments = [];
  let currentIndex = 0;
  let vehicleOffsetM = 0;
  let lastReportedSegmentId = null;
  let alertedHazards = new Map(); // segment_id -> { index, distM }
  let timer = null;
  let isPlaying = false;
  let lastPreviewEnglishText = "";
  let onStepCallback = null;

  /* =========================================================================
   * Centralized Driver Speech Manager
   * - Sequential FIFO queue for automatic speed-only announcements
   * - Separates full-paragraph manual preview (Preview Active Voice)
   * - Clean Stop cancellation without altering UI text, drive state, or toggle
   * ========================================================================= */
  const DriverSpeechManager = (function () {
    let languages = [...FALLBACK_LANGUAGES];
    let selectedLangCode = "en";
    let selectedVoiceKey = "";
    let speechRate = 1.0;
    let browserVoices = [];
    const browserSpeechSupported =
      typeof window !== "undefined" &&
      "speechSynthesis" in window &&
      typeof window.SpeechSynthesisUtterance === "function";

    // Queue & lifecycle state
    const INTER_ALERT_GAP_MS = 3000;
    let queueEpoch = 0;
    let jobSeq = 0;
    const speechQueue = [];
    let isProcessingQueue = false;
    let activeJobId = null;
    let lastCompletedAutoAtMs = 0;

    let activeFetchController = null;
    let activePreviewController = null;
    let previewDebounceTimer = null;
    let pendingSpeakTimer = null;
    let gapTimer = null;
    let gapWaitResolver = null;
    let activeUtterance = null;
    let activeAudio = null;
    let activeAudioUrl = null;
    let activeWaitResolver = null;
    let isBusy = false;

    const localizationCache = new Map(); // `${langCode}:${sourceText}` -> payload

    function _loadPrefs() {
      try {
        const raw = window.sessionStorage.getItem(DRIVER_PREFS_KEY);
        if (!raw) return;
        const p = JSON.parse(raw);
        if (p.lang && DRIVER_LANGUAGE_CODES.includes(p.lang)) selectedLangCode = p.lang;
        if (typeof p.voice === "string") selectedVoiceKey = p.voice;
        if (p.rate) {
          const parsed = Number(p.rate);
          if (Number.isFinite(parsed) && parsed >= 0.7 && parsed <= 1.5) speechRate = parsed;
        }
      } catch (_) {}
    }

    function _savePrefs() {
      try {
        window.sessionStorage.setItem(
          DRIVER_PREFS_KEY,
          JSON.stringify({
            lang: selectedLangCode,
            voice: selectedVoiceKey,
            rate: speechRate,
          })
        );
      } catch (_) {}
    }

    function getSelectedLanguage() {
      return languages.find((l) => l.code === selectedLangCode) || languages[0];
    }

    function refreshBrowserVoices() {
      if (!browserSpeechSupported) {
        browserVoices = [];
        return;
      }
      try {
        browserVoices = window.speechSynthesis.getVoices() || [];
      } catch (_) {
        browserVoices = [];
      }
    }

    function getCompatibleBrowserVoices(langObj) {
      if (!langObj || !browserVoices.length) return [];
      const prefixes = (langObj.bcp47_prefixes || [langObj.code]).map((p) => p.toLowerCase());
      return browserVoices.filter((v) => {
        const vLang = String(v.lang || "").toLowerCase().replace("_", "-");
        return prefixes.some((pref) => vLang === pref || vLang.startsWith(`${pref}-`));
      });
    }

    function _hasCompatibleVoice(langObj) {
      if (!langObj) return false;
      return (
        getCompatibleBrowserVoices(langObj).length > 0 ||
        Boolean(langObj.voice_support?.backend_tts_supported)
      );
    }

    function renderLanguageOptions() {
      const langSelect = document.getElementById("drvLangSelect");
      if (!langSelect) return;
      langSelect.innerHTML = languages
        .map((l) => {
          const hasVoice = _hasCompatibleVoice(l);
          const tag = hasVoice ? l.locale : `${l.locale} • Text Only`;
          return `<option value="${_escapeHtml(l.code)}">${_escapeHtml(l.native_name)} — ${_escapeHtml(
            l.english_name
          )} (${_escapeHtml(tag)})</option>`;
        })
        .join("");
      langSelect.value = selectedLangCode;
    }

    function renderVoiceOptions() {
      const voiceSelect = document.getElementById("drvVoiceSelect");
      const lang = getSelectedLanguage();
      if (!voiceSelect || !lang) return;

      const compatBrowser = getCompatibleBrowserVoices(lang);
      const edgeVoices = lang.edge_voices || [];
      const gttsCode = lang.gtts_code;

      const options = [];
      edgeVoices.forEach((ev) => {
        options.push({ value: `backend:${ev.id}`, label: `Neural: ${ev.label}` });
      });
      if (gttsCode) {
        options.push({
          value: `backend:gtts:${gttsCode}`,
          label: `Standard TTS (${lang.english_name})`,
        });
      }
      compatBrowser.forEach((bv) => {
        options.push({
          value: `browser:${bv.voiceURI || bv.name}`,
          label: `Browser: ${bv.name} (${bv.lang})`,
        });
      });

      if (options.length === 0) {
        voiceSelect.innerHTML = `<option value="">No compatible voice for ${lang.english_name}</option>`;
        voiceSelect.disabled = true;
        selectedVoiceKey = "";
        _savePrefs();
        _setStatus(
          `No compatible browser or backend voice exists for ${lang.native_name} (${lang.english_name}, ${lang.locale}). ` +
            `Localized advisory text is displayed; for voice audio choose Tamil, Hindi, Malayalam, Telugu, Bengali, Gujarati, Kannada, Marathi, Punjabi, Urdu, or English.`,
          "warn"
        );
        return;
      }

      voiceSelect.disabled = false;
      voiceSelect.innerHTML = options
        .map((o) => `<option value="${_escapeHtml(o.value)}">${_escapeHtml(o.label)}</option>`)
        .join("");

      if (selectedVoiceKey && options.some((o) => o.value === selectedVoiceKey)) {
        voiceSelect.value = selectedVoiceKey;
      } else {
        selectedVoiceKey = options[0].value;
        voiceSelect.value = selectedVoiceKey;
      }
      _savePrefs();

      const voiceToggleEnabled = document.getElementById("drvVoiceToggle")?.checked;
      if (!voiceToggleEnabled) {
        _setStatus("Voice alerts disabled — displaying text advisories only.", "warn");
      } else if (compatBrowser.length > 0 && selectedVoiceKey.startsWith("browser:")) {
        _setStatus(
          `${lang.native_name} browser voice ready (${compatBrowser.length} compatible OS voice(s)).`,
          "info"
        );
      } else {
        _setStatus(
          `${lang.native_name} voice ready via genuine backend TTS (${options.length} compatible voice option(s)).`,
          "info"
        );
      }
    }

    function _setStatus(msg, level) {
      const statusEl = document.getElementById("drvSpeechStatus");
      if (!statusEl) return;
      if (!msg) {
        statusEl.hidden = true;
        statusEl.textContent = "";
        statusEl.className = "speech-status-note";
        return;
      }
      statusEl.hidden = false;
      statusEl.textContent = msg;
      statusEl.className = "speech-status-note";
      if (level === "info") statusEl.classList.add("is-info");
      else if (level === "error") statusEl.classList.add("is-error");
    }

    function _syncStopButton(active) {
      isBusy = Boolean(active);
      const stopBtn = document.getElementById("drvStopVoiceBtn");
      if (stopBtn) stopBtn.disabled = !isBusy;
    }

    function _cleanupBrowserUtterance() {
      if (activeUtterance) {
        activeUtterance.onstart = null;
        activeUtterance.onend = null;
        activeUtterance.onerror = null;
        activeUtterance = null;
      }
      if (browserSpeechSupported) {
        try {
          window.speechSynthesis.cancel();
        } catch (_) {}
      }
    }

    function _cleanupAudioElement() {
      if (activeAudio) {
        try {
          activeAudio.pause();
        } catch (_) {}
        activeAudio.onplay = null;
        activeAudio.onended = null;
        activeAudio.onerror = null;
        activeAudio.src = "";
        activeAudio = null;
      }
      if (activeAudioUrl) {
        try {
          URL.revokeObjectURL(activeAudioUrl);
        } catch (_) {}
        activeAudioUrl = null;
      }
    }

    function _resolveActiveWait() {
      if (activeWaitResolver) {
        const res = activeWaitResolver;
        activeWaitResolver = null;
        try {
          res();
        } catch (_) {}
      }
    }

    function _resolveGapWait() {
      if (gapTimer) {
        clearTimeout(gapTimer);
        gapTimer = null;
      }
      if (gapWaitResolver) {
        const res = gapWaitResolver;
        gapWaitResolver = null;
        try {
          res();
        } catch (_) {}
      }
    }

    function _waitInterAlertGap(ms, myEpoch) {
      if (!Number.isFinite(ms) || ms <= 0 || myEpoch !== queueEpoch) {
        return Promise.resolve();
      }
      return new Promise((resolve) => {
        let settled = false;
        const finish = () => {
          if (settled) return;
          settled = true;
          if (gapWaitResolver === finish) gapWaitResolver = null;
          if (gapTimer) {
            clearTimeout(gapTimer);
            gapTimer = null;
          }
          resolve();
        };
        gapWaitResolver = finish;
        gapTimer = setTimeout(finish, ms);
      });
    }

    /**
     * Immediately stop current speech playback, clear all pending speech announcements,
     * and cancel any pending 3-second inter-alert delay, while preserving visible advisory
     * text, translated paragraph, logs, drive state, and Voice Alerts checkbox.
     */
    function stopAll(reasonText) {
      queueEpoch += 1;
      activeJobId = null;
      lastCompletedAutoAtMs = 0;
      speechQueue.length = 0;

      if (pendingSpeakTimer) {
        clearTimeout(pendingSpeakTimer);
        pendingSpeakTimer = null;
      }
      if (activeFetchController) {
        try {
          activeFetchController.abort();
        } catch (_) {}
        activeFetchController = null;
      }
      _resolveGapWait();
      _cleanupBrowserUtterance();
      _cleanupAudioElement();
      _resolveActiveWait();
      _syncStopButton(false);

      if (reasonText) {
        _setStatus(reasonText, "warn");
      }
    }

    async function loadLanguageCatalog() {
      try {
        const resp = await fetch("/api/voice/languages");
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        const data = await resp.json();
        const serverList = Array.isArray(data.languages) ? data.languages : [];
        const byCode = new Map(serverList.map((item) => [item.code, item]));
        const filtered = DRIVER_LANGUAGE_CODES.map((c) => byCode.get(c)).filter(Boolean);
        if (filtered.length === DRIVER_LANGUAGE_CODES.length) {
          languages = filtered;
        }
      } catch (_) {
        // Keep FALLBACK_LANGUAGES cleanly
      }
      if (!DRIVER_LANGUAGE_CODES.includes(selectedLangCode)) {
        selectedLangCode = "en";
      }
      renderLanguageOptions();
      renderVoiceOptions();
    }

    function _normalizeRegionalDigitsToAscii(text) {
      // Converts Devanagari, Bengali/Assamese, Gurmukhi, Gujarati, Odia, Tamil, Telugu, Kannada, Malayalam, Arabic-Indic, and Meitei Mayek digits
      const bases = [0x0966, 0x09e6, 0x0a66, 0x0ae6, 0x0b66, 0x0be6, 0x0c66, 0x0ce6, 0x0d66, 0x0660, 0x06f0, 0xabf0];
      let out = String(text || "");
      for (const base of bases) {
        const rangeRe = new RegExp(`[${String.fromCharCode(base)}-${String.fromCharCode(base + 9)}]`, "g");
        out = out.replace(rangeRe, (ch) => String(ch.charCodeAt(0) - base));
      }
      return out;
    }

    function _hasExactSourceNumbers(sourceText, translatedText) {
      const srcNums = String(sourceText || "").match(/\d+(?:\.\d+)?/g) || [];
      if (srcNums.length === 0) return true;
      const dstNums = new Set(_normalizeRegionalDigitsToAscii(translatedText).match(/\d+(?:\.\d+)?/g) || []);
      return srcNums.every((n) => dstNums.has(n));
    }

    async function _localizeAdvisory(sourceText, langCode, signal) {
      const cacheKey = `${langCode}:${sourceText}`;
      if (localizationCache.has(cacheKey)) {
        return { ...localizationCache.get(cacheKey), cache_hit: true };
      }

      const attempts = ["driver_sim_v2", `driver_sim_retry_${langCode}`];
      let lastData = null;
      for (let i = 0; i < attempts.length; i++) {
        const resp = await fetch("/api/voice/localize", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal,
          body: JSON.stringify({
            text: sourceText,
            target_language: langCode,
            session_id: attempts[i],
          }),
        });
        const data = await resp.json().catch(() => ({}));
        if (!resp.ok) {
          throw new Error(data.error || `Translation failed (HTTP ${resp.status}).`);
        }
        lastData = data;
        if (langCode === "en" || _hasExactSourceNumbers(sourceText, data.translated_text)) {
          localizationCache.set(cacheKey, data);
          return data;
        }
      }
      throw new Error(
        `Numeric fidelity guard rejected ${langCode} translation because advisory digits did not match source values.`
      );
    }

    function _renderLocalizedPreview(localized, engineNote) {
      const wrap = document.getElementById("drvLocalizedPreviewWrap");
      const badgeEl = document.getElementById("drvLocalizedLangLabel");
      const stateEl = document.getElementById("drvLocalizedEngineLabel");
      const textEl = document.getElementById("drvLocalizedPreview");
      if (!wrap || !textEl) return;

      if (!localized || localized.target_language === "en") {
        wrap.hidden = true;
        textEl.textContent = "";
        return;
      }
      wrap.hidden = false;
      if (badgeEl) {
        badgeEl.textContent = `${localized.native_name} (${localized.english_name} • ${localized.locale})`;
      }
      if (stateEl) {
        stateEl.textContent = engineNote || (localized.cache_hit ? "Cached translation" : "Translated");
      }
      textEl.dir = localized.direction === "rtl" ? "rtl" : "ltr";
      textEl.textContent = localized.translated_text;
    }

    function syncPreviewLocalization(sourceText) {
      const lang = getSelectedLanguage();
      if (!lang || lang.code === "en" || !sourceText) {
        if (activePreviewController) {
          try {
            activePreviewController.abort();
          } catch (_) {}
          activePreviewController = null;
        }
        _renderLocalizedPreview(null);
        return;
      }

      if (previewDebounceTimer) {
        clearTimeout(previewDebounceTimer);
        previewDebounceTimer = null;
      }

      const cachedKey = `${lang.code}:${sourceText}`;
      if (localizationCache.has(cachedKey)) {
        _renderLocalizedPreview(localizationCache.get(cachedKey), "Cached translation");
        return;
      }

      const myLangCode = lang.code;
      const debounceMs = isPlaying ? 600 : 160;
      previewDebounceTimer = setTimeout(async () => {
        if (activePreviewController) {
          try {
            activePreviewController.abort();
          } catch (_) {}
        }
        const ctrl = new AbortController();
        activePreviewController = ctrl;
        try {
          const localized = await _localizeAdvisory(sourceText, myLangCode, ctrl.signal);
          if (ctrl.signal.aborted || getSelectedLanguage().code !== myLangCode) return;
          if (sourceText === lastPreviewEnglishText) {
            _renderLocalizedPreview(localized, _hasCompatibleVoice(lang) ? "Synchronized" : "Text only");
          }
        } catch (err) {
          if (err && err.name === "AbortError") return;
          if (getSelectedLanguage().code === myLangCode) {
            _setStatus(`Translation unavailable for ${lang.english_name}: ${err.message}`, "error");
          }
        } finally {
          if (activePreviewController === ctrl) activePreviewController = null;
        }
      }, 160);
    }

    function _speakBrowserAndWait(spokenText, chosenVoice, lang, myEpoch, myJobId, isPreview) {
      return new Promise((resolve) => {
        if (myEpoch !== queueEpoch || !browserSpeechSupported) {
          resolve();
          return;
        }
        let settled = false;
        const finish = () => {
          if (settled) return;
          settled = true;
          if (activeWaitResolver === finish) activeWaitResolver = null;
          if (activeUtterance === utter) activeUtterance = null;
          resolve();
        };
        activeWaitResolver = finish;

        const utter = new SpeechSynthesisUtterance(spokenText);
        utter.voice = chosenVoice;
        utter.lang = chosenVoice.lang || lang.locale;
        utter.rate = Math.max(0.7, Math.min(1.5, speechRate));
        utter.pitch = 1.0;
        activeUtterance = utter;

        utter.onstart = () => {
          if (myEpoch !== queueEpoch || activeJobId !== myJobId) return;
          _setStatus(
            isPreview
              ? `Previewing full advisory in ${lang.native_name} (${chosenVoice.name})...`
              : `Announcing ${spokenText} (${lang.native_name})...`,
            "info"
          );
        };
        utter.onend = () => finish();
        utter.onerror = () => finish();

        pendingSpeakTimer = setTimeout(() => {
          pendingSpeakTimer = null;
          if (settled || myEpoch !== queueEpoch || activeJobId !== myJobId) {
            finish();
            return;
          }
          if (!isPreview && !document.getElementById("drvVoiceToggle")?.checked) {
            finish();
            return;
          }
          try {
            window.speechSynthesis.speak(utter);
          } catch (_) {
            finish();
          }
        }, 20);
      });
    }

    async function _playAudioAndWait(blob, lang, engineHdr, myEpoch, myJobId, isPreview, spokenLabel) {
      if (myEpoch !== queueEpoch || activeJobId !== myJobId) return;
      _cleanupAudioElement();
      activeAudioUrl = URL.createObjectURL(blob);
      const audio = new Audio(activeAudioUrl);
      audio.playbackRate = Math.max(0.7, Math.min(1.5, speechRate));
      activeAudio = audio;

      await new Promise((resolve) => {
        let settled = false;
        const finish = () => {
          if (settled) return;
          settled = true;
          if (activeWaitResolver === finish) activeWaitResolver = null;
          if (activeAudio === audio) _cleanupAudioElement();
          resolve();
        };
        activeWaitResolver = finish;

        audio.onplay = () => {
          if (myEpoch !== queueEpoch || activeJobId !== myJobId) {
            try {
              audio.pause();
            } catch (_) {}
            finish();
            return;
          }
          _setStatus(
            isPreview
              ? `Previewing full advisory in ${lang.native_name} (${engineHdr})...`
              : `Announcing ${spokenLabel} (${lang.native_name}, ${engineHdr})...`,
            "info"
          );
        };
        audio.onended = () => finish();
        audio.onerror = () => {
          if (myEpoch === queueEpoch) {
            _setStatus(`Audio playback blocked or failed for ${lang.english_name}.`, "error");
          }
          finish();
        };

        try {
          const playPromise = audio.play();
          if (playPromise && typeof playPromise.catch === "function") {
            playPromise.catch((err) => {
              if (myEpoch === queueEpoch && err && err.name !== "AbortError") {
                _setStatus(`Audio playback blocked or failed for ${lang.english_name}.`, "error");
              }
              finish();
            });
          }
        } catch (_) {
          finish();
        }
      });
    }

    async function _executeSpeechJob(job) {
      const isPreview = job.kind === "preview";
      const myEpoch = job.epoch;
      const myJobId = job.id;
      const lang = getSelectedLanguage();

      if (!job.text || !lang || myEpoch !== queueEpoch) return false;
      if (!isPreview && !document.getElementById("drvVoiceToggle")?.checked) return false;

      const compatBrowserEarly = getCompatibleBrowserVoices(lang);
      const hasVoiceEarly =
        compatBrowserEarly.length > 0 || Boolean(lang.voice_support?.backend_tts_supported);
      if (!isPreview && (!hasVoiceEarly || !selectedVoiceKey)) {
        _setStatus(
          `No compatible voice for ${lang.native_name} (${lang.english_name}, ${lang.locale}). Speed alert displayed as text only.`,
          "warn"
        );
        return false;
      }

      activeJobId = myJobId;
      const ctrl = new AbortController();
      activeFetchController = ctrl;
      _syncStopButton(true);

      let completedPlayback = false;
      try {
        if (lang.code !== "en") {
          _setStatus(
            isPreview
              ? `Translating preview to ${lang.native_name}...`
              : `Translating speed alert to ${lang.native_name}...`,
            "info"
          );
        }

        const localized = await _localizeAdvisory(job.text, lang.code, ctrl.signal);

        if (myEpoch !== queueEpoch || activeJobId !== myJobId || ctrl.signal.aborted) {
          return false;
        }
        if (!isPreview && !document.getElementById("drvVoiceToggle")?.checked) {
          return false;
        }

        // Only full manual previews update the localized full-paragraph preview box
        if (isPreview) {
          _renderLocalizedPreview(localized, "Manual preview");
        }

        const compatBrowser = getCompatibleBrowserVoices(lang);
        const hasVoice = compatBrowser.length > 0 || Boolean(lang.voice_support?.backend_tts_supported);
        if (!hasVoice || !selectedVoiceKey) {
          _setStatus(
            `Translated into ${lang.native_name} (${lang.english_name}). Voice audio unavailable: no compatible voice for ${lang.locale}.`,
            "warn"
          );
          return false;
        }

        if (selectedVoiceKey.startsWith("browser:") && browserSpeechSupported) {
          const uri = selectedVoiceKey.slice("browser:".length);
          const chosen = compatBrowser.find((v) => (v.voiceURI || v.name) === uri) || compatBrowser[0];
          if (!chosen) {
            _setStatus(`No compatible browser voice found for ${lang.english_name}.`, "warn");
            return false;
          }
          await _speakBrowserAndWait(localized.spoken_text, chosen, lang, myEpoch, myJobId, isPreview);
          completedPlayback = myEpoch === queueEpoch && activeJobId === myJobId;
          return completedPlayback;
        }

        const voiceId = selectedVoiceKey.startsWith("backend:")
          ? selectedVoiceKey.slice("backend:".length)
          : null;
        _setStatus(
          isPreview
            ? `Synthesizing full preview in ${lang.native_name}...`
            : `Synthesizing ${job.speedLabel || job.text} in ${lang.native_name}...`,
          "info"
        );

        const synthResp = await fetch("/api/voice/synthesize", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal: ctrl.signal,
          body: JSON.stringify({
            text: localized.spoken_text,
            language: lang.code,
            voice_id: voiceId,
            rate: speechRate,
          }),
        });

        if (myEpoch !== queueEpoch || activeJobId !== myJobId || ctrl.signal.aborted) {
          return false;
        }
        if (!synthResp.ok) {
          const errData = await synthResp.json().catch(() => ({}));
          throw new Error(errData.error || `Speech synthesis failed (HTTP ${synthResp.status}).`);
        }

        const blob = await synthResp.blob();
        if (myEpoch !== queueEpoch || activeJobId !== myJobId || ctrl.signal.aborted) {
          return false;
        }
        if (!isPreview && !document.getElementById("drvVoiceToggle")?.checked) {
          return false;
        }

        const engineHdr = synthResp.headers.get("X-TTS-Engine") || "backend";
        await _playAudioAndWait(
          blob,
          lang,
          engineHdr,
          myEpoch,
          myJobId,
          isPreview,
          job.speedLabel || localized.translated_text
        );
        completedPlayback = myEpoch === queueEpoch && activeJobId === myJobId;
        return completedPlayback;
      } catch (err) {
        if (err && err.name === "AbortError") {
          return false;
        }
        if (myEpoch === queueEpoch) {
          _setStatus(`Advisory voice error (${lang.english_name}): ${err.message}`, "error");
        }
        return false;
      } finally {
        if (activeFetchController === ctrl) {
          activeFetchController = null;
        }
        if (activeJobId === myJobId) {
          activeJobId = null;
        }
      }
    }

    async function _drainQueue() {
      if (isProcessingQueue) return;
      isProcessingQueue = true;
      _syncStopButton(true);
      try {
        while (speechQueue.length > 0) {
          const item = speechQueue.shift();
          if (!item || item.epoch !== queueEpoch) continue;
          if (item.kind === "speed" && !document.getElementById("drvVoiceToggle")?.checked) {
            continue;
          }

          // Enforce exact 3-second silent interval after previous completed speed announcement
          if (item.kind === "speed" && lastCompletedAutoAtMs > 0) {
            const elapsedMs = Date.now() - lastCompletedAutoAtMs;
            const remainingGapMs = INTER_ALERT_GAP_MS - elapsedMs;
            if (remainingGapMs > 0) {
              _setStatus(
                `Next speed alert in ${(remainingGapMs / 1000).toFixed(1)}s (${speechQueue.length + 1} queued)...`,
                "info"
              );
              await _waitInterAlertGap(remainingGapMs, item.epoch);
              if (item.epoch !== queueEpoch) continue;
              if (!document.getElementById("drvVoiceToggle")?.checked) continue;
            }
          }

          const didComplete = await _executeSpeechJob(item);
          if (item.kind === "speed" && didComplete && item.epoch === queueEpoch) {
            lastCompletedAutoAtMs = Date.now();
          }
        }
      } finally {
        isProcessingQueue = false;
        if (speechQueue.length === 0) {
          _syncStopButton(false);
        } else {
          _drainQueue();
        }
      }
    }

    /**
     * Enqueue a speed-only announcement during simulated driving (FIFO, completes each item).
     */
    function enqueueSpeedAnnouncement(speedText, speedLabel) {
      if (!speedText) return null;
      if (!document.getElementById("drvVoiceToggle")?.checked) {
        return null;
      }

      jobSeq += 1;
      const job = {
        id: `drv_spd_${jobSeq}`,
        epoch: queueEpoch,
        kind: "speed",
        text: speedText,
        speedLabel: speedLabel || speedText,
      };
      speechQueue.push(job);
      _syncStopButton(true);
      return _drainQueue().then(() => job.id);
    }

    /**
     * Cancel ongoing automatic speech & pending queue, then read full advisory paragraph on manual Preview click.
     */
    function speakManualPreview(fullParagraphText) {
      if (!fullParagraphText) return Promise.resolve(null);
      if (previewDebounceTimer) {
        clearTimeout(previewDebounceTimer);
        previewDebounceTimer = null;
      }
      if (activePreviewController) {
        try {
          activePreviewController.abort();
        } catch (_) {}
        activePreviewController = null;
      }

      stopAll();
      jobSeq += 1;
      const job = {
        id: `drv_prev_${jobSeq}`,
        epoch: queueEpoch,
        kind: "preview",
        text: fullParagraphText,
      };
      speechQueue.push(job);
      _syncStopButton(true);
      return _drainQueue().then(() => job.id);
    }

    function initControls() {
      _loadPrefs();
      refreshBrowserVoices();
      if (browserSpeechSupported) {
        const onVoicesChanged = () => {
          refreshBrowserVoices();
          renderLanguageOptions();
          renderVoiceOptions();
        };
        if (typeof window.speechSynthesis.addEventListener === "function") {
          window.speechSynthesis.addEventListener("voiceschanged", onVoicesChanged);
        } else {
          window.speechSynthesis.onvoiceschanged = onVoicesChanged;
        }
      }

      const langSelect = document.getElementById("drvLangSelect");
      const voiceSelect = document.getElementById("drvVoiceSelect");
      const rateSelect = document.getElementById("drvVoiceRate");
      const stopBtn = document.getElementById("drvStopVoiceBtn");
      const voiceToggle = document.getElementById("drvVoiceToggle");

      if (langSelect) {
        langSelect.addEventListener("change", () => {
          const val = langSelect.value;
          if (!DRIVER_LANGUAGE_CODES.includes(val)) return;
          selectedLangCode = val;
          selectedVoiceKey = "";
          _savePrefs();
          renderVoiceOptions();
          // Keep preview synchronized with newly chosen language without breaking simulation state
          syncPreviewLocalization(lastPreviewEnglishText);
        });
      }

      if (voiceSelect) {
        voiceSelect.addEventListener("change", () => {
          selectedVoiceKey = voiceSelect.value;
          _savePrefs();
        });
      }

      if (rateSelect) {
        rateSelect.value = String(speechRate);
        rateSelect.addEventListener("change", () => {
          const r = parseFloat(rateSelect.value);
          speechRate = Number.isFinite(r) ? Math.min(1.5, Math.max(0.7, r)) : 1.0;
          if (activeAudio) activeAudio.playbackRate = speechRate;
          _savePrefs();
        });
      }

      if (stopBtn) {
        stopBtn.addEventListener("click", () => {
          stopAll("Speech silenced by driver.");
        });
      }

      if (voiceToggle) {
        voiceToggle.addEventListener("change", () => {
          if (!voiceToggle.checked) {
            stopAll("Voice alerts disabled — displaying text advisories only.");
          } else {
            renderVoiceOptions();
          }
        });
      }

      renderLanguageOptions();
      renderVoiceOptions();
      loadLanguageCatalog();
    }

    function getState() {
      const lang = getSelectedLanguage();
      return {
        languageCode: lang?.code || "en",
        languageName: lang?.english_name || "English",
        voiceKey: selectedVoiceKey,
        rate: speechRate,
        epoch: queueEpoch,
        queuedCount: speechQueue.length,
        activeJobId,
        isSpeaking: isBusy,
        isProcessingQueue,
        supportedCodes: languages.map((l) => l.code),
      };
    }

    return {
      initControls,
      enqueueSpeedAnnouncement,
      speakManualPreview,
      syncPreviewLocalization,
      stopAll,
      getSelectedLanguage,
      getState,
    };
  })();

  function _escapeHtml(str) {
    return String(str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function _describeConditionPhrase(wCtx) {
    if (!wCtx) return "";
    const flags = wCtx.flags || {};
    const isSim = Boolean(wCtx.is_simulated);
    const isLive = Boolean(wCtx.is_live);
    const prefix = isSim ? "simulated " : isLive ? "live " : "";

    const parts = [];
    if (flags.is_wet) {
      if (isLive && wCtx.rain_mm != null && wCtx.rain_mm > 0) {
        parts.push(`live wet road conditions with ${wCtx.rain_mm} millimetres rain`);
      } else {
        parts.push(`${prefix}wet road conditions`);
      }
    }
    if (flags.is_fog) {
      if (wCtx.visibility_m != null && wCtx.visibility_m < 1000) {
        parts.push(`${prefix}fog with ${Math.round(wCtx.visibility_m)} metres visibility`);
      } else {
        parts.push(`${prefix}low visibility fog`);
      }
    }
    if (flags.is_night) {
      parts.push(`${prefix}night-time driving`);
    }

    if (parts.length === 0) {
      if (isSim) return "simulated dry daylight";
      if (isLive) return "live clear conditions";
      return "";
    }
    if (parts.length === 1) return parts[0];
    if (parts.length === 2) return `${parts[0]} and ${parts[1]}`;
    return `${parts[0]}, ${parts[1]}, and ${parts[2]}`;
  }

  /**
   * Build a condition-aware voice advisory grounded strictly in actual segment attributes
   * and active weather/lighting scenario metadata.
   */
  function buildContextualAdvisory(seg, distM, wCtx) {
    if (!seg) {
      return {
        text: "No segment data loaded.",
        fingerprint: "empty",
        hazardCount: 0,
      };
    }

    const hazards = [];
    const hazardCodes = [];
    const minR = seg.min_curve_radius_m;

    if (minR !== null && minR !== undefined) {
      if (minR < 55) {
        hazards.push(`very sharp bend, radius ${Math.round(minR)} metres`);
        hazardCodes.push("hairpin");
      } else if (minR < 140) {
        hazards.push(`sharp curve, radius ${Math.round(minR)} metres`);
        hazardCodes.push("sharp_curve");
      } else if (minR < 260) {
        hazards.push(`moderate curve, radius ${Math.round(minR)} metres`);
        hazardCodes.push("mod_curve");
      }
    }

    if (seg.sharp_bend_after_straight) {
      hazards.push("sudden bend following a straight approach");
      hazardCodes.push("bend_after_straight");
    }

    const grad = seg.gradient_pct;
    if (grad !== null && grad !== undefined) {
      if (seg.curve_after_descent) {
        hazards.push(`curve after ${Math.abs(grad).toFixed(1)} percent downhill slope`);
        hazardCodes.push("curve_descent");
      } else if (seg.curve_near_crest) {
        hazards.push("curve near a vertical crest");
        hazardCodes.push("crest_curve");
      } else if (grad <= -5.0) {
        hazards.push(`steep ${Math.abs(grad).toFixed(1)} percent downhill gradient`);
        hazardCodes.push("steep_down");
      } else if (grad >= 6.0) {
        hazards.push(`steep ${grad.toFixed(1)} percent uphill gradient`);
        hazardCodes.push("steep_up");
      }
    }

    if (seg.nearest_junction_m !== null && seg.nearest_junction_m !== undefined && seg.nearest_junction_m <= 60) {
      if ((seg.junctions_within_100m || 0) >= 2) {
        hazards.push("multiple junctions within 100 metres");
      } else {
        hazards.push(`junction within ${Math.round(seg.nearest_junction_m)} metres`);
      }
      hazardCodes.push("junction");
    }

    if (seg.nearest_settlement_m !== null && seg.nearest_settlement_m !== undefined && seg.nearest_settlement_m <= 250) {
      const sName = seg.nearest_settlement_name ? `near ${seg.nearest_settlement_name}` : "near a mapped settlement";
      hazards.push(`village zone ${sName}, watch for pedestrians and slow traffic`);
      hazardCodes.push("settlement");
    }

    const condPhrase = _describeConditionPhrase(wCtx);
    const flags = wCtx?.flags || {};
    const hasAdverseCond = Boolean(flags.is_wet || flags.is_fog || flags.is_night);

    const segTag = seg.segment_id ? ` (${seg.segment_id})` : "";
    const roadLabel = seg.road_name || (distM === 0 ? "current segment" : "the road ahead");
    const leadLocation =
      distM === null || distM === undefined
        ? `Upcoming hazard on ${roadLabel}${segTag}`
        : distM > 0
        ? `In ${Math.round(distM)} metres on ${roadLabel}${segTag}`
        : `On ${roadLabel}${segTag}`;

    let hazardSentence = "";
    if (hazards.length === 0) {
      hazardSentence = hasAdverseCond
        ? `${leadLocation}, gentle alignment under ${condPhrase}.`
        : `${leadLocation}, gentle alignment with no mapped roadside hazards.`;
    } else {
      const combined = hazards.slice(0, 3).join(", ");
      hazardSentence = hasAdverseCond
        ? `${leadLocation}: ${combined}, under ${condPhrase}.`
        : `${leadLocation}: ${combined}${condPhrase ? ` in ${condPhrase}` : ""}.`;
    }

    let advisoryClause = "";
    if (seg.advisory_speed_kmh != null) {
      const postedNote =
        seg.posted_maxspeed_kmh != null
          ? `, within the ${seg.posted_maxspeed_kmh} kilometres per hour posted limit`
          : "";
      advisoryClause = `Informational advisory: ${seg.advisory_speed_kmh} kilometres per hour${postedNote} (not a certified safe speed).`;
    } else {
      advisoryClause = "Informational speed advisory withheld due to incomplete geometry; proceed with caution.";
    }

    const condKey = `${wCtx?.mode || "live"}:${flags.is_wet ? 1 : 0}${flags.is_fog ? 1 : 0}${flags.is_night ? 1 : 0}`;
    const fingerprint = `${hazardCodes.join("+") || "clear"}|${seg.advisory_speed_kmh ?? "none"}|${condKey}`;

    return {
      text: `${hazardSentence} ${advisoryClause}`,
      fingerprint,
      hazardCount: hazards.length,
    };
  }

  function init(onStepSegment) {
    onStepCallback = onStepSegment;
    if (initialized) return;
    initialized = true;

    DriverSpeechManager.initControls();

    document.getElementById("drvPlayPauseBtn").addEventListener("click", togglePlay);
    document.getElementById("drvResetBtn").addEventListener("click", resetDrive);
    document.getElementById("drvSeekSlider").addEventListener("input", (e) => {
      const idx = parseInt(e.target.value, 10) || 0;
      pauseDrive();
      setPosition(idx, false);
    });
    document.getElementById("drvTestVoiceBtn").addEventListener("click", previewCurrentAdvisory);
  }

  function _haversineMeters(lat1, lon1, lat2, lon2) {
    const R = 6371000.0;
    const toRad = (deg) => (deg * Math.PI) / 180.0;
    const p1 = toRad(lat1);
    const p2 = toRad(lat2);
    const dp = toRad(lat2 - lat1);
    const dl = toRad(lon2 - lon1);
    const a =
      Math.sin(dp / 2) * Math.sin(dp / 2) +
      Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) * Math.sin(dl / 2);
    return 2.0 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1.0 - a));
  }

  function _parseValidCoords(rawCoords) {
    if (!Array.isArray(rawCoords) || rawCoords.length < 2) return null;
    const out = [];
    for (let i = 0; i < rawCoords.length; i++) {
      const pt = rawCoords[i];
      if (!Array.isArray(pt) || pt.length < 2) return null;
      const lon = Number(pt[0]);
      const lat = Number(pt[1]);
      if (
        !Number.isFinite(lat) ||
        !Number.isFinite(lon) ||
        lat < -90 ||
        lat > 90 ||
        lon < -180 ||
        lon > 180
      ) {
        return null;
      }
      out.push([lat, lon]);
    }
    return out;
  }

  function _buildRoadNetworkIndex(segs) {
    const built = [];
    let runningPolyChainage = 0;

    for (let i = 0; i < segs.length; i++) {
      const seg = segs[i] || {};
      const coordsLatLon = _parseValidCoords(seg.coordinates_geojson);
      const cumVertexDistM = [];
      let polyLengthM = 0;

      if (coordsLatLon) {
        cumVertexDistM.push(0);
        for (let k = 1; k < coordsLatLon.length; k++) {
          polyLengthM += _haversineMeters(
            coordsLatLon[k - 1][0],
            coordsLatLon[k - 1][1],
            coordsLatLon[k][0],
            coordsLatLon[k][1]
          );
          cumVertexDistM.push(polyLengthM);
        }
      }

      const rawStart = seg.start_chainage_m;
      const rawEnd = seg.end_chainage_m;
      const rawLen = seg.length_m;
      const startFinite = rawStart !== null && rawStart !== undefined && Number.isFinite(Number(rawStart));
      const endFinite = rawEnd !== null && rawEnd !== undefined && Number.isFinite(Number(rawEnd));
      const lenFinite = rawLen !== null && rawLen !== undefined && Number.isFinite(Number(rawLen));
      const expStart = startFinite ? Number(rawStart) : null;
      const expEnd = endFinite ? Number(rawEnd) : null;
      const expLen = lenFinite ? Number(rawLen) : null;

      const hasExplicitChain =
        expStart !== null &&
        expEnd !== null &&
        expStart >= 0 &&
        expEnd > expStart &&
        (expLen === null || (expLen > 0 && Math.abs(expEnd - expStart - expLen) <= 10));

      const hasCoords = Boolean(coordsLatLon && polyLengthM > 1);
      const geomConsistent =
        hasCoords &&
        (expLen === null ||
          (expLen > 0 && Math.abs(polyLengthM - expLen) <= Math.max(60, expLen * 0.35)));

      let connectedFromPrev = i === 0;
      if (i > 0) {
        const prev = built[i - 1];
        if (prev.networkValid && geomConsistent) {
          const prevEndPt = prev.coordsLatLon[prev.coordsLatLon.length - 1];
          const curStartPt = coordsLatLon[0];
          const endpointGap = _haversineMeters(
            prevEndPt[0],
            prevEndPt[1],
            curStartPt[0],
            curStartPt[1]
          );
          const chainageContiguous =
            prev.hasExplicitChain && hasExplicitChain
              ? Math.abs(expStart - prev.startChainageM - prev.segLengthM) <= 25
              : true;
          connectedFromPrev = endpointGap <= INTER_SEGMENT_GAP_MAX_M && chainageContiguous;
        } else {
          connectedFromPrev = false;
        }
      }

      const networkValid =
        geomConsistent &&
        (hasExplicitChain || i === 0 || (i > 0 && connectedFromPrev));

      const segLengthM = networkValid
        ? hasExplicitChain
          ? expEnd - expStart
          : polyLengthM
        : null;

      const startChainageM = networkValid
        ? hasExplicitChain
          ? expStart
          : runningPolyChainage
        : null;

      const endChainageM =
        networkValid && startChainageM !== null && segLengthM !== null
          ? startChainageM + segLengthM
          : null;

      if (networkValid && endChainageM !== null) {
        runningPolyChainage = endChainageM;
      } else {
        runningPolyChainage = 0;
      }

      built.push({
        hasCoords,
        coordsLatLon,
        cumVertexDistM,
        polyLengthM,
        hasExplicitChain,
        networkValid,
        connectedFromPrev,
        startChainageM,
        endChainageM,
        segLengthM,
      });
    }

    return built;
  }

  function _isFlaggedHazardSegment(seg) {
    return Boolean(
      seg &&
        (seg.risk_tier === "High" ||
          seg.risk_tier === "Elevated" ||
          (seg.advisory_speed_kmh && seg.advisory_speed_kmh <= 45))
    );
  }

  /**
   * Compute actual road-network distance (m) from the simulated vehicle position
   * (fromIdx, fromOffsetM) to the entry of segments[targetIdx].
   * Returns null if continuous road-network geometry or chainage is missing/inaccurate.
   * Never falls back to straight-line distance.
   */
  function _calculateRoadDistanceM(fromIdx, fromOffsetM, targetIdx) {
    if (
      fromIdx < 0 ||
      targetIdx < 0 ||
      fromIdx >= segments.length ||
      targetIdx >= segments.length ||
      targetIdx < fromIdx
    ) {
      return null;
    }
    if (targetIdx === fromIdx) return 0;

    const fromNet = netSegments[fromIdx];
    const targetNet = netSegments[targetIdx];
    if (!fromNet?.networkValid || !targetNet?.networkValid) return null;

    for (let k = fromIdx + 1; k <= targetIdx; k++) {
      if (!netSegments[k]?.networkValid || !netSegments[k]?.connectedFromPrev) {
        return null;
      }
    }

    const clampedOffset = Math.max(0, Math.min(fromOffsetM, fromNet.segLengthM));
    let totalDistM = fromNet.segLengthM - clampedOffset;
    for (let k = fromIdx + 1; k < targetIdx; k++) {
      totalDistM += netSegments[k].segLengthM;
    }
    return Math.max(1, Math.round(totalDistM));
  }

  function _interpolateVehicleLatLng(idx, offsetM) {
    const net = netSegments[idx];
    const seg = segments[idx];
    if (net?.hasCoords && net.cumVertexDistM.length >= 2 && net.polyLengthM > 0) {
      const refLen = net.segLengthM && net.segLengthM > 0 ? net.segLengthM : net.polyLengthM;
      const frac = Math.max(0, Math.min(1, offsetM / refLen));
      const targetD = frac * net.polyLengthM;

      for (let k = 1; k < net.cumVertexDistM.length; k++) {
        const dPrev = net.cumVertexDistM[k - 1];
        const dNext = net.cumVertexDistM[k];
        if (targetD <= dNext || k === net.cumVertexDistM.length - 1) {
          const span = dNext - dPrev;
          const t = span > 0 ? Math.max(0, Math.min(1, (targetD - dPrev) / span)) : 0;
          const p0 = net.coordsLatLon[k - 1];
          const p1 = net.coordsLatLon[k];
          return [p0[0] + (p1[0] - p0[0]) * t, p0[1] + (p1[1] - p0[1]) * t];
        }
      }
    }
    if (Array.isArray(seg?.midpoint) && seg.midpoint.length === 2) {
      return [seg.midpoint[0], seg.midpoint[1]];
    }
    return null;
  }

  function _resolveUpcomingHazards(fromIdx, fromOffsetM) {
    const upcoming = [];
    let clearRangeM = null;
    const fromNet = netSegments[fromIdx];

    if (fromNet?.networkValid) {
      clearRangeM = Math.max(0, Math.round(fromNet.segLengthM - Math.min(fromOffsetM, fromNet.segLengthM)));
    }

    for (let j = fromIdx + 1; j < segments.length; j++) {
      const distM = _calculateRoadDistanceM(fromIdx, fromOffsetM, j);
      if (distM !== null) {
        if (distM > LOOKAHEAD_HORIZON_M) break;
        const jEndRemain = netSegments[j]?.segLengthM != null ? distM + netSegments[j].segLengthM : distM;
        clearRangeM = Math.min(LOOKAHEAD_HORIZON_M, Math.round(jEndRemain));
        if (_isFlaggedHazardSegment(segments[j])) {
          upcoming.push({ segment: segments[j], index: j, distM });
        }
      } else {
        if (j > fromIdx + LOOKAHEAD_FALLBACK_SEGMENTS) break;
        if (_isFlaggedHazardSegment(segments[j])) {
          upcoming.push({ segment: segments[j], index: j, distM: null });
        }
      }
    }

    return {
      primary: upcoming[0] || null,
      upcoming,
      clearRangeM,
    };
  }

  function buildSpeedAnnouncementText(seg) {
    if (!seg || seg.advisory_speed_kmh == null) return null;
    const speed = Math.round(Number(seg.advisory_speed_kmh));
    if (!Number.isFinite(speed) || speed <= 0) return null;
    return `${speed} kilometres per hour.`;
  }

  function previewCurrentAdvisory() {
    if (!segments.length) return;
    const { primary } = _resolveUpcomingHazards(currentIndex, vehicleOffsetM);
    const targetSeg = primary ? primary.segment : segments[currentIndex];
    const distM = primary ? primary.distM : 0;
    const built = buildContextualAdvisory(targetSeg, distM, weatherContext);
    _updateSpeechPreview(built.text, false);
    DriverSpeechManager.speakManualPreview(built.text);
  }

  function _updateSpeechPreview(text, triggerPreviewSync) {
    lastPreviewEnglishText = text || "";
    const el = document.getElementById("drvSpeechPreview");
    if (el) el.textContent = text;
    if (triggerPreviewSync !== false) {
      DriverSpeechManager.syncPreviewLocalization(lastPreviewEnglishText);
    }
  }

  function loadCorridor(corridorData) {
    pauseDrive();
    DriverSpeechManager.stopAll();
    corridorMeta = corridorData;
    weatherContext = corridorData.weather_context || null;
    segments = corridorData.segments || [];
    netSegments = _buildRoadNetworkIndex(segments);
    currentIndex = 0;
    vehicleOffsetM = 0;
    lastReportedSegmentId = null;
    alertedHazards.clear();

    const slider = document.getElementById("drvSeekSlider");
    slider.min = 0;
    slider.max = Math.max(0, segments.length - 1);
    slider.value = 0;

    const totalKm = (corridorData.summary?.total_length_km || 0).toFixed(2);
    document.getElementById("drvTotalKmLabel").textContent = `${totalKm} km`;
    document.getElementById("drvAlertLog").innerHTML =
      '<li class="log-empty">Start simulated drive to log proactive advance warnings.</li>';

    if (segments.length > 0) {
      setPosition(0, false, 0);
    }
  }

  function togglePlay() {
    if (isPlaying) {
      pauseDrive();
    } else {
      startDrive();
    }
  }

  function startDrive() {
    if (!segments.length) return;
    if (currentIndex >= segments.length - 1) {
      const lastLen = netSegments[currentIndex]?.segLengthM;
      if (!lastLen || vehicleOffsetM >= lastLen - 1) {
        currentIndex = 0;
        vehicleOffsetM = 0;
        alertedHazards.clear();
      }
    }
    isPlaying = true;
    document.getElementById("drvPlayPauseBtn").textContent = "Pause Drive";
    _scheduleTick();
  }

  function pauseDrive() {
    isPlaying = false;
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    const btn = document.getElementById("drvPlayPauseBtn");
    if (btn) btn.textContent = "Start Simulated Drive";
  }

  function resetDrive() {
    pauseDrive();
    DriverSpeechManager.stopAll();
    vehicleOffsetM = 0;
    lastReportedSegmentId = null;
    alertedHazards.clear();
    document.getElementById("drvAlertLog").innerHTML =
      '<li class="log-empty">Drive reset. Press Start to simulate corridor run.</li>';
    if (segments.length > 0) {
      setPosition(0, false, 0);
    }
  }

  function _advanceVehicleStep() {
    if (!segments.length) return false;
    const curNet = netSegments[currentIndex];
    if (!curNet?.networkValid || !curNet.segLengthM || curNet.segLengthM <= 0) {
      if (currentIndex < segments.length - 1) {
        setPosition(currentIndex + 1, true, 0);
        return true;
      }
      return false;
    }

    let idx = currentIndex;
    let offset = vehicleOffsetM + DRIVE_STEP_M;
    while (idx < segments.length - 1) {
      const segLen = netSegments[idx]?.segLengthM;
      if (!segLen || segLen <= 0) {
        idx += 1;
        offset = 0;
        break;
      }
      if (offset < segLen) break;
      offset -= segLen;
      idx += 1;
    }

    const endNet = netSegments[idx];
    if (idx >= segments.length - 1 && endNet?.segLengthM && offset >= endNet.segLengthM) {
      setPosition(idx, true, endNet.segLengthM);
      return false;
    }

    setPosition(idx, true, offset);
    return idx < segments.length - 1 || (endNet?.segLengthM ? offset < endNet.segLengthM : false);
  }

  function _scheduleTick() {
    if (!isPlaying) return;
    const mult = Number(document.getElementById("drvSpeedMultiplier").value || 2);
    const delayMs = Math.max(200, Math.round(520 / mult));
    timer = setTimeout(() => {
      if (!isPlaying) return;
      const canContinue = _advanceVehicleStep();
      if (canContinue && isPlaying) {
        _scheduleTick();
      } else {
        pauseDrive();
      }
    }, delayMs);
  }

  function setPosition(idx, triggerAlerts, offsetM) {
    if (!segments.length) return;
    const nextIndex = Math.max(0, Math.min(idx, segments.length - 1));
    const cur = segments[nextIndex];
    const curNet = netSegments[nextIndex];
    const clampedOffset =
      Number.isFinite(offsetM) && offsetM >= 0
        ? curNet?.segLengthM
          ? Math.min(offsetM, curNet.segLengthM)
          : 0
        : 0;

    currentIndex = nextIndex;
    vehicleOffsetM = clampedOffset;

    if (!triggerAlerts) {
      for (const [sid, info] of alertedHazards.entries()) {
        if (info.index >= currentIndex) {
          alertedHazards.delete(sid);
        }
      }
    }

    document.getElementById("drvSeekSlider").value = currentIndex;

    const chainageM =
      curNet?.startChainageM != null
        ? curNet.startChainageM + vehicleOffsetM
        : Number.isFinite(Number(cur.start_chainage_m))
        ? Number(cur.start_chainage_m)
        : null;
    document.getElementById("drvChainageLabel").textContent =
      chainageM !== null ? `${(chainageM / 1000).toFixed(2)} km` : "—";
    document.getElementById("drvCurrentSeg").textContent = `${cur.segment_id} • ${cur.road_name}`;
    document.getElementById("drvCurrentAdvisory").textContent =
      cur.advisory_speed_kmh != null ? `${cur.advisory_speed_kmh} km/h` : "—";

    const vehiclePos = _interpolateVehicleLatLng(currentIndex, vehicleOffsetM);
    if (vehiclePos && window.SafeCorridorMap) {
      window.SafeCorridorMap.setVehiclePosition(
        vehiclePos[0],
        vehiclePos[1],
        `${cur.segment_id} (${cur.advisory_speed_kmh || "—"} km/h)`
      );
    }
    if (onStepCallback && (!triggerAlerts || cur.segment_id !== lastReportedSegmentId)) {
      lastReportedSegmentId = cur.segment_id;
      onStepCallback(cur.segment_id);
    }

    const { primary, upcoming, clearRangeM } = _resolveUpcomingHazards(currentIndex, vehicleOffsetM);

    const card = document.getElementById("drvAlertCard");
    const badgeEl = document.getElementById("drvAlertBadge");
    const distEl = document.getElementById("drvAlertDistance");
    const speedEl = document.getElementById("drvAlertSpeed");
    const msgEl = document.getElementById("drvAlertMessage");

    card.classList.remove("alert-active", "alert-high");

    if (primary) {
      const flagged = primary.segment;
      const distM = primary.distM;
      card.classList.add(flagged.risk_tier === "High" ? "alert-high" : "alert-active");
      badgeEl.textContent = `${flagged.risk_tier.toUpperCase()} HAZARD AHEAD`;
      distEl.textContent =
        distM != null
          ? `${distM} m ahead (${flagged.segment_id})`
          : `Upcoming hazard (${flagged.segment_id})`;
      speedEl.textContent = flagged.advisory_speed_kmh != null ? `${flagged.advisory_speed_kmh} km/h` : "CAUTION";
      msgEl.textContent = flagged.explanation;

      const builtPrimary = buildContextualAdvisory(flagged, distM, weatherContext);

      // Always keep full English & localized preview paragraph synced with dynamic live distance
      _updateSpeechPreview(builtPrimary.text, true);

      if (triggerAlerts) {
        const newlyTriggered = [];
        for (const h of upcoming) {
          if (!alertedHazards.has(h.segment.segment_id)) {
            alertedHazards.set(h.segment.segment_id, { index: h.index, distM: h.distM });
            const builtH =
              h.segment.segment_id === flagged.segment_id
                ? builtPrimary
                : buildContextualAdvisory(h.segment, h.distM, weatherContext);
            newlyTriggered.push({ hazard: h, built: builtH });
          }
        }

        // Enqueue voice announcements in nearest-first FIFO order
        for (const item of newlyTriggered) {
          const speedOnlyText = buildSpeedAnnouncementText(item.hazard.segment);
          if (speedOnlyText) {
            DriverSpeechManager.enqueueSpeedAnnouncement(
              speedOnlyText,
              `${Math.round(Number(item.hazard.segment.advisory_speed_kmh))} km/h`
            );
          }
        }

        // Prepend log entries so the nearest/most immediate hazard stays at top beside the live preview
        for (let k = newlyTriggered.length - 1; k >= 0; k--) {
          const item = newlyTriggered[k];
          _appendAlertLog(item.hazard.distM, item.hazard.segment, item.built.text);
        }
      }
    } else {
      badgeEl.textContent = "LOOKAHEAD CLEAR";
      distEl.textContent =
        clearRangeM !== null
          ? clearRangeM > 0
            ? `Clear for next ${clearRangeM} m`
            : "End of corridor ahead"
          : "Monitoring ahead";
      speedEl.textContent = cur.advisory_speed_kmh != null ? `${cur.advisory_speed_kmh} km/h` : "OK";
      msgEl.textContent = cur.explanation;

      const builtCur = buildContextualAdvisory(cur, 0, weatherContext);
      _updateSpeechPreview(builtCur.text, true);
    }
  }

  function _appendAlertLog(distM, seg, spokenText) {
    const logEl = document.getElementById("drvAlertLog");
    const empty = logEl.querySelector(".log-empty");
    if (empty) empty.remove();

    const distLabel = distM != null ? `${distM} m ahead` : "Upcoming hazard";
    const li = document.createElement("li");
    li.innerHTML = `<strong class="mono">${_escapeHtml(seg.segment_id)}</strong> (${_escapeHtml(distLabel)}) — <strong>${
      seg.advisory_speed_kmh != null ? `${seg.advisory_speed_kmh} km/h` : "Caution"
    }</strong>: ${_escapeHtml(spokenText || seg.explanation)}`;
    logEl.prepend(li);
  }

  function getSimulationState() {
    const cur = segments[currentIndex] || null;
    const curNet = netSegments[currentIndex] || null;
    const { primary, upcoming, clearRangeM } = _resolveUpcomingHazards(currentIndex, vehicleOffsetM);
    const vehicleChainageM =
      curNet?.startChainageM != null ? curNet.startChainageM + vehicleOffsetM : null;
    return {
      currentIndex,
      currentSegmentId: cur?.segment_id || null,
      vehicleOffsetM,
      vehicleChainageM,
      isPlaying,
      primaryHazard: primary
        ? { segmentId: primary.segment.segment_id, distM: primary.distM }
        : null,
      upcomingHazards: upcoming.map((u) => ({
        segmentId: u.segment.segment_id,
        distM: u.distM,
      })),
      clearRangeM,
      alertedCount: alertedHazards.size,
    };
  }

  function stopSpeaking() {
    DriverSpeechManager.stopAll("Speech silenced by driver.");
  }

  return {
    init,
    loadCorridor,
    pauseDrive,
    resetDrive,
    setPosition,
    buildContextualAdvisory,
    previewCurrentAdvisory,
    stopSpeaking,
    getSimulationState,
    speechManager: DriverSpeechManager,
  };
})();
