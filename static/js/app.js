/**
 * SafeCorridor AI — Main Application Controller
 */
(function () {
  let currentCorridorId = null;
  let currentScenario = "live";
  let activeCorridorData = null;
  let selectedSegmentId = null;
  let corridorCatalog = [];
  let pendingDeleteId = null;

  async function init() {
    window.SafeCorridorMap.init("corridorMap", selectSegment);
    window.SafeCorridorAuthority.init(selectSegment);
    if (window.SafeCorridorDriver) {
      window.SafeCorridorDriver.init((segId) => selectSegment(segId, false));
    }
    if (window.SafeCorridorLocationPicker) {
      window.SafeCorridorLocationPicker.init();
    }
    if (window.SafeCorridorChat) {
      window.SafeCorridorChat.init(() => {
        const segObj =
          (activeCorridorData?.segments || []).find((s) => s.segment_id === selectedSegmentId) || null;
        return {
          corridorId: currentCorridorId,
          corridorName: activeCorridorData?.name || currentCorridorId,
          segmentId: selectedSegmentId,
          selectedSegment: segObj,
          scenario: currentScenario,
        };
      });
    }

    _wireUiEvents();
    await loadCorridorCatalog();
  }

  function _wireUiEvents() {
    document.getElementById("corridorSelect").addEventListener("change", (e) => {
      currentCorridorId = e.target.value;
      _syncDeleteButtonState();
      loadActiveCorridor();
    });

    document.getElementById("scenarioSelect").addEventListener("change", (e) => {
      currentScenario = e.target.value;
      loadActiveCorridor();
    });

    document.getElementById("refreshWeatherBtn").addEventListener("click", () => {
      loadActiveCorridor();
    });

    document.getElementById("toggleJunctions").addEventListener("change", (e) => {
      window.SafeCorridorMap.setLayerVisibility("junctions", e.target.checked);
    });

    document.getElementById("toggleSettlements").addEventListener("change", (e) => {
      window.SafeCorridorMap.setLayerVisibility("settlements", e.target.checked);
    });

    document.getElementById("fitCorridorBtn").addEventListener("click", () => {
      window.SafeCorridorMap.fitCorridor();
    });

    const legendBtn = document.getElementById("toggleLegendBtn");
    const legendBody = document.getElementById("mapLegendBody");
    if (legendBtn && legendBody) {
      if (window.innerWidth <= 640) {
        legendBody.hidden = true;
        legendBtn.textContent = "Show";
        legendBtn.setAttribute("aria-expanded", "false");
      }
      legendBtn.addEventListener("click", () => {
        const willHide = !legendBody.hidden;
        legendBody.hidden = willHide;
        legendBtn.textContent = willHide ? "Show" : "Hide";
        legendBtn.setAttribute("aria-expanded", String(!willHide));
      });
    }

    window.addEventListener("resize", () => {
      window.SafeCorridorMap.invalidateSize();
    });

    // Authority vs Driver tabs
    const tabAuth = document.getElementById("tabBtnAuthority");
    const tabDrv = document.getElementById("tabBtnDriver");
    const panelAuth = document.getElementById("panelAuthority");
    const panelDrv = document.getElementById("panelDriver");

    tabAuth.addEventListener("click", () => {
      tabAuth.classList.add("active");
      tabDrv.classList.remove("active");
      tabAuth.setAttribute("aria-selected", "true");
      tabDrv.setAttribute("aria-selected", "false");
      panelAuth.hidden = false;
      panelAuth.classList.add("active");
      panelDrv.hidden = true;
      panelDrv.classList.remove("active");
      window.SafeCorridorDriver.pauseDrive();
    });

    tabDrv.addEventListener("click", () => {
      tabDrv.classList.add("active");
      tabAuth.classList.remove("active");
      tabDrv.setAttribute("aria-selected", "true");
      tabAuth.setAttribute("aria-selected", "false");
      panelDrv.hidden = false;
      panelDrv.classList.add("active");
      panelAuth.hidden = true;
      panelAuth.classList.remove("active");
    });

    // Modal for Live OSMnx Corridor Extraction
    const modal = document.getElementById("extractModal");
    const openBtn = document.getElementById("openExtractModalBtn");
    const closeBtn = document.getElementById("closeExtractModalBtn");
    const cancelBtn = document.getElementById("cancelExtractBtn");
    const form = document.getElementById("extractForm");

    let extractController = null;
    let extractTimer = null;

    function _stopExtractUiTimers() {
      if (extractTimer) {
        clearInterval(extractTimer);
        extractTimer = null;
      }
      const progBox = document.getElementById("extractProgressBox");
      if (progBox) progBox.hidden = true;
    }

    function _straightLineKm(lat1, lon1, lat2, lon2) {
      const toRad = (d) => (d * Math.PI) / 180;
      const dLat = toRad(lat2 - lat1);
      const dLon = toRad(lon2 - lon1);
      const a =
        Math.sin(dLat / 2) ** 2 +
        Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
      return 2 * 6371 * Math.atan2(Math.sqrt(a), Math.sqrt(Math.max(0, 1 - a)));
    }

    function closeModal() {
      if (extractController) {
        try {
          extractController.abort("user_cancel");
        } catch (_) {}
        extractController = null;
      }
      _stopExtractUiTimers();
      modal.hidden = true;
      document.getElementById("extractError").hidden = true;
      if (window.SafeCorridorLocationPicker) {
        window.SafeCorridorLocationPicker.onModalClosed();
      }
    }

    openBtn.addEventListener("click", () => {
      modal.hidden = false;
      if (window.SafeCorridorLocationPicker) {
        window.SafeCorridorLocationPicker.onModalOpened();
      }
    });
    closeBtn.addEventListener("click", closeModal);
    cancelBtn.addEventListener("click", closeModal);

    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const errEl = document.getElementById("extractError");
      const progBox = document.getElementById("extractProgressBox");
      const progText = document.getElementById("extractProgressText");
      const submitBtn = document.getElementById("submitExtractBtn");
      errEl.hidden = true;

      const startLat = parseFloat(document.getElementById("extStartLat").value);
      const startLon = parseFloat(document.getElementById("extStartLon").value);
      const endLat = parseFloat(document.getElementById("extEndLat").value);
      const endLon = parseFloat(document.getElementById("extEndLon").value);

      if (![startLat, startLon, endLat, endLon].every(Number.isFinite)) {
        errEl.textContent = "Please provide valid numeric Start and End coordinates.";
        errEl.hidden = false;
        return;
      }
      const distKm = _straightLineKm(startLat, startLon, endLat, endLon);
      if (distKm < 0.05) {
        errEl.textContent = "Start and end locations are too close. Choose endpoints at least 0.1 km apart.";
        errEl.hidden = false;
        return;
      }
      if (distKm > 100.0) {
        errEl.textContent = `Maximum supported corridor distance is 100 km (selected span is ${distKm.toFixed(1)} km). Please select closer endpoints.`;
        errEl.hidden = false;
        return;
      }

      submitBtn.disabled = true;
      submitBtn.textContent = "Extracting via OSMnx...";
      const startedAt = Date.now();
      if (progBox && progText) {
        progBox.hidden = false;
        progText.textContent = `Extracting ~${distKm.toFixed(1)} km corridor via OSMnx (0s elapsed)...`;
        extractTimer = setInterval(() => {
          const sec = Math.round((Date.now() - startedAt) / 1000);
          progText.textContent = `Extracting ~${distKm.toFixed(1)} km corridor via OSMnx & elevation (${sec}s elapsed; longer routes up to 100 km may take 45–120s)...`;
        }, 1000);
      }

      const ctrl = new AbortController();
      extractController = ctrl;
      const timeoutHandle = setTimeout(() => {
        try {
          ctrl.abort("timeout");
        } catch (_) {}
      }, 180000);

      try {
        const payload = {
          name: document.getElementById("extName").value,
          start_lat: startLat,
          start_lon: startLon,
          end_lat: endLat,
          end_lon: endLon,
          scenario: currentScenario,
        };
        const resp = await fetch("/api/corridors/extract", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal: ctrl.signal,
          body: JSON.stringify(payload),
        });
        const data = await resp.json().catch(() => ({}));
        if (!resp.ok) {
          throw new Error(data.error || `Extraction failed (HTTP ${resp.status}).`);
        }
        extractController = null;
        clearTimeout(timeoutHandle);
        closeModal();
        await loadCorridorCatalog(data.corridor_id);
        renderCorridorData(data);
      } catch (err) {
        if (err && err.name === "AbortError") {
          if (ctrl.signal.reason === "user_cancel") return;
          errEl.textContent =
            "Extraction timed out after 180 seconds. OpenStreetMap or elevation servers may be busy; please retry or pick a shorter span.";
        } else {
          errEl.textContent = err.message;
        }
        errEl.hidden = false;
      } finally {
        clearTimeout(timeoutHandle);
        extractController = null;
        _stopExtractUiTimers();
        submitBtn.disabled = false;
        submitBtn.textContent = "Extract & Analyse Corridor";
      }
    });

    // Manage & Delete Custom Corridors
    const manageModal = document.getElementById("manageCorridorsModal");
    const confirmModal = document.getElementById("confirmDeleteModal");
    const deleteBtn = document.getElementById("deleteCorridorBtn");
    const manageBtn = document.getElementById("manageCorridorsBtn");

    function closeManageModal() {
      manageModal.hidden = true;
    }

    function closeConfirmDeleteModal() {
      confirmModal.hidden = true;
      pendingDeleteId = null;
      document.getElementById("deleteCorridorError").hidden = true;
    }

    deleteBtn.addEventListener("click", () => {
      const meta = corridorCatalog.find((c) => c.id === currentCorridorId);
      if (!meta || meta.is_demo_corridor || !meta.deletable) return;
      openDeleteConfirmation(meta);
    });

    manageBtn.addEventListener("click", () => {
      _renderManageCorridorsList();
      manageModal.hidden = false;
    });

    document.getElementById("closeManageModalBtn").addEventListener("click", closeManageModal);
    document.getElementById("doneManageModalBtn").addEventListener("click", closeManageModal);
    document.getElementById("closeConfirmDeleteBtn").addEventListener("click", closeConfirmDeleteModal);
    document.getElementById("cancelDeleteBtn").addEventListener("click", closeConfirmDeleteModal);

    document.getElementById("confirmDeleteBtn").addEventListener("click", async () => {
      if (!pendingDeleteId) return;
      const errEl = document.getElementById("deleteCorridorError");
      const btn = document.getElementById("confirmDeleteBtn");
      errEl.hidden = true;
      btn.disabled = true;
      btn.textContent = "Deleting...";

      try {
        const resp = await fetch(`/api/corridors/${encodeURIComponent(pendingDeleteId)}`, {
          method: "DELETE",
        });
        const payload = await resp.json();
        if (!resp.ok) {
          throw new Error(payload.error || "Could not delete corridor.");
        }
        const deletedId = pendingDeleteId;
        closeConfirmDeleteModal();
        if (currentCorridorId === deletedId) {
          currentCorridorId = null;
        }
        await loadCorridorCatalog(currentCorridorId);
        if (!manageModal.hidden) {
          _renderManageCorridorsList();
        }
      } catch (err) {
        errEl.textContent = err.message;
        errEl.hidden = false;
      } finally {
        btn.disabled = false;
        btn.textContent = "Delete Permanently";
      }
    });
  }

  function openDeleteConfirmation(meta) {
    pendingDeleteId = meta.id;
    document.getElementById("confirmDeleteMessage").textContent =
      `Delete custom corridor "${meta.name}"? This permanently removes the saved custom OSM file from disk. Built-in demo corridors remain protected.`;
    document.getElementById("deleteCorridorError").hidden = true;
    document.getElementById("confirmDeleteModal").hidden = false;
  }

  function _syncDeleteButtonState() {
    const btn = document.getElementById("deleteCorridorBtn");
    if (!btn) return;
    const meta = corridorCatalog.find((c) => c.id === currentCorridorId);
    const canDelete = Boolean(meta && !meta.is_demo_corridor && meta.deletable);
    btn.disabled = !canDelete;
    btn.title = canDelete
      ? `Delete custom corridor "${meta.name}"`
      : "Built-in demonstration corridors are protected and cannot be deleted";
  }

  function _renderManageCorridorsList() {
    const listEl = document.getElementById("manageCorridorsList");
    if (!listEl) return;
    listEl.innerHTML = corridorCatalog
      .map((c) => {
        const isProtected = Boolean(c.is_demo_corridor || !c.deletable);
        const segCount = c.summary?.segment_count ?? "—";
        const lenKm = c.summary?.total_length_km ?? "—";
        const badgeHtml = isProtected
          ? '<span class="badge badge-navy">Protected Demo</span>'
          : '<span class="badge badge-teal">Custom OSM</span>';
        const actionHtml = isProtected
          ? '<span class="manage-locked-text">Protected</span>'
          : `<button type="button" class="btn btn-danger-outline btn-sm manage-del-btn" data-cid="${c.id}">Delete</button>`;

        return `
          <div class="manage-corridor-row">
            <div class="manage-corridor-meta">
              <div class="manage-corridor-title">${c.name}</div>
              <div class="manage-corridor-sub">${badgeHtml} <span>${lenKm} km &bull; ${segCount} segments</span></div>
            </div>
            <div class="manage-corridor-actions">
              <button type="button" class="btn btn-ghost btn-sm manage-select-btn" data-cid="${c.id}">Load</button>
              ${actionHtml}
            </div>
          </div>
        `;
      })
      .join("");

    listEl.querySelectorAll(".manage-select-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        currentCorridorId = btn.dataset.cid;
        document.getElementById("corridorSelect").value = currentCorridorId;
        _syncDeleteButtonState();
        document.getElementById("manageCorridorsModal").hidden = true;
        loadActiveCorridor();
      });
    });

    listEl.querySelectorAll(".manage-del-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const meta = corridorCatalog.find((c) => c.id === btn.dataset.cid);
        if (meta) openDeleteConfirmation(meta);
      });
    });
  }

  async function loadCorridorCatalog(preferId) {
    const resp = await fetch("/api/corridors");
    const payload = await resp.json();
    const select = document.getElementById("corridorSelect");
    const corridors = payload.corridors || [];
    corridorCatalog = corridors;

    select.innerHTML = corridors
      .map((c) => {
        const tag = c.is_demo_corridor ? "[Demo]" : "[Custom OSM]";
        return `<option value="${c.id}">${tag} ${c.name}</option>`;
      })
      .join("");

    if (preferId && corridors.some((c) => c.id === preferId)) {
      currentCorridorId = preferId;
    } else if (!currentCorridorId || !corridors.some((c) => c.id === currentCorridorId)) {
      currentCorridorId = corridors.length > 0 ? corridors[0].id : null;
    }
    if (currentCorridorId) {
      select.value = currentCorridorId;
    }
    _syncDeleteButtonState();
    await loadActiveCorridor();
  }

  async function loadActiveCorridor() {
    if (!currentCorridorId) return;
    document.getElementById("corridorTitle").textContent = "Loading corridor & condition context...";
    try {
      const resp = await fetch(
        `/api/corridors/${encodeURIComponent(currentCorridorId)}?scenario=${encodeURIComponent(currentScenario)}`
      );
      const data = await resp.json();
      if (!resp.ok) throw new Error(data.error || "Failed to load corridor.");
      renderCorridorData(data);
    } catch (err) {
      document.getElementById("corridorTitle").textContent = "Error loading corridor";
      document.getElementById("corridorDesc").textContent = err.message;
    }
  }

  function renderCorridorData(data) {
    activeCorridorData = data;

    // Banner
    const provBadge = document.getElementById("corridorProvenanceBadge");
    if (data.is_demo_corridor) {
      provBadge.className = "badge badge-navy";
      provBadge.textContent = "PRE-EXTRACTED OSM DEMO CORRIDOR";
    } else {
      provBadge.className = "badge badge-teal";
      provBadge.textContent = "LIVE OSMNX CORRIDOR";
    }
    document.getElementById("corridorRegionBadge").textContent = data.region || "Rural Corridor";
    document.getElementById("corridorTitle").textContent = data.name;
    document.getElementById("corridorDesc").textContent = data.description || "";

    // Weather strip
    const w = data.weather_context || {};
    const flags = w.flags || {};
    const wBadge = document.getElementById("weatherSourceBadge");
    if (w.is_live) {
      wBadge.className = "badge badge-teal";
      wBadge.textContent = "LIVE OPEN-METEO";
    } else if (w.is_simulated) {
      wBadge.className = "badge badge-amber";
      wBadge.textContent = "SIMULATED SCENARIO";
    } else {
      wBadge.className = "badge badge-muted";
      wBadge.textContent = "FALLBACK REFERENCE";
    }

    document.getElementById("weatherObservedAt").textContent = w.observed_at
      ? `Ref: ${String(w.observed_at).replace("T", " ").slice(0, 16)}`
      : "";

    const tempStr = w.temperature_c != null ? `${w.temperature_c}°C` : "—";
    const rainStr = w.rain_mm != null ? `${w.rain_mm} mm` : "0.0 mm";
    const visStr = w.visibility_m != null ? `${(w.visibility_m / 1000).toFixed(1)} km` : "—";
    const solarStr = flags.is_night ? "Night-time" : "Daylight";
    document.getElementById("weatherMetricsText").textContent =
      `${w.weather_summary || "Conditions"} • Temp: ${tempStr} • Rain: ${rainStr} • Visibility: ${visStr} • ${solarStr}`;

    // KPI Cards
    const s = data.summary || {};
    const tc = s.tier_counts || {};
    document.getElementById("kpiLength").textContent = `${s.total_length_km ?? "—"} km`;
    document.getElementById("kpiSegments").textContent =
      `${s.segment_count ?? 0} segments (~200 m) • ${s.junction_count ?? 0} junctions • ${s.settlement_count ?? 0} settlements`;

    document.getElementById("kpiRiskScore").textContent = `Max ${s.max_risk_score ?? "—"} / Avg ${s.avg_risk_score ?? "—"}`;
    document.getElementById("kpiRiskCounts").textContent =
      `${tc.High ?? 0} High • ${tc.Elevated ?? 0} Elevated (heuristic index)`;

    document.getElementById("kpiMinAdvisory").textContent =
      s.min_advisory_kmh != null ? `${s.min_advisory_kmh} km/h` : "—";
    document.getElementById("kpiAdvisoryNote").textContent =
      "Informational guidance — capped at posted/reference limit";

    const flagsEl = document.getElementById("kpiConditionFlags");
    const activeFlags = [];
    if (flags.is_wet) activeFlags.push('<span class="badge badge-elevated">Wet Caution</span>');
    if (flags.is_fog) activeFlags.push('<span class="badge badge-high">Low Visibility / Fog</span>');
    if (flags.is_night) activeFlags.push('<span class="badge badge-navy">Night-Time</span>');
    if (activeFlags.length === 0) activeFlags.push('<span class="badge badge-low">Clear Daylight</span>');
    flagsEl.innerHTML = activeFlags.join(" ");

    // Map, Authority Table, Driver HUD, Data Availability
    window.SafeCorridorMap.renderCorridor(data);
    window.SafeCorridorMap.setLayerVisibility("junctions", document.getElementById("toggleJunctions").checked);
    window.SafeCorridorMap.setLayerVisibility("settlements", document.getElementById("toggleSettlements").checked);
    window.SafeCorridorMap.invalidateSize();

    const defaultSegId =
      (data.ranked_segments && data.ranked_segments[0]?.segment_id) ||
      (data.segments && data.segments[0]?.segment_id) ||
      null;

    window.SafeCorridorAuthority.renderRankingTable(data, defaultSegId);
    window.SafeCorridorAuthority.renderDataAvailability(data);
    window.SafeCorridorDriver.loadCorridor(data);

    if (defaultSegId) {
      selectSegment(defaultSegId, false);
    } else if (window.SafeCorridorChat) {
      selectedSegmentId = null;
      window.SafeCorridorChat.onContextChanged();
    }
  }

  function selectSegment(segmentId, zoomMap) {
    if (!activeCorridorData) return;
    const seg = (activeCorridorData.segments || []).find((s) => s.segment_id === segmentId);
    if (!seg) return;
    selectedSegmentId = segmentId;
    window.SafeCorridorMap.highlightSegment(segmentId, zoomMap);
    window.SafeCorridorAuthority.renderInspector(seg);
    if (window.SafeCorridorChat) {
      window.SafeCorridorChat.onContextChanged();
    }
  }

  document.addEventListener("DOMContentLoaded", init);
})();
