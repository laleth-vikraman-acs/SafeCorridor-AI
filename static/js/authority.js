/**
 * SafeCorridor AI — Authority Dashboard, Ranking Table & Explainability Inspector
 */
window.SafeCorridorAuthority = (function () {
  const FACTOR_LABELS = [
    { key: "curvature", label: "Curvature & Bend" },
    { key: "junction", label: "Junction Proximity" },
    { key: "settlement", label: "Settlement / VRU" },
    { key: "gradient", label: "Gradient & Descent" },
    { key: "context_condition", label: "Context & Conditions" },
  ];

  let currentFilter = "all";
  let lastData = null;
  let selectedId = null;
  let onRowSelect = null;

  function tierBadgeClass(tier) {
    const t = (tier || "").toLowerCase();
    if (t === "high") return "badge badge-high";
    if (t === "elevated") return "badge badge-elevated";
    if (t === "moderate") return "badge badge-moderate";
    return "badge badge-low";
  }

  function init(onSelectSegment) {
    onRowSelect = onSelectSegment;
    document.querySelectorAll(".filter-pill").forEach((btn) => {
      btn.addEventListener("click", () => {
        document.querySelectorAll(".filter-pill").forEach((b) => b.classList.remove("active"));
        btn.classList.add("active");
        currentFilter = btn.dataset.filter || "all";
        if (lastData) renderRankingTable(lastData, selectedId);
      });
    });
  }

  function _passesFilter(row) {
    if (currentFilter === "high_elevated") {
      return row.risk_tier === "High" || row.risk_tier === "Elevated";
    }
    if (currentFilter === "curves") {
      return row.min_curve_radius_m !== null && row.min_curve_radius_m < 180;
    }
    if (currentFilter === "settlements") {
      return row.nearest_settlement_m !== null && row.nearest_settlement_m <= 300;
    }
    return true;
  }

  function renderRankingTable(corridorData, activeSegmentId) {
    lastData = corridorData;
    selectedId = activeSegmentId;
    const tbody = document.getElementById("rankingTableBody");
    const countEl = document.getElementById("rankedCountLabel");
    if (!tbody) return;

    const rows = (corridorData.ranked_segments || []).filter(_passesFilter);
    countEl.textContent = `${rows.length} of ${(corridorData.ranked_segments || []).length} segments`;

    if (rows.length === 0) {
      tbody.innerHTML =
        '<tr><td colspan="5" style="text-align:center;color:#64748b;padding:18px;">No segments match this filter.</td></tr>';
      return;
    }

    tbody.innerHTML = rows
      .map((row) => {
        const isSel = row.segment_id === selectedId ? "selected-row" : "";
        const chStart = (row.start_chainage_m / 1000).toFixed(2);
        const chEnd = (row.end_chainage_m / 1000).toFixed(2);
        const adv = row.advisory_speed_kmh != null ? `${row.advisory_speed_kmh} km/h` : "—";
        const primaryTag = _primaryHazardLabel(row);

        return `
          <tr class="${isSel}" data-seg-id="${row.segment_id}">
            <td class="mono"><strong>#${row.risk_rank}</strong></td>
            <td>
              <strong class="mono">${row.segment_id}</strong>
              <span class="seg-cell-sub">${chStart}–${chEnd} km</span>
            </td>
            <td>
              <span class="${tierBadgeClass(row.risk_tier)}">${row.risk_score} &bull; ${row.risk_tier}</span>
            </td>
            <td class="mono"><strong>${adv}</strong></td>
            <td class="hazard-cell">${primaryTag}</td>
          </tr>
        `;
      })
      .join("");

    tbody.querySelectorAll("tr[data-seg-id]").forEach((tr) => {
      tr.addEventListener("click", () => {
        const sid = tr.dataset.segId;
        if (onRowSelect) onRowSelect(sid, true);
      });
    });
  }

  function _primaryHazardLabel(row) {
    if (row.min_curve_radius_m !== null && row.min_curve_radius_m < 140) {
      return `Curve R≈${Math.round(row.min_curve_radius_m)} m`;
    }
    if (row.nearest_settlement_m !== null && row.nearest_settlement_m <= 250) {
      return row.nearest_settlement_name ? `Near ${row.nearest_settlement_name}` : "Settlement zone";
    }
    if (row.nearest_junction_m !== null && row.nearest_junction_m <= 60) {
      return `Junction (${Math.round(row.nearest_junction_m)} m)`;
    }
    if (row.gradient_pct !== null && Math.abs(row.gradient_pct) >= 4.5) {
      return `Slope ${row.gradient_pct > 0 ? "+" : ""}${row.gradient_pct}%`;
    }
    return row.min_curve_radius_m !== null ? `Bend R≈${Math.round(row.min_curve_radius_m)} m` : "Alignment";
  }

  function renderInspector(seg) {
    if (!seg) return;
    selectedId = seg.segment_id;

    // Update row selection highlight and scroll within table container only (without scrolling outer page)
    const tableScroll = document.querySelector(".table-scroll");
    document.querySelectorAll("#rankingTableBody tr").forEach((tr) => {
      const match = tr.dataset.segId === seg.segment_id;
      tr.classList.toggle("selected-row", match);
      if (match && tableScroll) {
        const rowTop = tr.offsetTop;
        const rowBottom = rowTop + tr.offsetHeight;
        const viewTop = tableScroll.scrollTop;
        const viewBottom = viewTop + tableScroll.clientHeight;
        if (rowTop < viewTop + 40) {
          tableScroll.scrollTop = Math.max(0, rowTop - 44);
        } else if (rowBottom > viewBottom) {
          tableScroll.scrollTop = rowBottom - tableScroll.clientHeight + 8;
        }
      }
    });

    const chStart = (seg.start_chainage_m / 1000).toFixed(2);
    const chEnd = (seg.end_chainage_m / 1000).toFixed(2);

    document.getElementById("inspSegmentTitle").textContent = `${seg.segment_id} • ${seg.road_name}`;
    const badge = document.getElementById("inspTierBadge");
    badge.className = tierBadgeClass(seg.risk_tier);
    badge.textContent = `${seg.risk_tier} (${seg.risk_score}/100)`;

    document.getElementById("inspSegmentMeta").textContent =
      `Chainage ${chStart}–${chEnd} km (${seg.length_m} m) • Class: ${seg.highway} • Curve class: ${seg.curve_class}`;

    const advEl = document.getElementById("inspAdvisoryValue");
    advEl.textContent = seg.advisory_speed_kmh != null ? `${seg.advisory_speed_kmh} km/h` : "Withheld";

    const meta = seg.speed_calculation_meta || {};
    const postedEl = document.getElementById("inspPostedLimit");
    if (meta.posted_limit_mapped) {
      postedEl.textContent = `Posted limit: ${meta.posted_limit_kmh} km/h (OSM)`;
    } else if (meta.reference_ceiling_kmh) {
      postedEl.textContent = `Posted limit: Unmapped (ref cap ${meta.reference_ceiling_kmh} km/h)`;
    } else {
      postedEl.textContent = "Posted limit: Unmapped";
    }

    document.getElementById("inspExplanation").textContent = seg.explanation || "—";
    document.getElementById("inspPrompts").textContent = (seg.inspection_prompts || []).join(" • ") || "—";

    document.getElementById("inspRadius").textContent =
      seg.min_curve_radius_m != null ? `${seg.min_curve_radius_m} m` : "Straight / >500 m";
    document.getElementById("inspGradient").textContent =
      seg.gradient_pct != null ? `${seg.gradient_pct > 0 ? "+" : ""}${seg.gradient_pct}%` : "Unavailable";
    document.getElementById("inspJunction").textContent =
      seg.nearest_junction_m != null ? `${seg.nearest_junction_m} m` : "None nearby";
    document.getElementById("inspSettlement").textContent =
      seg.nearest_settlement_m != null
        ? `${seg.nearest_settlement_m} m${seg.nearest_settlement_name ? ` (${seg.nearest_settlement_name})` : ""}`
        : "None within 1.2 km";

    document.getElementById("inspTotalScore").textContent = seg.risk_score;

    const barsEl = document.getElementById("inspFactorBars");
    const contrib = seg.factor_contributions || {};
    const weights = seg.effective_weights || {};

    barsEl.innerHTML = FACTOR_LABELS.map(({ key, label }) => {
      const pts = Number(contrib[key] || 0);
      const maxPts = Number(weights[key] || 0) * 100;
      const pctOfMax = maxPts > 0 ? Math.min(100, (pts / maxPts) * 100) : 0;
      const weightLabel = maxPts > 0 ? `${Math.round(maxPts)}% wt` : "N/A";
      const ptsText = key === "gradient" && seg.gradient_pct == null ? "N/A" : `${pts.toFixed(1)} pts`;

      return `
        <div class="factor-row">
          <span class="factor-name">${label} (${weightLabel})</span>
          <div class="factor-track">
            <div class="factor-fill" style="width: ${pctOfMax.toFixed(1)}%"></div>
          </div>
          <span class="factor-pts">${ptsText}</span>
        </div>
      `;
    }).join("");
  }

  function renderDataAvailability(corridorData) {
    const listEl = document.getElementById("dataAvailabilityList");
    if (!listEl) return;
    const avail = corridorData.data_availability || {};
    const entries = [
      ["Road Centreline Geometry", avail.road_geometry],
      ["Terrain Elevation / Gradient", avail.elevation_gradient],
      ["Posted Speed Limits (OSM)", avail.posted_speed_limits],
      ["Junction Topology", avail.junctions],
      ["Settlements & Land-Use", avail.settlements],
      ["Meteorological / Solar Context", avail.weather_context],
      ["Superelevation & Surface State", avail.superelevation_pavement],
    ];

    listEl.innerHTML = entries
      .map(
        ([k, v]) => `
        <div class="avail-row">
          <span class="avail-key">${k}</span>
          <span class="avail-val">${v || "Unavailable"}</span>
        </div>
      `
      )
      .join("");
  }

  return {
    init,
    renderRankingTable,
    renderInspector,
    renderDataAvailability,
  };
})();
