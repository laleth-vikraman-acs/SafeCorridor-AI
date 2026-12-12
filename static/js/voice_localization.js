/**
 * SafeCorridor AI — Multilingual Indian Voice Localization & TTS Controller
 * Pipeline: Assistant response -> Language selection -> Translation -> Speech normalization -> Compatible voice -> Audio playback
 */
window.SafeCorridorVoice = (function () {
  const PREFS_STORAGE_KEY = "safecorridor_voice_prefs";

  let languages = [];
  let selectedLangCode = "en";
  let selectedVoiceKey = "";
  let speechRate = 1.0;
  let autoDetectEnabled = false;
  let browserVoices = [];

  const clientCache = new Map(); // `${lang}:${text}` -> localized payload
  const ttsSupported =
    typeof window !== "undefined" &&
    "speechSynthesis" in window &&
    typeof window.SpeechSynthesisUtterance === "function";

  let activeAudio = null;
  let activeObjectUrl = null;
  let activeMode = null; // "audio" | "browser" | null
  let isSpeaking = false;
  let isPaused = false;
  let onStateChangeCallback = null;

  function _loadPrefs() {
    try {
      const raw = window.sessionStorage.getItem(PREFS_STORAGE_KEY);
      if (!raw) return;
      const p = JSON.parse(raw);
      if (p.lang) selectedLangCode = p.lang;
      if (p.voice) selectedVoiceKey = p.voice;
      if (p.rate) speechRate = Number(p.rate) || 1.0;
      if (typeof p.autoDetect === "boolean") autoDetectEnabled = p.autoDetect;
    } catch (_) {}
  }

  function _savePrefs() {
    try {
      window.sessionStorage.setItem(
        PREFS_STORAGE_KEY,
        JSON.stringify({
          lang: selectedLangCode,
          voice: selectedVoiceKey,
          rate: speechRate,
          autoDetect: autoDetectEnabled,
        })
      );
    } catch (_) {}
  }

  function _escapeHtml(str) {
    return String(str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  async function init(onStateChange) {
    onStateChangeCallback = onStateChange;
    _loadPrefs();

    if (ttsSupported) {
      _refreshBrowserVoices();
      if (typeof window.speechSynthesis.addEventListener === "function") {
        window.speechSynthesis.addEventListener("voiceschanged", () => {
          _refreshBrowserVoices();
          _renderVoiceOptions();
        });
      }
    }

    await _loadLanguages();
    _wireControls();
    _renderLanguageButton();
    _renderLanguageList("");
    _renderVoiceOptions();
    _syncControlsState();
  }

  function _refreshBrowserVoices() {
    if (!ttsSupported) {
      browserVoices = [];
      return;
    }
    try {
      browserVoices = window.speechSynthesis.getVoices() || [];
    } catch (_) {
      browserVoices = [];
    }
  }

  async function _loadLanguages() {
    try {
      const resp = await fetch("/api/voice/languages");
      const data = await resp.json();
      languages = data.languages || [];
    } catch (_) {
      languages = [
        {
          code: "en",
          locale: "en-IN",
          native_name: "English (India)",
          english_name: "English",
          direction: "ltr",
          bcp47_prefixes: ["en"],
          edge_voices: [{ id: "en-IN-NeerjaExpressiveNeural", label: "Neerja Expressive (en-IN)" }],
          gtts_code: "en",
          voice_support: { backend_tts_supported: true, support_label: "Neural + Browser" },
        },
      ];
    }
    if (!languages.some((l) => l.code === selectedLangCode)) {
      selectedLangCode = "en";
    }
  }

  function getSelectedLanguage() {
    return languages.find((l) => l.code === selectedLangCode) || languages[0] || null;
  }

  function _getCompatibleBrowserVoices(langObj) {
    if (!langObj || !browserVoices.length) return [];
    const prefixes = (langObj.bcp47_prefixes || [langObj.code]).map((p) => p.toLowerCase());
    return browserVoices.filter((v) => {
      const vLang = String(v.lang || "").toLowerCase().replace("_", "-");
      return prefixes.some((pref) => vLang === pref || vLang.startsWith(`${pref}-`));
    });
  }

  function _wireControls() {
    const pickerBtn = document.getElementById("chatLangPickerBtn");
    const dropdown = document.getElementById("chatLangDropdown");
    const searchInput = document.getElementById("chatLangSearch");
    const voiceSelect = document.getElementById("chatVoiceSelect");
    const rateSelect = document.getElementById("chatVoiceRate");
    const autoDetectChk = document.getElementById("chatAutoDetectToggle");
    const pauseBtn = document.getElementById("chatTtsPauseResumeBtn");
    const stopBtn = document.getElementById("chatTtsStopBtn");
    const previewBtn = document.getElementById("chatVoicePreviewBtn");

    if (pickerBtn && dropdown) {
      pickerBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        const willOpen = dropdown.hidden;
        dropdown.hidden = !willOpen;
        pickerBtn.setAttribute("aria-expanded", String(willOpen));
        if (willOpen && searchInput) {
          searchInput.value = "";
          _renderLanguageList("");
          setTimeout(() => searchInput.focus(), 40);
        }
      });

      document.addEventListener("click", (e) => {
        if (!dropdown.hidden && !dropdown.contains(e.target) && e.target !== pickerBtn) {
          dropdown.hidden = true;
          pickerBtn.setAttribute("aria-expanded", "false");
        }
      });
    }

    if (searchInput) {
      searchInput.addEventListener("input", () => {
        _renderLanguageList(searchInput.value);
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
        speechRate = Number(rateSelect.value) || 1.0;
        if (activeAudio) activeAudio.playbackRate = speechRate;
        _savePrefs();
      });
    }

    if (autoDetectChk) {
      autoDetectChk.checked = autoDetectEnabled;
      autoDetectChk.addEventListener("change", () => {
        autoDetectEnabled = autoDetectChk.checked;
        _savePrefs();
      });
    }

    if (pauseBtn) {
      pauseBtn.addEventListener("click", togglePauseResume);
    }
    if (stopBtn) {
      stopBtn.addEventListener("click", stopSpeaking);
    }
    if (previewBtn) {
      previewBtn.addEventListener("click", previewSelectedVoice);
    }
  }

  function _renderLanguageButton() {
    const btn = document.getElementById("chatLangPickerBtn");
    const lang = getSelectedLanguage();
    if (!btn || !lang) return;
    const compatBrowser = _getCompatibleBrowserVoices(lang);
    const hasVoice = compatBrowser.length > 0 || Boolean(lang.voice_support?.backend_tts_supported);
    const badgeCls = hasVoice ? "lang-pill-ok" : "lang-pill-text";
    const badgeTxt = hasVoice ? lang.locale : `${lang.locale} • Text Only`;

    btn.innerHTML = `
      <span class="lang-btn-label">${_escapeHtml(lang.native_name)} &bull; ${_escapeHtml(lang.english_name)}</span>
      <span class="lang-btn-badge ${badgeCls}">${_escapeHtml(badgeTxt)}</span>
    `;
  }

  function _renderLanguageList(query) {
    const listEl = document.getElementById("chatLangList");
    if (!listEl) return;
    const q = (query || "").trim().toLowerCase();

    const filtered = languages.filter((l) => {
      if (!q) return true;
      return (
        l.english_name.toLowerCase().includes(q) ||
        l.native_name.toLowerCase().includes(q) ||
        l.locale.toLowerCase().includes(q) ||
        l.code.toLowerCase().includes(q) ||
        (l.script || "").toLowerCase().includes(q)
      );
    });

    if (filtered.length === 0) {
      listEl.innerHTML = '<div class="lang-empty">No matching Indian language found.</div>';
      return;
    }

    listEl.innerHTML = filtered
      .map((l) => {
        const compatBrowser = _getCompatibleBrowserVoices(l);
        const backendOk = Boolean(l.voice_support?.backend_tts_supported);
        let supportTag = "Text Only (No Voice)";
        let tagCls = "lang-tag-warn";
        if (compatBrowser.length > 0 && backendOk) {
          supportTag = "Neural + Browser Voice";
          tagCls = "lang-tag-ok";
        } else if (backendOk) {
          supportTag = l.voice_support?.support_label || "Backend Voice";
          tagCls = "lang-tag-ok";
        } else if (compatBrowser.length > 0) {
          supportTag = "Browser OS Voice";
          tagCls = "lang-tag-ok";
        }
        const activeCls = l.code === selectedLangCode ? " active" : "";
        return `
          <button type="button" class="lang-option${activeCls}" data-lang-code="${_escapeHtml(l.code)}">
            <div class="lang-option-names">
              <strong>${_escapeHtml(l.native_name)}</strong>
              <span>${_escapeHtml(l.english_name)} (${_escapeHtml(l.locale)})</span>
            </div>
            <span class="lang-option-tag ${tagCls}">${_escapeHtml(supportTag)}</span>
          </button>
        `;
      })
      .join("");

    listEl.querySelectorAll(".lang-option").forEach((opt) => {
      opt.addEventListener("click", () => {
        setSelectedLanguage(opt.dataset.langCode);
        const dropdown = document.getElementById("chatLangDropdown");
        const pickerBtn = document.getElementById("chatLangPickerBtn");
        if (dropdown) dropdown.hidden = true;
        if (pickerBtn) pickerBtn.setAttribute("aria-expanded", "false");
      });
    });
  }

  function setSelectedLanguage(code) {
    const match = languages.find((l) => l.code === code);
    if (!match) return;
    selectedLangCode = match.code;
    selectedVoiceKey = "";
    _savePrefs();
    _renderLanguageButton();
    _renderLanguageList(document.getElementById("chatLangSearch")?.value || "");
    _renderVoiceOptions();
  }

  function _renderVoiceOptions() {
    const voiceSelect = document.getElementById("chatVoiceSelect");
    const noteEl = document.getElementById("chatTtsStatusNote");
    const lang = getSelectedLanguage();
    if (!voiceSelect || !lang) return;

    const compatBrowser = _getCompatibleBrowserVoices(lang);
    const edgeVoices = lang.edge_voices || [];
    const gttsCode = lang.gtts_code;

    const options = [];
    edgeVoices.forEach((ev) => {
      options.push({
        value: `backend:${ev.id}`,
        label: `Neural: ${ev.label}`,
      });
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
      if (noteEl) {
        noteEl.textContent =
          `No compatible browser or backend voice exists for ${lang.english_name} (${lang.locale}). ` +
          `Translated text is available; for audio, choose Hindi, Tamil, Malayalam, Telugu, Bengali, Gujarati, Kannada, Marathi, Punjabi, Urdu, Nepali, or English.`;
      }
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

    if (noteEl) {
      const browserNote =
        compatBrowser.length > 0
          ? `${compatBrowser.length} browser voice(s) + backend TTS ready.`
          : `Using genuine backend TTS (${options.length} voice option(s)); no native ${lang.english_name} OS voice detected in browser.`;
      noteEl.textContent = browserNote;
    }
  }

  async function maybeAutoDetectFromPrompt(userText) {
    if (!autoDetectEnabled || !userText) return;
    try {
      const resp = await fetch("/api/voice/detect", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: userText }),
      });
      const data = await resp.json();
      if (data.code && languages.some((l) => l.code === data.code)) {
        setSelectedLanguage(data.code);
      }
    } catch (_) {}
  }

  async function localizeText(sourceText, sessionId, overrideLangCode) {
    const targetCode = overrideLangCode || selectedLangCode || "en";
    const key = `${sessionId || "global"}:${targetCode}:${sourceText}`;
    if (clientCache.has(key)) {
      return { ...clientCache.get(key), cache_hit: true };
    }

    const resp = await fetch("/api/voice/localize", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        text: sourceText,
        target_language: targetCode,
        session_id: sessionId || null,
      }),
    });
    const data = await resp.json();
    if (!resp.ok) {
      throw new Error(data.error || `Translation failed (HTTP ${resp.status}).`);
    }
    clientCache.set(key, data);
    return data;
  }

  async function speakText(sourceText, sessionId, statusCallback) {
    const lang = getSelectedLanguage();
    if (!lang) return;
    stopSpeaking();

    const notify = typeof statusCallback === "function" ? statusCallback : () => {};

    try {
      notify("Translating & normalizing for speech...");
      const localized = await localizeText(sourceText, sessionId, lang.code);

      const compatBrowser = _getCompatibleBrowserVoices(lang);
      const hasAnyVoice =
        compatBrowser.length > 0 || Boolean(lang.voice_support?.backend_tts_supported);

      if (!hasAnyVoice || !selectedVoiceKey) {
        notify(
          `Translated into ${lang.native_name} (${lang.english_name}). Speech audio unavailable: no compatible voice for ${lang.locale}.`,
          localized
        );
        return localized;
      }

      if (selectedVoiceKey.startsWith("browser:") && ttsSupported) {
        const uri = selectedVoiceKey.slice("browser:".length);
        const voiceObj = compatBrowser.find((v) => (v.voiceURI || v.name) === uri) || compatBrowser[0];
        if (!voiceObj) {
          throw new Error(`No compatible browser voice found for ${lang.english_name}.`);
        }
        _speakViaBrowser(localized.spoken_text, voiceObj, lang.locale);
        notify(`Speaking via Browser (${voiceObj.name})...`, localized);
        return localized;
      }

      // Backend TTS (edge-tts neural or gTTS)
      const voiceId = selectedVoiceKey.startsWith("backend:")
        ? selectedVoiceKey.slice("backend:".length)
        : null;
      notify(`Synthesizing ${lang.english_name} voice...`, localized);

      const audioResp = await fetch("/api/voice/synthesize", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          text: localized.spoken_text,
          language: lang.code,
          voice_id: voiceId,
          rate: speechRate,
        }),
      });

      if (!audioResp.ok) {
        const errData = await audioResp.json().catch(() => ({}));
        throw new Error(errData.error || `Speech synthesis failed (HTTP ${audioResp.status}).`);
      }

      const blob = await audioResp.blob();
      _playAudioBlob(blob);
      const engineHdr = audioResp.headers.get("X-TTS-Engine") || "backend";
      notify(`Playing ${lang.native_name} (${engineHdr})...`, localized);
      return localized;
    } catch (err) {
      notify(`Voice notice: ${err.message}`, null, true);
      throw err;
    }
  }

  function _speakViaBrowser(text, voiceObj, locale) {
    stopSpeaking();
    const utter = new SpeechSynthesisUtterance(text);
    utter.voice = voiceObj;
    utter.lang = voiceObj.lang || locale;
    utter.rate = Math.max(0.7, Math.min(1.5, speechRate));

    activeMode = "browser";
    isSpeaking = true;
    isPaused = false;
    _syncControlsState();

    utter.onend = () => {
      activeMode = null;
      isSpeaking = false;
      isPaused = false;
      _syncControlsState();
    };
    utter.onerror = () => {
      activeMode = null;
      isSpeaking = false;
      isPaused = false;
      _syncControlsState();
    };
    window.speechSynthesis.speak(utter);
  }

  function _playAudioBlob(blob) {
    stopSpeaking();
    activeObjectUrl = URL.createObjectURL(blob);
    activeAudio = new Audio(activeObjectUrl);
    activeAudio.playbackRate = Math.max(0.7, Math.min(1.5, speechRate));
    activeMode = "audio";
    isSpeaking = true;
    isPaused = false;
    _syncControlsState();

    activeAudio.onended = () => {
      stopSpeaking();
    };
    activeAudio.onerror = () => {
      stopSpeaking();
    };
    activeAudio.play().catch(() => {
      stopSpeaking();
    });
  }

  function togglePauseResume() {
    if (!isSpeaking) return;
    if (activeMode === "audio" && activeAudio) {
      if (isPaused) {
        activeAudio.play().catch(() => {});
        isPaused = false;
      } else {
        activeAudio.pause();
        isPaused = true;
      }
      _syncControlsState();
    } else if (activeMode === "browser" && ttsSupported) {
      if (isPaused) {
        window.speechSynthesis.resume();
        isPaused = false;
      } else {
        window.speechSynthesis.pause();
        isPaused = true;
      }
      _syncControlsState();
    }
  }

  function stopSpeaking() {
    if (activeAudio) {
      try {
        activeAudio.pause();
        activeAudio.src = "";
      } catch (_) {}
      activeAudio = null;
    }
    if (activeObjectUrl) {
      try {
        URL.revokeObjectURL(activeObjectUrl);
      } catch (_) {}
      activeObjectUrl = null;
    }
    if (ttsSupported) {
      try {
        window.speechSynthesis.cancel();
      } catch (_) {}
    }
    activeMode = null;
    isSpeaking = false;
    isPaused = false;
    _syncControlsState();
  }

  function _syncControlsState() {
    const pauseBtn = document.getElementById("chatTtsPauseResumeBtn");
    const stopBtn = document.getElementById("chatTtsStopBtn");
    if (pauseBtn) {
      pauseBtn.disabled = !isSpeaking;
      pauseBtn.textContent = isPaused ? "Resume" : "Pause";
    }
    if (stopBtn) stopBtn.disabled = !isSpeaking;
    if (onStateChangeCallback) {
      onStateChangeCallback({ isSpeaking, isPaused, langCode: selectedLangCode });
    }
  }

  async function previewSelectedVoice() {
    const sample =
      "Segment SEG-142 has a heuristic screening risk index of 88.6/100, a -5.5% downhill slope, " +
      "curve radius 39.1 m, and an informational advisory of 20 km/h (not a certified safe speed).";
    const noteEl = document.getElementById("chatTtsStatusNote");
    try {
      await speakText(sample, "preview", (statusText, localized, isErr) => {
        if (!noteEl) return;
        if (localized && localized.translated_text) {
          noteEl.textContent = `${statusText} Preview: "${localized.translated_text.slice(0, 120)}..."`;
        } else {
          noteEl.textContent = statusText;
        }
        noteEl.classList.toggle("chat-voice-note-err", Boolean(isErr));
      });
    } catch (_) {}
  }

  function hasCompatibleVoiceForSelected() {
    const lang = getSelectedLanguage();
    if (!lang) return false;
    return _getCompatibleBrowserVoices(lang).length > 0 || Boolean(lang.voice_support?.backend_tts_supported);
  }

  return {
    init,
    getSelectedLanguage,
    setSelectedLanguage,
    maybeAutoDetectFromPrompt,
    localizeText,
    speakText,
    togglePauseResume,
    stopSpeaking,
    previewSelectedVoice,
    hasCompatibleVoiceForSelected,
  };
})();
