/**
 * SafeCorridor AI — Corridor Location Picker
 * OpenStreetMap Nominatim autocomplete search, interactive Leaflet marker/click picker,
 * reverse geocoding, and bidirectional sync with manual lat/lon inputs.
 */
window.SafeCorridorLocationPicker = (function () {
  let initialized = false;
  let pickerMap = null;
  let startMarker = null;
  let endMarker = null;
  let connectorLine = null;

  let activeTarget = "start"; // "start" | "end"
  let searchDebounceTimer = null;
  let searchAbortController = null;
  let searchSeq = 0;
  let currentResults = [];
  let activeResultIndex = -1;

  const reverseControllers = { start: null, end: null };
  const reverseSeq = { start: 0, end: 0 };

  function _escapeHtml(str) {
    return String(str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function _formatCoord(val) {
    return Number(val).toFixed(4);
  }

  function _haversineKm(lat1, lon1, lat2, lon2) {
    const toRad = (d) => (d * Math.PI) / 180;
    const R = 6371;
    const dLat = toRad(lat2 - lat1);
    const dLon = toRad(lon2 - lon1);
    const a =
      Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
    return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  }

  function _readInputs(endpoint) {
    const latId = endpoint === "start" ? "extStartLat" : "extEndLat";
    const lonId = endpoint === "start" ? "extStartLon" : "extEndLon";
    const lat = parseFloat(document.getElementById(latId)?.value);
    const lon = parseFloat(document.getElementById(lonId)?.value);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
    if (lat < -90 || lat > 90 || lon < -180 || lon > 180) return null;
    return { lat, lon };
  }

  function _writeInputs(endpoint, lat, lon) {
    const latEl = document.getElementById(endpoint === "start" ? "extStartLat" : "extEndLat");
    const lonEl = document.getElementById(endpoint === "start" ? "extStartLon" : "extEndLon");
    if (latEl) latEl.value = _formatCoord(lat);
    if (lonEl) lonEl.value = _formatCoord(lon);
    _updateSpanInfo();
  }

  function _updateSpanInfo() {
    const spanEl = document.getElementById("extSpanInfo");
    if (!spanEl) return;
    const s = _readInputs("start");
    const e = _readInputs("end");
    if (!s || !e) {
      spanEl.textContent = "Enter valid coordinates";
      spanEl.classList.remove("is-warn");
      return;
    }
    const km = _haversineKm(s.lat, s.lon, e.lat, e.lon);
    const overLimit = km > 100.0;
    spanEl.textContent = overLimit
      ? `Span: ~${km.toFixed(1)} km (exceeds 100 km extraction limit)`
      : `Straight-line span: ~${km.toFixed(1)} km (max 100 km)`;
    spanEl.classList.toggle("is-warn", overLimit);
  }

  function _setTarget(target) {
    activeTarget = target === "end" ? "end" : "start";
    const startBtn = document.getElementById("extPickTargetStart");
    const endBtn = document.getElementById("extPickTargetEnd");
    const startCard = document.getElementById("extStartAddrCard");
    const endCard = document.getElementById("extEndAddrCard");
    const searchInput = document.getElementById("extLocSearchInput");

    if (startBtn) startBtn.classList.toggle("active", activeTarget === "start");
    if (endBtn) endBtn.classList.toggle("active", activeTarget === "end");
    if (startCard) startCard.classList.toggle("loc-addr-active", activeTarget === "start");
    if (endCard) endCard.classList.toggle("loc-addr-active", activeTarget === "end");
    if (searchInput) {
      searchInput.placeholder =
        activeTarget === "start"
          ? "Search OpenStreetMap place, road, village, or address for Start (A)..."
          : "Search OpenStreetMap place, road, village, or address for End (B)...";
    }
  }

  function _setAddressDisplay(endpoint, { placeName, fullAddress, statusText, statusTone }) {
    const placeEl = document.getElementById(
      endpoint === "start" ? "extStartPlaceName" : "extEndPlaceName"
    );
    const addrEl = document.getElementById(
      endpoint === "start" ? "extStartAddress" : "extEndAddress"
    );
    const statusEl = document.getElementById(
      endpoint === "start" ? "extStartAddrStatus" : "extEndAddrStatus"
    );
    if (placeEl && placeName != null) placeEl.textContent = placeName;
    if (addrEl && fullAddress != null) addrEl.textContent = fullAddress;
    if (statusEl) {
      statusEl.textContent = statusText || "";
      statusEl.className = "loc-addr-state";
      if (statusTone === "loading") statusEl.classList.add("is-loading");
      else if (statusTone === "warn") statusEl.classList.add("is-warn");
      else if (statusTone === "ok") statusEl.classList.add("is-ok");
    }
  }

  function _createPinIcon(letter, cls) {
    return L.divIcon({
      className: "loc-pin-icon-wrap",
      html: `<div class="loc-map-pin ${cls}">${letter}</div>`,
      iconSize: [28, 28],
      iconAnchor: [14, 14],
    });
  }

  function _ensureMap() {
    const container = document.getElementById("extPickerMap");
    if (!container || typeof L === "undefined") return;
    if (!pickerMap) {
      const s = _readInputs("start") || { lat: 11.503, lon: 77.241 };
      pickerMap = L.map("extPickerMap", { zoomControl: true }).setView([s.lat, s.lon], 12);
      L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
        attribution:
          '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
        maxZoom: 19,
      }).addTo(pickerMap);

      pickerMap.on("click", (e) => {
        const { lat, lng } = e.latlng;
        placeEndpointAt(activeTarget, lat, lng, { moveMap: false, fetchAddress: true });
      });
    }
    _syncMarkers(true);
  }

  function _syncMarkers(fitBounds) {
    if (!pickerMap || typeof L === "undefined") return;
    const s = _readInputs("start");
    const e = _readInputs("end");

    if (s) {
      if (!startMarker) {
        startMarker = L.marker([s.lat, s.lon], {
          draggable: true,
          icon: _createPinIcon("A", "loc-pin-start"),
          title: "Drag to reposition Start Point (A)",
        }).addTo(pickerMap);
        startMarker.on("dragstart", () => _setTarget("start"));
        startMarker.on("dragend", () => {
          const ll = startMarker.getLatLng();
          placeEndpointAt("start", ll.lat, ll.lng, { moveMap: false, fetchAddress: true });
        });
      } else {
        startMarker.setLatLng([s.lat, s.lon]);
      }
    }

    if (e) {
      if (!endMarker) {
        endMarker = L.marker([e.lat, e.lon], {
          draggable: true,
          icon: _createPinIcon("B", "loc-pin-end"),
          title: "Drag to reposition End Point (B)",
        }).addTo(pickerMap);
        endMarker.on("dragstart", () => _setTarget("end"));
        endMarker.on("dragend", () => {
          const ll = endMarker.getLatLng();
          placeEndpointAt("end", ll.lat, ll.lng, { moveMap: false, fetchAddress: true });
        });
      } else {
        endMarker.setLatLng([e.lat, e.lon]);
      }
    }

    if (s && e) {
      const pts = [
        [s.lat, s.lon],
        [e.lat, e.lon],
      ];
      if (!connectorLine) {
        connectorLine = L.polyline(pts, {
          color: "#0f2942",
          weight: 2.5,
          dashArray: "6, 6",
          opacity: 0.75,
        }).addTo(pickerMap);
      } else {
        connectorLine.setLatLngs(pts);
      }
      if (fitBounds) {
        pickerMap.fitBounds(L.latLngBounds(pts), { padding: [32, 32], maxZoom: 13 });
      }
    } else if (fitBounds && (s || e)) {
      const pt = s || e;
      pickerMap.setView([pt.lat, pt.lon], 13);
    }
    _updateSpanInfo();
  }

  async function reverseLookupEndpoint(endpoint, lat, lon) {
    if (reverseControllers[endpoint]) {
      try {
        reverseControllers[endpoint].abort();
      } catch (_) {}
    }
    const ctrl = new AbortController();
    reverseControllers[endpoint] = ctrl;
    reverseSeq[endpoint] += 1;
    const mySeq = reverseSeq[endpoint];

    _setAddressDisplay(endpoint, {
      placeName: `Coordinates (${_formatCoord(lat)}, ${_formatCoord(lon)})`,
      fullAddress: "Retrieving OpenStreetMap address...",
      statusText: "Looking up...",
      statusTone: "loading",
    });

    try {
      const resp = await fetch(
        `/api/geocode/reverse?lat=${encodeURIComponent(lat)}&lon=${encodeURIComponent(lon)}`,
        { signal: ctrl.signal }
      );
      const data = await resp.json().catch(() => ({}));
      if (mySeq !== reverseSeq[endpoint] || ctrl.signal.aborted) return;

      if (!resp.ok) {
        _setAddressDisplay(endpoint, {
          placeName: `Coordinates (${_formatCoord(lat)}, ${_formatCoord(lon)})`,
          fullAddress:
            data.error || "Address lookup temporarily unavailable. Manual coordinates are saved.",
          statusText: resp.status === 429 ? "Rate limited" : "Lookup failed",
          statusTone: "warn",
        });
        return;
      }

      if (!data.available) {
        _setAddressDisplay(endpoint, {
          placeName: data.place_name || `Coordinates (${_formatCoord(lat)}, ${_formatCoord(lon)})`,
          fullAddress:
            data.full_address ||
            `No OpenStreetMap address available at ${_formatCoord(lat)}, ${_formatCoord(lon)}.`,
          statusText: "Unavailable",
          statusTone: "warn",
        });
        return;
      }

      _setAddressDisplay(endpoint, {
        placeName: data.place_name,
        fullAddress: data.full_address,
        statusText: data.cache_hit ? "Cached" : "OSM Address",
        statusTone: "ok",
      });
    } catch (err) {
      if (err && err.name === "AbortError") return;
      if (mySeq !== reverseSeq[endpoint]) return;
      _setAddressDisplay(endpoint, {
        placeName: `Coordinates (${_formatCoord(lat)}, ${_formatCoord(lon)})`,
        fullAddress: "Could not retrieve address (network error). Manual coordinates remain usable.",
        statusText: "Offline",
        statusTone: "warn",
      });
    } finally {
      if (reverseControllers[endpoint] === ctrl) reverseControllers[endpoint] = null;
    }
  }

  function placeEndpointAt(endpoint, lat, lon, options) {
    const opts = options || {};
    _writeInputs(endpoint, lat, lon);
    _syncMarkers(false);
    if (opts.moveMap && pickerMap) {
      pickerMap.setView([lat, lon], Math.max(pickerMap.getZoom() || 12, 14), { animate: true });
    }
    if (opts.selectedMeta) {
      // Cancel any pending reverse lookup for this endpoint since full metadata was chosen
      if (reverseControllers[endpoint]) {
        try {
          reverseControllers[endpoint].abort();
        } catch (_) {}
      }
      reverseSeq[endpoint] += 1;
      _setAddressDisplay(endpoint, {
        placeName: opts.selectedMeta.place_name,
        fullAddress: opts.selectedMeta.full_address,
        statusText: "Selected",
        statusTone: "ok",
      });
    } else if (opts.fetchAddress !== false) {
      reverseLookupEndpoint(endpoint, lat, lon);
    }
  }

  function _setSearchStatus(msg, isError) {
    const el = document.getElementById("extLocSearchStatus");
    if (!el) return;
    if (!msg) {
      el.hidden = true;
      el.textContent = "";
      el.className = "loc-search-status";
      return;
    }
    el.hidden = false;
    el.textContent = msg;
    el.className = "loc-search-status" + (isError ? " is-error" : "");
  }

  function _hideResults() {
    const listEl = document.getElementById("extLocSearchResults");
    if (listEl) {
      listEl.hidden = true;
      listEl.innerHTML = "";
    }
    currentResults = [];
    activeResultIndex = -1;
  }

  function _renderResults(payload) {
    const listEl = document.getElementById("extLocSearchResults");
    if (!listEl) return;

    const results = payload.results || [];
    currentResults = results;
    activeResultIndex = -1;

    if (results.length === 0) {
      listEl.innerHTML =
        '<div class="loc-result-empty">No matching OpenStreetMap locations found. Try adding town/district/state, or click on the map.</div>';
      listEl.hidden = false;
      _setSearchStatus("No results found.", false);
      return;
    }

    if (payload.ambiguous) {
      _setSearchStatus(
        `${results.length} matching places found — select the exact location below.`,
        false
      );
    } else {
      _setSearchStatus("1 match found — click to select.", false);
    }

    listEl.innerHTML = results
      .map(
        (r, idx) => `
        <button
          type="button"
          class="loc-result-item"
          role="option"
          aria-selected="false"
          data-idx="${idx}"
        >
          <div class="loc-result-top">
            <strong class="loc-result-name">${_escapeHtml(r.place_name)}</strong>
            <div class="loc-result-meta">
              ${r.category_label ? `<span class="loc-result-cat loc-cat-${_escapeHtml(r.category_group || "other")}">${_escapeHtml(r.category_label)}</span>` : ""}
              <span class="loc-result-sub">${_escapeHtml(r.subtitle || "")}</span>
            </div>
          </div>
          <div class="loc-result-addr">${_escapeHtml(r.full_address)}</div>
        </button>
      `
      )
      .join("");
    listEl.hidden = false;

    listEl.querySelectorAll(".loc-result-item").forEach((btn) => {
      btn.addEventListener("click", () => {
        const item = currentResults[Number(btn.dataset.idx)];
        if (item) _selectSuggestion(item);
      });
    });
  }

  function _highlightActiveResult() {
    const listEl = document.getElementById("extLocSearchResults");
    if (!listEl) return;
    listEl.querySelectorAll(".loc-result-item").forEach((el, idx) => {
      const isAct = idx === activeResultIndex;
      el.classList.toggle("active", isAct);
      el.setAttribute("aria-selected", String(isAct));
      if (isAct && typeof el.scrollIntoView === "function") {
        el.scrollIntoView({ block: "nearest" });
      }
    });
  }

  function _selectSuggestion(item) {
    const searchInput = document.getElementById("extLocSearchInput");
    if (searchInput) searchInput.value = item.place_name;
    _hideResults();
    _setSearchStatus("", false);
    placeEndpointAt(activeTarget, item.lat, item.lon, {
      moveMap: true,
      selectedMeta: item,
    });
  }

  async function _runSearch(rawQuery) {
    const q = (rawQuery || "").trim();
    if (q.length < 2) {
      _hideResults();
      _setSearchStatus(q.length === 1 ? "Type at least 2 characters to search..." : "", false);
      return;
    }

    if (searchAbortController) {
      try {
        searchAbortController.abort();
      } catch (_) {}
    }
    const ctrl = new AbortController();
    searchAbortController = ctrl;
    searchSeq += 1;
    const mySeq = searchSeq;

    _setSearchStatus("Searching OpenStreetMap locations...", false);

    try {
      const resp = await fetch(`/api/geocode/search?q=${encodeURIComponent(q)}&limit=10`, {
        signal: ctrl.signal,
      });
      const data = await resp.json().catch(() => ({}));
      if (mySeq !== searchSeq || ctrl.signal.aborted) return;

      if (!resp.ok) {
        _hideResults();
        _setSearchStatus(data.error || `Location search failed (HTTP ${resp.status}).`, true);
        return;
      }
      _renderResults(data);
    } catch (err) {
      if (err && err.name === "AbortError") return;
      if (mySeq !== searchSeq) return;
      _hideResults();
      _setSearchStatus("Unable to reach OpenStreetMap search. Use map click or manual coordinates.", true);
    } finally {
      if (searchAbortController === ctrl) searchAbortController = null;
    }
  }

  function init() {
    if (initialized) return;
    initialized = true;

    const startBtn = document.getElementById("extPickTargetStart");
    const endBtn = document.getElementById("extPickTargetEnd");
    const searchInput = document.getElementById("extLocSearchInput");
    const clearBtn = document.getElementById("extLocSearchClearBtn");
    const startCard = document.getElementById("extStartAddrCard");
    const endCard = document.getElementById("extEndAddrCard");

    if (startBtn) startBtn.addEventListener("click", () => _setTarget("start"));
    if (endBtn) endBtn.addEventListener("click", () => _setTarget("end"));
    if (startCard) startCard.addEventListener("click", () => _setTarget("start"));
    if (endCard) endCard.addEventListener("click", () => _setTarget("end"));

    if (searchInput) {
      searchInput.addEventListener("input", () => {
        const val = searchInput.value;
        if (clearBtn) clearBtn.hidden = !val.trim();
        if (searchDebounceTimer) clearTimeout(searchDebounceTimer);
        searchDebounceTimer = setTimeout(() => _runSearch(val), 420);
      });

      searchInput.addEventListener("keydown", (e) => {
        if (e.key === "ArrowDown" && currentResults.length > 0) {
          e.preventDefault();
          activeResultIndex = (activeResultIndex + 1) % currentResults.length;
          _highlightActiveResult();
        } else if (e.key === "ArrowUp" && currentResults.length > 0) {
          e.preventDefault();
          activeResultIndex =
            activeResultIndex <= 0 ? currentResults.length - 1 : activeResultIndex - 1;
          _highlightActiveResult();
        } else if (e.key === "Enter" && currentResults.length > 0) {
          // Do not submit the corridor extraction form while picking an autocomplete option
          e.preventDefault();
          const chosen =
            currentResults[activeResultIndex >= 0 ? activeResultIndex : 0];
          if (chosen) _selectSuggestion(chosen);
        } else if (e.key === "Escape") {
          _hideResults();
        }
      });
    }

    if (clearBtn) {
      clearBtn.addEventListener("click", () => {
        if (searchInput) searchInput.value = "";
        clearBtn.hidden = true;
        _hideResults();
        _setSearchStatus("", false);
        searchInput?.focus();
      });
    }

    document.addEventListener("click", (e) => {
      const listEl = document.getElementById("extLocSearchResults");
      if (
        listEl &&
        !listEl.hidden &&
        !listEl.contains(e.target) &&
        e.target !== searchInput
      ) {
        _hideResults();
      }
    });

    // Keep manual coordinate inputs unchanged and bidirectional with map + reverse geocode
    [
      ["extStartLat", "start"],
      ["extStartLon", "start"],
      ["extEndLat", "end"],
      ["extEndLon", "end"],
    ].forEach(([id, endpoint]) => {
      const el = document.getElementById(id);
      if (!el) return;
      el.addEventListener("change", () => {
        const coords = _readInputs(endpoint);
        if (!coords) {
          _updateSpanInfo();
          return;
        }
        _syncMarkers(false);
        if (pickerMap) pickerMap.panTo([coords.lat, coords.lon]);
        reverseLookupEndpoint(endpoint, coords.lat, coords.lon);
      });
    });
  }

  function onModalOpened() {
    init();
    _ensureMap();
    _updateSpanInfo();
    setTimeout(() => {
      if (pickerMap) {
        pickerMap.invalidateSize(false);
        _syncMarkers(true);
      }
    }, 60);
  }

  function onModalClosed() {
    _hideResults();
    _setSearchStatus("", false);
  }

  return {
    init,
    onModalOpened,
    onModalClosed,
    placeEndpointAt,
    setTarget: _setTarget,
  };
})();
