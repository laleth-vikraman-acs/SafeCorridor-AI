/**
 * SafeCorridor AI — Streaming, Context-Aware, Voice-Enabled Assistant
 */
window.SafeCorridorChat = (function () {
  const SESSION_STORAGE_KEY = "safecorridor_chat_session_id";
  const TRANSCRIPT_STORAGE_KEY = "safecorridor_chat_transcript";

  let isOpen = false;
  let isStreaming = false;
  let activeAbortController = null;
  let sessionId = null;
  let getContextFn = null;
  let transcript = []; // [{ id, role, content, timestamp, error, retryable, partial }]
  let lastContextSignature = null;

  // Voice Input (SpeechRecognition)
  const SpeechRec =
    typeof window !== "undefined" &&
    (window.SpeechRecognition || window.webkitSpeechRecognition);
  let recognition = null;
  let isListening = false;
  let preDictationText = "";

  // Voice Output (delegated to window.SafeCorridorVoice)
  function _voiceEngine() {
    return typeof window !== "undefined" ? window.SafeCorridorVoice || null : null;
  }

  function _nowTimeLabel() {
    const d = new Date();
    return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  }

  function _loadSessionId() {
    try {
      const saved = window.sessionStorage.getItem(SESSION_STORAGE_KEY);
      if (saved && /^[A-Za-z0-9_-]{8,80}$/.test(saved)) return saved;
    } catch (_) {}
    return null;
  }

  function _saveSessionId(sid) {
    sessionId = sid;
    try {
      if (sid) window.sessionStorage.setItem(SESSION_STORAGE_KEY, sid);
      else window.sessionStorage.removeItem(SESSION_STORAGE_KEY);
    } catch (_) {}
  }

  function _saveTranscript() {
    try {
      const compact = transcript.slice(-30);
      window.sessionStorage.setItem(TRANSCRIPT_STORAGE_KEY, JSON.stringify(compact));
    } catch (_) {}
  }

  function _loadTranscript() {
    try {
      const raw = window.sessionStorage.getItem(TRANSCRIPT_STORAGE_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch (_) {
      return [];
    }
  }

  function init(getContextCallback) {
    getContextFn = getContextCallback;
    sessionId = _loadSessionId();
    transcript = _loadTranscript();

    const launcher = document.getElementById("chatLauncherBtn");
    const closeBtn = document.getElementById("chatCloseBtn");
    const newBtn = document.getElementById("chatNewBtn");
    const clearBtn = document.getElementById("chatClearBtn");
    const stopBtn = document.getElementById("chatStopBtn");
    const recheckBtn = document.getElementById("chatRecheckBtn");
    const voiceSettingsBtn = document.getElementById("chatVoiceSettingsBtn");
    const form = document.getElementById("chatForm");
    const input = document.getElementById("chatInput");

    if (!launcher || !form || !input) return;

    launcher.addEventListener("click", () => toggleDrawer(!isOpen));
    closeBtn.addEventListener("click", () => toggleDrawer(false, true));
    newBtn.addEventListener("click", startNewChat);
    clearBtn.addEventListener("click", clearConversation);
    stopBtn.addEventListener("click", stopGeneration);
    if (recheckBtn) recheckBtn.addEventListener("click", refreshStatus);

    if (voiceSettingsBtn) {
      voiceSettingsBtn.addEventListener("click", () => {
        const bar = document.getElementById("chatVoiceBar");
        if (!bar) return;
        const willShow = bar.hidden;
        bar.hidden = !willShow;
        voiceSettingsBtn.setAttribute("aria-expanded", String(willShow));
      });
    }

    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && isOpen) {
        toggleDrawer(false, true);
      }
    });

    window.addEventListener("offline", _syncOfflineBanner);
    window.addEventListener("online", _syncOfflineBanner);
    _syncOfflineBanner();

    input.addEventListener("input", _autoResizeInput);
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        if (!isStreaming) form.requestSubmit();
      }
    });

    form.addEventListener("submit", (e) => {
      e.preventDefault();
      if (isStreaming) return;
      if (isListening) _stopDictation(true);
      const q = input.value.trim();
      if (!q) return;
      input.value = "";
      _autoResizeInput();
      submitQuestion(q);
    });

    _initVoiceInput();
    const voiceMod = _voiceEngine();
    if (voiceMod) {
      voiceMod.init();
    }
    _renderDynamicSuggestions();
    _renderAllMessages();
    refreshStatus();
  }

  function _syncOfflineBanner() {
    const el = document.getElementById("chatOfflineBanner");
    if (!el) return;
    el.hidden = typeof navigator === "undefined" ? true : navigator.onLine !== false;
  }

  function _autoResizeInput() {
    const input = document.getElementById("chatInput");
    if (!input) return;
    input.style.height = "auto";
    input.style.height = Math.min(115, Math.max(38, input.scrollHeight)) + "px";
  }

  /* ---------------- Voice Input (SpeechRecognition) ---------------- */
  function _initVoiceInput() {
    const micBtn = document.getElementById("chatMicBtn");
    const cancelBtn = document.getElementById("chatMicCancelBtn");
    const noteEl = document.getElementById("chatVoiceInputNote");
    if (!micBtn) return;

    if (!SpeechRec) {
      micBtn.disabled = true;
      micBtn.title = "Voice dictation is not supported in this browser (requires Web SpeechRecognition).";
      if (noteEl) {
        noteEl.textContent = "Voice input unavailable in this browser; type your question below.";
        noteEl.hidden = false;
      }
      return;
    }

    micBtn.addEventListener("click", () => {
      if (isListening) {
        _stopDictation(true);
      } else {
        _startDictation();
      }
    });
    if (cancelBtn) {
      cancelBtn.addEventListener("click", () => _stopDictation(false));
    }
  }

  function _startDictation() {
    if (!SpeechRec || isListening) return;
    const input = document.getElementById("chatInput");
    const micBtn = document.getElementById("chatMicBtn");
    const bar = document.getElementById("chatVoiceListeningBar");
    const noteEl = document.getElementById("chatVoiceInputNote");
    if (noteEl) noteEl.hidden = true;

    preDictationText = (input?.value || "").trim();
    try {
      recognition = new SpeechRec();
      recognition.continuous = true;
      recognition.interimResults = true;
      recognition.lang = navigator.language || "en-IN";
    } catch (_) {
      _showVoiceInputError("Could not initialize browser speech recognition.");
      return;
    }

    isListening = true;
    if (micBtn) {
      micBtn.classList.add("mic-active");
      micBtn.textContent = "Done";
    }
    if (bar) bar.hidden = false;

    recognition.onresult = (event) => {
      let finalStr = "";
      let interimStr = "";
      for (let i = 0; i < event.results.length; i++) {
        const res = event.results[i];
        const txt = res[0]?.transcript || "";
        if (res.isFinal) finalStr += txt + " ";
        else interimStr += txt;
      }
      const dictated = (finalStr + interimStr).trim();
      if (input) {
        input.value = preDictationText ? `${preDictationText} ${dictated}` : dictated;
        _autoResizeInput();
      }
    };

    recognition.onerror = (event) => {
      const err = event?.error || "unknown";
      if (err === "not-allowed" || err === "service-not-allowed") {
        _showVoiceInputError("Microphone permission was denied. Enable mic access in browser settings to dictate.");
      } else if (err === "audio-capture") {
        _showVoiceInputError("No microphone was detected on this device.");
      } else if (err === "no-speech") {
        _showVoiceInputError("No speech detected. Try again or type your message.");
      } else if (err !== "aborted") {
        _showVoiceInputError(`Voice input error (${err}).`);
      }
      _teardownDictationUi();
    };

    recognition.onend = () => {
      _teardownDictationUi();
    };

    try {
      recognition.start();
    } catch (_) {
      _teardownDictationUi();
      _showVoiceInputError("Unable to start microphone recording.");
    }
  }

  function _stopDictation(keepText) {
    const input = document.getElementById("chatInput");
    if (recognition) {
      try {
        if (keepText) recognition.stop();
        else recognition.abort();
      } catch (_) {}
      recognition = null;
    }
    if (!keepText && input) {
      input.value = preDictationText;
      _autoResizeInput();
    } else if (keepText && input) {
      input.focus();
    }
    _teardownDictationUi();
  }

  function _teardownDictationUi() {
    isListening = false;
    const micBtn = document.getElementById("chatMicBtn");
    const bar = document.getElementById("chatVoiceListeningBar");
    if (micBtn) {
      micBtn.classList.remove("mic-active");
      micBtn.textContent = "Mic";
    }
    if (bar) bar.hidden = true;
  }

  function _showVoiceInputError(msg) {
    const noteEl = document.getElementById("chatVoiceInputNote");
    if (!noteEl) return;
    noteEl.textContent = msg;
    noteEl.hidden = false;
  }

  /* ---------------- Voice Output (Multilingual Localization Wrapper) ---------------- */
  function speakText(rawText) {
    const voiceMod = _voiceEngine();
    const noteEl = document.getElementById("chatTtsStatusNote");
    if (!voiceMod) return Promise.resolve(null);
    return voiceMod.speakText(rawText, sessionId, (statusText, _localized, isErr) => {
      if (noteEl) {
        noteEl.textContent = statusText || "";
        noteEl.classList.toggle("chat-voice-note-err", Boolean(isErr));
      }
    });
  }

  function stopSpeaking() {
    const voiceMod = _voiceEngine();
    if (voiceMod) voiceMod.stopSpeaking();
  }

  /* ---------------- Context, Suggestions & Session Management ---------------- */
  async function refreshStatus() {
    const badge = document.getElementById("chatModeBadge");
    const banner = document.getElementById("chatSetupBanner");
    const hint = document.getElementById("chatSetupHint");

    try {
      const resp = await fetch("/api/chat/status");
      const data = await resp.json();
      if (data.configured) {
        if (badge) {
          badge.className = "badge badge-teal";
          badge.textContent = `${data.provider_label || "AI"} • ${data.model || "Ready"}`;
        }
        if (banner) banner.hidden = true;
      } else {
        if (badge) {
          badge.className = "badge badge-amber";
          badge.textContent = "API Key Required";
        }
        if (banner) banner.hidden = false;
        if (hint && data.setup_hint) hint.textContent = data.setup_hint;
      }
    } catch (_) {
      if (badge) {
        badge.className = "badge badge-muted";
        badge.textContent = "Status Unknown";
      }
    }
  }

  function toggleDrawer(open, restoreFocus) {
    isOpen = Boolean(open);
    const drawer = document.getElementById("chatDrawer");
    const launcher = document.getElementById("chatLauncherBtn");
    if (!drawer || !launcher) return;
    drawer.hidden = !isOpen;
    launcher.setAttribute("aria-expanded", String(isOpen));
    if (isOpen) {
      updateContextPill();
      _renderDynamicSuggestions();
      refreshStatus();
      setTimeout(() => document.getElementById("chatInput")?.focus(), 70);
    } else if (restoreFocus) {
      launcher.focus();
    }
  }

  function _getCtx() {
    return getContextFn ? getContextFn() : {};
  }

  function updateContextPill() {
    const pill = document.getElementById("chatContextPill");
    if (!pill) return;
    const ctx = _getCtx();
    if (!ctx || !ctx.corridorId) {
      pill.textContent = "No corridor loaded";
      return;
    }
    const segPart = ctx.segmentId ? ` • ${ctx.segmentId}` : "";
    const scenPart = ctx.scenario ? ` (${ctx.scenario})` : "";
    pill.textContent = `${ctx.corridorName || ctx.corridorId}${segPart}${scenPart}`;
  }

  function onContextChanged() {
    updateContextPill();
    _renderDynamicSuggestions();

    const ctx = _getCtx();
    if (!ctx || !ctx.corridorId) return;
    const sig = `${ctx.corridorId}|${ctx.segmentId || ""}|${ctx.scenario || ""}`;
    if (lastContextSignature && lastContextSignature !== sig && transcript.length > 0) {
      const lastItem = transcript[transcript.length - 1];
      const label = `Switched context: ${ctx.corridorName || ctx.corridorId}${
        ctx.segmentId ? ` • ${ctx.segmentId}` : ""
      } (${ctx.scenario || "live"})`;
      if (lastItem?.role === "context") {
        lastItem.content = label;
      } else {
        transcript.push({ id: _uid(), role: "context", content: label, timestamp: _nowTimeLabel() });
      }
      _saveTranscript();
      _renderAllMessages();
    }
    lastContextSignature = sig;
  }

  function _renderDynamicSuggestions() {
    const container = document.getElementById("chatSuggestedPrompts");
    if (!container) return;
    const ctx = _getCtx();
    const seg = ctx.selectedSegment;
    const segId = seg?.segment_id || ctx.segmentId;

    const prompts = segId
      ? [
          {
            label: `Explain ${segId} risk (${seg?.risk_score ?? "—"})`,
            prompt: `Explain ${segId}'s screening risk score of ${seg?.risk_score ?? "its current value"} and what each factor contributes.`,
          },
          {
            label: `Primary hazard on ${segId}`,
            prompt: `What is the primary geometric or roadside hazard on ${segId}, and how was its advisory speed calculated?`,
          },
          {
            label: "Compare weather scenarios",
            prompt: `How would simulated monsoon rain or dense fog affect ${segId}'s advisory compared to dry daylight?`,
          },
          {
            label: "Authority inspection",
            prompt: `What field inspection considerations apply to ${segId} for road authorities?`,
          },
          {
            label: "Methodology & limits",
            prompt: "Explain SafeCorridor AI's methodology, assumptions, and key data limitations.",
          },
        ]
      : [
          { label: "Corridor overview", prompt: "Summarize the risk profile of the loaded corridor." },
          { label: "Explain methodology", prompt: "Explain SafeCorridor AI's risk index and curve formula." },
          { label: "Data limitations", prompt: "What are the data sources and limitations of this prototype?" },
        ];

    container.innerHTML = prompts
      .map(
        (p) =>
          `<button type="button" class="chat-chip" data-prompt="${_escapeHtml(p.prompt)}">${_escapeHtml(p.label)}</button>`
      )
      .join("");

    container.querySelectorAll(".chat-chip").forEach((chip) => {
      chip.addEventListener("click", () => {
        const q = chip.dataset.prompt;
        if (q) submitQuestion(q);
      });
    });
  }

  async function startNewChat() {
    if (isStreaming) stopGeneration();
    stopSpeaking();
    try {
      const resp = await fetch("/api/chat/reset", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ session_id: sessionId, mode: "new" }),
      });
      const data = await resp.json();
      if (data.session_id) _saveSessionId(data.session_id);
    } catch (_) {
      _saveSessionId(null);
    }
    transcript = [];
    _saveTranscript();
    _renderAllMessages();
    document.getElementById("chatInput")?.focus();
  }

  async function clearConversation() {
    if (isStreaming) stopGeneration();
    stopSpeaking();
    try {
      const resp = await fetch("/api/chat/reset", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ session_id: sessionId, mode: "clear" }),
      });
      const data = await resp.json();
      if (data.session_id) _saveSessionId(data.session_id);
    } catch (_) {}
    transcript = [];
    _saveTranscript();
    _renderAllMessages();
    document.getElementById("chatInput")?.focus();
  }

  function stopGeneration() {
    if (activeAbortController) {
      activeAbortController.abort();
      activeAbortController = null;
    }
  }

  /* ---------------- Rendering & Markdown ---------------- */
  function _uid() {
    return "m_" + Math.random().toString(36).slice(2, 10);
  }

  function _escapeHtml(str) {
    return String(str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function renderMarkdown(rawText) {
    const text = String(rawText || "");
    const codeBlocks = [];
    let working = text.replace(/```([a-zA-Z0-9_-]*)\n([\s\S]*?)```/g, (_, lang, code) => {
      const idx = codeBlocks.length;
      codeBlocks.push(`<pre class="chat-code-block"><code>${_escapeHtml(code.trimEnd())}</code></pre>`);
      return `@@CODEBLOCK_${idx}@@`;
    });

    const lines = working.split("\n");
    const out = [];
    let inUl = false;
    let inOl = false;
    let inTable = false;
    let tableHeaderDone = false;

    function closeLists() {
      if (inUl) {
        out.push("</ul>");
        inUl = false;
      }
      if (inOl) {
        out.push("</ol>");
        inOl = false;
      }
      if (inTable) {
        out.push("</tbody></table></div>");
        inTable = false;
        tableHeaderDone = false;
      }
    }

    function inlineFormat(s) {
      let esc = _escapeHtml(s);
      esc = esc.replace(/`([^`]+)`/g, "<code>$1</code>");
      esc = esc.replace(/\$\$(.+?)\$\$/g, '<span class="chat-math">$1</span>');
      esc = esc.replace(/\$([^$\n]+?)\$/g, '<span class="chat-math">$1</span>');
      esc = esc.replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>");
      esc = esc.replace(/(^|[^*])\*([^*\n]+)\*/g, "$1<em>$2</em>");
      return esc;
    }

    for (let i = 0; i < lines.length; i++) {
      const trimmed = lines[i].trim();
      if (!trimmed) {
        closeLists();
        continue;
      }

      const codeMatch = trimmed.match(/^@@CODEBLOCK_(\d+)@@$/);
      if (codeMatch) {
        closeLists();
        out.push(codeBlocks[Number(codeMatch[1])] || "");
        continue;
      }

      if (trimmed.startsWith("|") && trimmed.endsWith("|")) {
        const cells = trimmed
          .slice(1, -1)
          .split("|")
          .map((c) => c.trim());
        if (cells.every((c) => /^:?-{2,}:?$/.test(c))) continue;

        if (!inTable) {
          closeLists();
          out.push('<div class="chat-table-wrap"><table class="chat-md-table"><thead><tr>');
          out.push(cells.map((c) => `<th>${inlineFormat(c)}</th>`).join(""));
          out.push("</tr></thead><tbody>");
          inTable = true;
          tableHeaderDone = true;
        } else if (tableHeaderDone) {
          out.push("<tr>" + cells.map((c) => `<td>${inlineFormat(c)}</td>`).join("") + "</tr>");
        }
        continue;
      } else if (inTable) {
        closeLists();
      }

      const hMatch = trimmed.match(/^(#{1,3})\s+(.+)$/);
      if (hMatch) {
        closeLists();
        const level = Math.min(4, hMatch[1].length + 2);
        out.push(`<h${level} class="chat-md-h">${inlineFormat(hMatch[2])}</h${level}>`);
        continue;
      }

      const ulMatch = trimmed.match(/^[-*•]\s+(.+)$/);
      if (ulMatch) {
        if (inOl) {
          out.push("</ol>");
          inOl = false;
        }
        if (!inUl) {
          out.push('<ul class="chat-md-list">');
          inUl = true;
        }
        out.push(`<li>${inlineFormat(ulMatch[1])}</li>`);
        continue;
      }

      const olMatch = trimmed.match(/^\d+[.)]\s+(.+)$/);
      if (olMatch) {
        if (inUl) {
          out.push("</ul>");
          inUl = false;
        }
        if (!inOl) {
          out.push('<ol class="chat-md-list">');
          inOl = true;
        }
        out.push(`<li>${inlineFormat(olMatch[1])}</li>`);
        continue;
      }

      closeLists();
      out.push(`<p>${inlineFormat(trimmed)}</p>`);
    }
    closeLists();
    return out.join("");
  }

  function _scrollIfNearBottom(force) {
    const messagesEl = document.getElementById("chatMessages");
    if (!messagesEl) return;
    const nearBottom =
      messagesEl.scrollHeight - messagesEl.scrollTop - messagesEl.clientHeight < 90;
    if (force || nearBottom) {
      messagesEl.scrollTop = messagesEl.scrollHeight;
    }
  }

  function _renderAllMessages() {
    const messagesEl = document.getElementById("chatMessages");
    if (!messagesEl) return;
    if (transcript.length === 0) {
      messagesEl.innerHTML = `
        <div class="chat-empty-state">
          <strong>SafeCorridor AI Assistant</strong>
          <p>
            Ask anything freely — inspect segment risk contributions, compare weather scenarios, ask follow-up questions
            (<em>"why is it high?"</em>, <em>"what about rain?"</em>), or dictate via microphone.
          </p>
        </div>
      `;
      return;
    }

    messagesEl.innerHTML = "";
    const lastAssistantIdx = (() => {
      for (let i = transcript.length - 1; i >= 0; i--) {
        if (transcript[i].role === "assistant" && !transcript[i].error) return i;
      }
      return -1;
    })();

    transcript.forEach((msg, idx) => {
      if (msg.role === "context") {
        const div = document.createElement("div");
        div.className = "chat-context-divider";
        div.textContent = msg.content;
        messagesEl.appendChild(div);
      } else if (msg.role === "user") {
        _appendUserDom(msg);
      } else if (msg.role === "assistant") {
        const b = _createAssistantDom(msg.timestamp);
        if (msg.error) {
          _applyErrorDom(b, msg.content, msg.error, msg.retryable, msg.question);
        } else {
          _finalizeAssistantDom(b, msg.content, idx === lastAssistantIdx, msg.question);
        }
      }
    });
    _scrollIfNearBottom(true);
  }

  function _appendUserDom(msg) {
    const messagesEl = document.getElementById("chatMessages");
    const empty = messagesEl.querySelector(".chat-empty-state");
    if (empty) empty.remove();

    const div = document.createElement("div");
    div.className = "chat-bubble chat-user";
    div.innerHTML =
      `<div class="chat-bubble-body"><p>${_escapeHtml(msg.content).replace(/\n/g, "<br/>")}</p></div>` +
      `<div class="chat-timestamp">${_escapeHtml(msg.timestamp || "")}</div>`;
    messagesEl.appendChild(div);
    _scrollIfNearBottom(true);
  }

  function _createAssistantDom(tsLabel) {
    const messagesEl = document.getElementById("chatMessages");
    const empty = messagesEl.querySelector(".chat-empty-state");
    if (empty) empty.remove();

    const wrapper = document.createElement("div");
    wrapper.className = "chat-bubble chat-assistant";

    const contentEl = document.createElement("div");
    contentEl.className = "chat-bubble-body";
    contentEl.innerHTML =
      '<span class="chat-typing"><span></span><span></span><span></span></span> Streaming response...';

    const metaRow = document.createElement("div");
    metaRow.className = "chat-bubble-footer";
    metaRow.hidden = true;

    const tsEl = document.createElement("span");
    tsEl.className = "chat-timestamp";
    tsEl.textContent = tsLabel || _nowTimeLabel();

    const actionsEl = document.createElement("div");
    actionsEl.className = "chat-bubble-actions";

    metaRow.appendChild(tsEl);
    metaRow.appendChild(actionsEl);
    wrapper.appendChild(contentEl);
    wrapper.appendChild(metaRow);
    messagesEl.appendChild(wrapper);
    _scrollIfNearBottom(true);

    return { wrapper, contentEl, metaRow, tsEl, actionsEl };
  }

  function _renderTranslationPreview(wrapper, localized, statusText, isError) {
    let box = wrapper.querySelector(".chat-translation-box");
    if (!box) {
      box = document.createElement("div");
      box.className = "chat-translation-box";
      const footer = wrapper.querySelector(".chat-bubble-footer");
      wrapper.insertBefore(box, footer || null);
    }
    if (!localized && isError) {
      box.innerHTML = `<div class="chat-translation-meta chat-voice-note-err">${_escapeHtml(statusText || "Localization unavailable.")}</div>`;
      return;
    }
    if (!localized) return;
    const dir = localized.direction === "rtl" ? "rtl" : "ltr";
    const cacheTag = localized.cache_hit ? " &bull; Cached" : "";
    const warnHtml = statusText
      ? `<div class="chat-translation-status${isError ? " chat-voice-note-err" : ""}">${_escapeHtml(statusText)}</div>`
      : "";
    box.innerHTML = `
      <div class="chat-translation-meta">
        <span>${_escapeHtml(localized.native_name)} (${_escapeHtml(localized.english_name)} &bull; ${_escapeHtml(localized.locale)})${cacheTag}</span>
        <button type="button" class="chat-translation-close" title="Hide localized preview">Hide</button>
      </div>
      <div class="chat-translation-text" dir="${dir}">${_escapeHtml(localized.translated_text).replace(/\n/g, "<br/>")}</div>
      <details class="chat-spoken-preview">
        <summary>Spoken speech normalization preview</summary>
        <p dir="${dir}">${_escapeHtml(localized.spoken_text)}</p>
      </details>
      ${warnHtml}
    `;
    box.querySelector(".chat-translation-close")?.addEventListener("click", () => box.remove());
  }

  function _finalizeAssistantDom(bubble, text, isLatest, sourceQuestion) {
    bubble.contentEl.innerHTML = renderMarkdown(text);
    bubble.metaRow.hidden = false;
    bubble.actionsEl.innerHTML = "";

    const copyBtn = document.createElement("button");
    copyBtn.type = "button";
    copyBtn.className = "chat-action-btn";
    copyBtn.textContent = "Copy";
    copyBtn.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(text);
        copyBtn.textContent = "Copied!";
        setTimeout(() => {
          copyBtn.textContent = "Copy";
        }, 1400);
      } catch (_) {
        copyBtn.textContent = "Copy failed";
      }
    });
    bubble.actionsEl.appendChild(copyBtn);

    const voiceMod = _voiceEngine();
    if (voiceMod) {
      const translateBtn = document.createElement("button");
      translateBtn.type = "button";
      translateBtn.className = "chat-action-btn";
      translateBtn.textContent = "Translate";
      translateBtn.title = "Preview translation in selected Indian language";
      translateBtn.addEventListener("click", async () => {
        const existing = bubble.wrapper.querySelector(".chat-translation-box");
        if (existing) {
          existing.remove();
          return;
        }
        translateBtn.disabled = true;
        translateBtn.textContent = "Translating...";
        try {
          const localized = await voiceMod.localizeText(text, sessionId);
          _renderTranslationPreview(bubble.wrapper, localized, "", false);
        } catch (err) {
          _renderTranslationPreview(bubble.wrapper, null, err.message || "Translation failed.", true);
        } finally {
          translateBtn.disabled = false;
          translateBtn.textContent = "Translate";
        }
      });
      bubble.actionsEl.appendChild(translateBtn);

      const speakBtn = document.createElement("button");
      speakBtn.type = "button";
      speakBtn.className = "chat-action-btn";
      speakBtn.textContent = "Speak";
      speakBtn.title = "Translate and read aloud in selected spoken language";
      speakBtn.addEventListener("click", async () => {
        speakBtn.disabled = true;
        const noteEl = document.getElementById("chatTtsStatusNote");
        try {
          await voiceMod.speakText(text, sessionId, (statusText, localized, isErr) => {
            if (noteEl) {
              noteEl.textContent = statusText || "";
              noteEl.classList.toggle("chat-voice-note-err", Boolean(isErr));
            }
            if (localized) {
              _renderTranslationPreview(bubble.wrapper, localized, statusText, isErr);
            } else if (isErr && statusText) {
              _renderTranslationPreview(bubble.wrapper, null, statusText, true);
            }
          });
        } finally {
          speakBtn.disabled = false;
        }
      });
      bubble.actionsEl.appendChild(speakBtn);
    }

    if (isLatest && sourceQuestion) {
      const regenBtn = document.createElement("button");
      regenBtn.type = "button";
      regenBtn.className = "chat-action-btn";
      regenBtn.textContent = "Regenerate";
      regenBtn.title = "Regenerate the latest response";
      regenBtn.addEventListener("click", () => {
        if (!isStreaming) submitQuestion(sourceQuestion, { regenerate: true });
      });
      bubble.actionsEl.appendChild(regenBtn);
    }
  }

  function _applyErrorDom(bubble, partialText, errorMsg, retryable, originalQuestion) {
    bubble.wrapper.classList.add("chat-error");
    const partialHtml = partialText
      ? renderMarkdown(partialText) + "<hr class='chat-partial-sep'/>"
      : "";
    bubble.contentEl.innerHTML = `${partialHtml}<p><strong>Assistant Error:</strong> ${_escapeHtml(errorMsg)}</p>`;
    bubble.metaRow.hidden = false;
    bubble.actionsEl.innerHTML = "";

    if (retryable && originalQuestion) {
      const retryBtn = document.createElement("button");
      retryBtn.type = "button";
      retryBtn.className = "chat-action-btn chat-retry-btn";
      retryBtn.textContent = "Retry";
      retryBtn.addEventListener("click", () => {
        if (transcript.length > 0 && transcript[transcript.length - 1].error) {
          transcript.pop();
          _saveTranscript();
        }
        bubble.wrapper.remove();
        submitQuestion(originalQuestion, { skipAppendUser: true });
      });
      bubble.actionsEl.appendChild(retryBtn);
    }
  }

  function _setStreamingUi(active) {
    isStreaming = active;
    const sendBtn = document.getElementById("chatSendBtn");
    const stopBtn = document.getElementById("chatStopBtn");
    if (sendBtn) sendBtn.disabled = active;
    if (stopBtn) stopBtn.hidden = !active;
  }

  async function submitQuestion(question, options) {
    if (isStreaming) return;
    const opts = options || {};
    const trimmed = (question || "").trim();
    if (!trimmed) return;

    if (!isOpen) toggleDrawer(true);
    updateContextPill();

    const ts = _nowTimeLabel();
    const ctx = _getCtx();
    lastContextSignature = `${ctx.corridorId || ""}|${ctx.segmentId || ""}|${ctx.scenario || ""}`;

    if (opts.regenerate) {
      if (transcript.length > 0 && transcript[transcript.length - 1].role === "assistant") {
        transcript.pop();
        _saveTranscript();
        _renderAllMessages();
      }
    } else if (!opts.skipAppendUser) {
      const userMsg = { id: _uid(), role: "user", content: trimmed, timestamp: ts };
      transcript.push(userMsg);
      _saveTranscript();
      _appendUserDom(userMsg);
    }

    const bubble = _createAssistantDom(_nowTimeLabel());
    activeAbortController = new AbortController();
    _setStreamingUi(true);

    let fullText = "";
    let streamError = null;

    try {
      const voiceMod = _voiceEngine();
      if (voiceMod) {
        await voiceMod.maybeAutoDetectFromPrompt(trimmed);
      }

      const resp = await fetch("/api/chat/stream", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: activeAbortController.signal,
        body: JSON.stringify({
          message: trimmed,
          corridor_id: ctx.corridorId || null,
          scenario: ctx.scenario || "live",
          segment_id: ctx.segmentId || null,
          session_id: sessionId,
          regenerate: Boolean(opts.regenerate),
        }),
      });

      if (!resp.ok || !resp.body) {
        const errPayload = await resp.json().catch(() => ({}));
        throw new Error(errPayload.error || `Request failed (HTTP ${resp.status}).`);
      }

      const reader = resp.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() || "";

        for (const line of lines) {
          const clean = line.trim();
          if (!clean) continue;
          let evt = null;
          try {
            evt = JSON.parse(clean);
          } catch (_) {
            continue;
          }

          if (evt.type === "meta") {
            if (evt.session_id) _saveSessionId(evt.session_id);
            const badge = document.getElementById("chatModeBadge");
            if (badge && evt.provider_label) {
              badge.className = "badge badge-teal";
              badge.textContent = `${evt.provider_label} • ${evt.model || ""}`;
            }
          } else if (evt.type === "delta" && evt.text) {
            fullText += evt.text;
            bubble.contentEl.innerHTML = renderMarkdown(fullText);
            _scrollIfNearBottom(false);
          } else if (evt.type === "done") {
            if (evt.session_id) _saveSessionId(evt.session_id);
            const badge = document.getElementById("chatModeBadge");
            if (badge && evt.model) {
              const label = badge.textContent.split("•")[0].trim() || "Google Gemini";
              badge.textContent = `${label} • ${evt.model}`;
            }
          } else if (evt.type === "error") {
            streamError = evt;
          }
        }
      }

      if (streamError) {
        if (streamError.code === "missing_api_key") refreshStatus();
        const errMsgObj = {
          id: _uid(),
          role: "assistant",
          content: fullText,
          error: streamError.error || "Provider error.",
          retryable: Boolean(streamError.retryable),
          question: trimmed,
          timestamp: _nowTimeLabel(),
        };
        transcript.push(errMsgObj);
        _saveTranscript();
        _applyErrorDom(bubble, fullText, errMsgObj.error, errMsgObj.retryable, trimmed);
        _scrollIfNearBottom(true);
        return;
      }

      if (!fullText.trim()) {
        const errMsgObj = {
          id: _uid(),
          role: "assistant",
          content: "",
          error: "No response received from the LLM provider.",
          retryable: true,
          question: trimmed,
          timestamp: _nowTimeLabel(),
        };
        transcript.push(errMsgObj);
        _saveTranscript();
        _applyErrorDom(bubble, "", errMsgObj.error, true, trimmed);
        return;
      }

      transcript.push({
        id: _uid(),
        role: "assistant",
        content: fullText,
        question: trimmed,
        timestamp: _nowTimeLabel(),
      });
      _saveTranscript();
      _renderAllMessages();

      // Only auto-read short replies if user explicitly opted in AND a compatible voice exists
      const autoRead = document.getElementById("chatAutoReadToggle")?.checked;
      if (autoRead && fullText.length < 350 && voiceMod && voiceMod.hasCompatibleVoiceForSelected()) {
        speakText(fullText);
      }
    } catch (err) {
      if (err.name === "AbortError") {
        const stoppedText = fullText.trim()
          ? `${fullText}\n\n*(Generation stopped by user)*`
          : "*(Generation stopped by user)*";
        transcript.push({
          id: _uid(),
          role: "assistant",
          content: stoppedText,
          question: trimmed,
          timestamp: _nowTimeLabel(),
        });
        _saveTranscript();
        _renderAllMessages();
      } else {
        const errMsgObj = {
          id: _uid(),
          role: "assistant",
          content: fullText,
          error: err.message || "Network error.",
          retryable: true,
          question: trimmed,
          timestamp: _nowTimeLabel(),
        };
        transcript.push(errMsgObj);
        _saveTranscript();
        _applyErrorDom(bubble, fullText, errMsgObj.error, true, trimmed);
      }
    } finally {
      activeAbortController = null;
      _setStreamingUi(false);
    }
  }

  return {
    init,
    toggleDrawer,
    updateContextPill,
    onContextChanged,
    startNewChat,
    clearConversation,
    stopGeneration,
    submitQuestion,
    refreshStatus,
    renderMarkdown,
    speakText,
    stopSpeaking,
  };
})();
