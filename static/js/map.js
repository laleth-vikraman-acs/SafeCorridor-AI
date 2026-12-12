/**
 * SafeCorridor AI — Interactive Leaflet Map Module
 */
window.SafeCorridorMap = (function () {
  const TIER_COLORS = {
    High: "#dc2626",
    Elevated: "#ea580c",
    Moderate: "#d97706",
    Low: "#0d9488",
  };

  let map = null;
  let casingLayer = null;
  let segmentsLayer = null;
  let highlightLayer = null;
  let junctionsLayer = null;
  let settlementsLayer = null;
  let vehicleLayer = null;
  let segmentPolylines = {};
  let lastCorridorBounds = null;
  let onSelectCallback = null;
  let tileErrorCount = 0;

  function _setTileNotice(visible, message) {
    const notice = document.getElementById("mapTileNotice");
    if (!notice) return;
    if (visible) {
      notice.textContent =
        message || "Basemap tiles temporarily unavailable — showing corridor overlay.";
      notice.hidden = false;
    } else {
      notice.hidden = true;
    }
  }

  function _attachTileHandlers(layer) {
    layer.on("tileerror", () => {
      tileErrorCount += 1;
      if (tileErrorCount >= 3) {
        _setTileNotice(
          true,
          "OpenStreetMap tiles could not be loaded (network/rate limit). Corridor geometry remains active."
        );
      }
    });
    layer.on("tileload", () => {
      if (tileErrorCount > 0) {
        tileErrorCount = 0;
        _setTileNotice(false);
      }
    });
  }

  function init(containerId, onSelectSegment) {
    onSelectCallback = onSelectSegment;
    map = L.map(containerId, {
      zoomControl: true,
      scrollWheelZoom: true,
    }).setView([11.32, 76.87], 11);

    const osmStandard = L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
      attribution:
        '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
      maxZoom: 19,
    });

    const osmHot = L.tileLayer("https://{s}.tile.openstreetmap.fr/hot/{z}/{x}/{y}.png", {
      attribution:
        '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors, HOT',
      maxZoom: 19,
    });

    const openTopo = L.tileLayer("https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png", {
      attribution:
        'Map data: &copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors, SRTM | Style: &copy; <a href="https://opentopomap.org">OpenTopoMap</a>',
      maxZoom: 17,
    });

    _attachTileHandlers(osmStandard);
    _attachTileHandlers(osmHot);
    _attachTileHandlers(openTopo);

    osmStandard.addTo(map);
    map.on("baselayerchange", () => {
      tileErrorCount = 0;
      _setTileNotice(false);
    });

    L.control
      .layers(
        {
          "OpenStreetMap Standard": osmStandard,
          "OSM Humanitarian (Light)": osmHot,
          "OpenTopoMap (Terrain)": openTopo,
        },
        null,
        { position: "topright" }
      )
      .addTo(map);

    casingLayer = L.layerGroup().addTo(map);
    segmentsLayer = L.layerGroup().addTo(map);
    highlightLayer = L.layerGroup().addTo(map);
    junctionsLayer = L.layerGroup().addTo(map);
    settlementsLayer = L.layerGroup().addTo(map);
    vehicleLayer = L.layerGroup().addTo(map);
  }

  function renderCorridor(corridorData) {
    if (!map) return;
    casingLayer.clearLayers();
    segmentsLayer.clearLayers();
    highlightLayer.clearLayers();
    junctionsLayer.clearLayers();
    settlementsLayer.clearLayers();
    vehicleLayer.clearLayers();
    segmentPolylines = {};
    lastCorridorBounds = null;

    const bounds = [];

    (corridorData.segments || []).forEach((seg) => {
      const latlngs = (seg.coordinates_geojson || []).map((pt) => [pt[1], pt[0]]);
      if (latlngs.length < 2) return;
      latlngs.forEach((ll) => bounds.push(ll));

      const color = TIER_COLORS[seg.risk_tier] || "#64748b";
      const isHigher = seg.risk_tier === "High" || seg.risk_tier === "Elevated";

      // Crisp dark/white casing improves contrast against OSM street colors
      L.polyline(latlngs, {
        color: "#0f2942",
        weight: isHigher ? 10 : 8,
        opacity: 0.4,
        lineCap: "round",
        interactive: false,
      }).addTo(casingLayer);

      const line = L.polyline(latlngs, {
        color,
        weight: isHigher ? 6.5 : 4.5,
        opacity: 0.95,
        lineCap: "round",
      });

      const advLabel = seg.advisory_speed_kmh ? `${seg.advisory_speed_kmh} km/h` : "Withheld";
      line.bindTooltip(
        `<strong>${seg.segment_id}</strong> &bull; Risk ${seg.risk_score}/100 (${seg.risk_tier})<br/>Advisory: ${advLabel}`,
        { sticky: true }
      );

      line.on("click", () => {
        if (onSelectCallback) onSelectCallback(seg.segment_id, false);
      });

      line.addTo(segmentsLayer);
      segmentPolylines[seg.segment_id] = { line, latlngs, seg, color };
    });

    (corridorData.junctions || []).forEach((j) => {
      L.circleMarker([j.lat, j.lon], {
        radius: 5,
        color: "#ffffff",
        weight: 1.5,
        fillColor: "#1d4ed8",
        fillOpacity: 0.92,
      })
        .bindTooltip(`Mapped Junction (${j.street_count}-way)`)
        .addTo(junctionsLayer);
    });

    (corridorData.settlements || []).forEach((s) => {
      L.circleMarker([s.lat, s.lon], {
        radius: 6,
        color: "#ffffff",
        weight: 1.5,
        fillColor: "#7c3aed",
        fillOpacity: 0.88,
      })
        .bindTooltip(`Settlement: ${s.name} (${s.place_type || "mapped"})`)
        .addTo(settlementsLayer);
    });

    if (bounds.length > 0) {
      lastCorridorBounds = L.latLngBounds(bounds);
      fitCorridor();
    }
  }

  function fitCorridor() {
    if (!map || !lastCorridorBounds) return;
    map.invalidateSize(false);
    map.fitBounds(lastCorridorBounds, { padding: [36, 36], maxZoom: 15 });
  }

  function highlightSegment(segmentId, zoomTo) {
    if (!map) return;
    highlightLayer.clearLayers();
    const entry = segmentPolylines[segmentId];
    if (!entry) return;

    // Outer navy halo + inner bright rim + bold colored core for unmistakable selection
    L.polyline(entry.latlngs, {
      color: "#0f2942",
      weight: 15,
      opacity: 0.65,
      lineCap: "round",
    }).addTo(highlightLayer);

    L.polyline(entry.latlngs, {
      color: "#ffffff",
      weight: 10,
      opacity: 0.95,
      lineCap: "round",
    }).addTo(highlightLayer);

    L.polyline(entry.latlngs, {
      color: entry.color,
      weight: 6.5,
      opacity: 1,
      lineCap: "round",
    }).addTo(highlightLayer);

    if (zoomTo) {
      map.invalidateSize(false);
      map.fitBounds(entry.line.getBounds(), { padding: [80, 80], maxZoom: 15 });
    }
  }

  function setLayerVisibility(type, visible) {
    if (!map) return;
    const layer = type === "junctions" ? junctionsLayer : settlementsLayer;
    if (!layer) return;
    if (visible && !map.hasLayer(layer)) {
      layer.addTo(map);
    } else if (!visible && map.hasLayer(layer)) {
      map.removeLayer(layer);
    }
  }

  function setVehiclePosition(lat, lon, label) {
    if (!map) return;
    vehicleLayer.clearLayers();
    if (lat == null || lon == null) return;

    L.circleMarker([lat, lon], {
      radius: 9,
      color: "#14b8a6",
      weight: 3,
      fillColor: "#0f2942",
      fillOpacity: 1,
    })
      .bindTooltip(label || "Simulated Vehicle", { permanent: false })
      .addTo(vehicleLayer);
  }

  function invalidateSize() {
    if (map) {
      setTimeout(() => {
        map.invalidateSize(false);
      }, 120);
    }
  }

  return {
    init,
    renderCorridor,
    fitCorridor,
    highlightSegment,
    setLayerVisibility,
    setVehiclePosition,
    invalidateSize,
  };
})();
