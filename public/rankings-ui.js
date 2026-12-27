(function () {
  "use strict";

  var FMT = window.AnubisFormat;
  var root = document.getElementById("rankings-root");
  if (!root || !FMT) return;

  var REFRESH_MS = 5 * 60 * 1000;
  var RETRY_MS = 3000;
  var METRIC_STORAGE_KEY = "anubis-live-ranking-metric";
  var METRIC_TONES = {
    tvl: "gold",
    stablecoins: "teal",
    dex24h: "blue",
    dex7d: "blue",
    fees24h: "green",
    protocols: "violet",
  };
  var state = {
    data: null,
    metricKey: "tvl",
    metricInitialized: false,
    error: null,
    loading: true,
    retryTimer: null,
  };

  function esc(value) {
    return String(value === null || value === undefined ? "" : value)
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;")
      .replaceAll("'", "&#39;");
  }

  function pad(value) {
    return String(value).padStart(2, "0");
  }

  function formatStamp(iso) {
    var date = new Date(iso);
    if (Number.isNaN(date.getTime())) return "—";
    return (
      pad(date.getMonth() + 1) +
      "-" +
      pad(date.getDate()) +
      " " +
      pad(date.getHours()) +
      ":" +
      pad(date.getMinutes())
    );
  }

  function formatValue(value, unit, compact) {
    if (unit === "usd") {
      return compact ? FMT.formatUsdCompact(value) : FMT.formatUsd(value);
    }
    return FMT.formatInteger(value) + " 个";
  }

  function formatValueTitle(value, unit) {
    if (unit === "usd") return FMT.formatUsd(value);
    return FMT.formatInteger(value) + " 个协议";
  }

  function formatGap(value, unit) {
    if (unit === "usd") {
      return value >= 1 ? FMT.formatUsdCompact(value) : FMT.formatUsd(value);
    }
    return FMT.formatInteger(value) + " 个";
  }

  function safeLink(value) {
    var text = String(value || "");
    return /^https:\/\/defillama\.com(?:\/|$)/.test(text) ? text : "https://defillama.com/";
  }

  function renderShell() {
    root.innerHTML =
      '<header class="ranking-head">' +
      '  <div class="ranking-heading">' +
      '    <span class="ranking-kicker">PUBLIC CHAIN RANKINGS · DEFILLAMA</span>' +
      '    <h2 id="rankings-title">Anubis 公链排名</h2>' +
      '    <p class="ranking-sub">从规模、交易、费用到生态，横向查看 Anubis 在不同条件下的公链位置。</p>' +
      "  </div>" +
      '  <div class="ranking-head-meta">' +
      '    <a class="ranking-source-badge" href="https://defillama.com/" target="_blank" rel="noopener noreferrer">数据来源：DeFiLlama <span aria-hidden="true">↗</span></a>' +
      '    <span id="rankings-updated" class="ranking-updated">正在加载排名…</span>' +
      "  </div>" +
      "</header>" +
      '<div id="ranking-metrics" class="ranking-metrics" role="tablist" aria-label="公链排名条件"></div>' +
      '<div class="ranking-units" role="note" aria-label="排名数字单位说明">' +
      '  <span class="ranking-units-tag">单位说明</span>' +
      '  <span class="ranking-units-text"><span class="ranking-units-label">美元单位：</span><b>K</b> 千（thousand） · <b>M</b> 百万（million） · <b>B</b> 十亿（billion） · <b>T</b> 万亿（trillion）；协议数单位为「个」。例：$33.87B = $33,870,000,000。</span>' +
      "</div>" +
      '<article id="ranking-board" class="ranking-board" role="tabpanel" aria-live="polite"></article>' +
      '<p class="ranking-disclaimer">数据来源：DeFiLlama 公开 API（api.llama.fi / stablecoins.llama.fi）。排名由本站基于这些数据二次计算，非官方榜单；不同指标的公链覆盖数量各不相同，仅统计数值为正的公链。排名每 30 分钟在服务端刷新一次。</p>';
  }

  function getMetric() {
    if (!state.data || !state.data.metrics) return null;
    return state.data.metrics[state.metricKey] || null;
  }

  function renderLoading() {
    var updated = document.getElementById("rankings-updated");
    if (updated) updated.textContent = "正在汇总公链数据…";
    var metrics = document.getElementById("ranking-metrics");
    if (metrics) {
      metrics.innerHTML =
        '<div class="ranking-loading">正在读取 DeFiLlama 公链排名数据，请稍候…</div>';
    }
    var board = document.getElementById("ranking-board");
    if (board) {
      board.innerHTML =
        '<div class="ranking-board-empty">' +
        '<span class="ranking-loading-dot" aria-hidden="true"></span>' +
        "<div><strong>正在生成排名</strong><p>服务端会汇总 TVL、稳定币、DEX 成交额、费用与协议数。</p></div>" +
        "</div>";
    }
  }

  function renderError(message) {
    var updated = document.getElementById("rankings-updated");
    if (updated) updated.textContent = "排名暂时不可用";
    var metrics = document.getElementById("ranking-metrics");
    if (metrics) {
      metrics.innerHTML =
        '<div class="ranking-loading ranking-loading-error">暂时无法读取公链排名，稍后自动重试。</div>';
    }
    var board = document.getElementById("ranking-board");
    if (board) {
      board.innerHTML =
        '<div class="ranking-board-empty"><div><strong>排名数据读取失败</strong><p>' +
        esc(message || "请确认服务端已启动后重试。") +
        "</p></div></div>";
    }
  }

  function renderMetrics() {
    var metricsEl = document.getElementById("ranking-metrics");
    if (!metricsEl || !state.data) return;
    var order = Array.isArray(state.data.order) ? state.data.order : Object.keys(state.data.metrics);
    metricsEl.innerHTML = order
      .map(function (key) {
        var metric = state.data.metrics[key];
        if (!metric) return "";
        var selected = key === state.metricKey;
        var tone = METRIC_TONES[key] || "gold";
        return (
          '<button type="button" class="ranking-metric" role="tab" data-ranking-metric="' +
          esc(key) +
          '" data-tone="' +
          tone +
          '" aria-selected="' +
          (selected ? "true" : "false") +
          '">' +
          '<span class="ranking-metric-top"><span class="ranking-metric-label">' +
          esc(metric.label) +
          '</span><span class="ranking-metric-mark" aria-hidden="true">↗</span></span>' +
          '<span class="ranking-metric-rank">#' +
          esc(metric.anubis.rank) +
          '<small>/ ' +
          esc(FMT.formatInteger(metric.rankedCount)) +
          "</small></span>" +
          '<span class="ranking-metric-value">' +
          esc(formatValue(metric.anubis.value, metric.unit, true)) +
          "</span>" +
          '<span class="ranking-metric-name">' +
          esc(metric.title) +
          "</span>" +
          "</button>"
        );
      })
      .join("");
  }

  function renderRow(entry, metric, pinned) {
    var isAnubis = entry.name === "Anubis";
    var classes = ["ranking-row"];
    if (entry.rank <= 3) classes.push("is-top" + entry.rank);
    if (isAnubis) classes.push("is-anubis");
    if (pinned) classes.push("is-pinned");
    var full = formatValueTitle(entry.value, metric.unit);
    return (
      '<div class="' +
      classes.join(" ") +
      '" role="row" data-chain="' +
      esc(entry.name) +
      '" title="' +
      esc(full) +
      '">' +
      '<span class="ranking-cell ranking-rank" role="cell"><span class="ranking-medal">' +
      esc(entry.rank) +
      "</span></span>" +
      '<span class="ranking-cell ranking-chain" role="cell"><span class="ranking-chain-name">' +
      esc(entry.name) +
      "</span>" +
      (isAnubis ? '<span class="ranking-anubis-tag">ANUBIS</span>' : "") +
      "</span>" +
      '<span class="ranking-cell ranking-figure" role="cell">' +
      esc(formatValue(entry.value, metric.unit, true)) +
      "</span>" +
      "</div>"
    );
  }

  function renderInsight(title, entry, detail, metric) {
    return (
      '<div class="ranking-insight">' +
      '<span class="ranking-insight-label">' +
      esc(title) +
      "</span>" +
      '<div class="ranking-insight-main">' +
      "<strong>" +
      esc(entry.name) +
      "</strong>" +
      '<span class="ranking-insight-rank">#' +
      esc(entry.rank) +
      "</span>" +
      '<span class="ranking-insight-value">' +
      esc(formatValue(entry.value, metric.unit, true)) +
      "</span>" +
      "</div>" +
      '<span class="ranking-insight-detail">' +
      esc(detail) +
      "</span>" +
      "</div>"
    );
  }

  function renderBoard() {
    var board = document.getElementById("ranking-board");
    var updated = document.getElementById("rankings-updated");
    if (!board || !state.data) return;
    var metric = getMetric();
    if (!metric) return;
    board.dataset.tone = METRIC_TONES[state.metricKey] || "gold";
    if (updated) {
      updated.textContent =
        "DeFiLlama · 更新于 " +
        formatStamp(state.data.generatedAt || metric.generatedAt) +
        (state.data.refreshing ? " · 刷新中" : "");
    }

    var top = Array.isArray(metric.top) ? metric.top : [];
    var anubisInTop = top.some(function (entry) {
      return entry.name === "Anubis";
    });
    var rows = top.map(function (entry) {
      return renderRow(entry, metric, false);
    });
    if (!anubisInTop) {
      rows.push(
        '<div class="ranking-gap" aria-hidden="true"><span>⋯</span><span>Anubis 当前位于第 ' +
          esc(metric.anubis.rank) +
          " 名</span></div>",
      );
      rows.push(
        renderRow(
          { rank: metric.anubis.rank, name: "Anubis", value: metric.anubis.value },
          metric,
          true,
        ),
      );
    }

    var anubis = metric.anubis || {};
    var insights = [];
    if (anubis.previous) {
      var prevGap = anubis.previous.value - anubis.value;
      var prevDetail =
        prevGap > 0
          ? "高出 Anubis " + formatGap(prevGap, metric.unit)
          : "与 Anubis 并列，同为 " + formatValue(anubis.value, metric.unit, true);
      insights.push(
        renderInsight(
          "上一名",
          anubis.previous,
          prevDetail,
          metric,
        ),
      );
    }
    if (anubis.next) {
      var nextGap = anubis.value - anubis.next.value;
      var nextDetail =
        nextGap > 0
          ? "Anubis 领先 " + formatGap(nextGap, metric.unit)
          : "与 Anubis 并列，同为 " + formatValue(anubis.value, metric.unit, true);
      insights.push(
        renderInsight("下一名", anubis.next, nextDetail, metric),
      );
    }
    if (anubis.top10) {
      var top10Gap = anubis.top10.value - anubis.value;
      var top10Detail =
        anubis.rank <= 10
          ? "Anubis 已进入 Top 10"
          : "Anubis 距此还差 " + formatGap(top10Gap, metric.unit);
      insights.push(
        renderInsight("Top 10 门槛", anubis.top10, top10Detail, metric),
      );
    }

    var spotlightMeta = [];
    if (typeof anubis.percentile === "number" && Number.isFinite(anubis.percentile)) {
      spotlightMeta.push("前 " + anubis.percentile.toFixed(1) + "%");
    }
    if (anubis.tiedCount > 1) {
      spotlightMeta.push("并列 " + anubis.tiedCount + " 条");
    }
    var spotlightLabel =
      "ANUBIS · 当前排名" +
      (spotlightMeta.length ? " · " + spotlightMeta.join(" · ") : "");

    var trackedText =
      metric.trackedCount && metric.trackedCount > metric.rankedCount
        ? "DeFiLlama 收录 " + FMT.formatInteger(metric.trackedCount) + " 条，"
        : "";
    board.innerHTML =
      '<header class="ranking-board-head">' +
      '  <div class="ranking-board-title-wrap">' +
      '    <span class="ranking-board-kicker">RANKED BY · ' +
      esc(String(state.metricKey).toUpperCase()) +
      " · TOP " +
      esc(top.length) +
      "</span>" +
      '    <h3 id="ranking-board-title">' +
      esc(metric.title) +
      "</h3>" +
      '    <p class="ranking-board-desc">' +
      esc(metric.description) +
      "</p>" +
      '    <p class="ranking-board-source">数据来源：<a href="' +
      esc(safeLink(metric.link)) +
      '" target="_blank" rel="noopener noreferrer">' +
      esc(metric.sourceLabel || "DeFiLlama") +
      ' <span aria-hidden="true">↗</span></a></p>' +
      "  </div>" +
      '  <div class="ranking-spotlight" data-tone="' +
      (METRIC_TONES[state.metricKey] || "gold") +
      '">' +
      '    <span class="ranking-spotlight-label">' +
      esc(spotlightLabel) +
      "</span>" +
      '    <div class="ranking-spotlight-rank"><span>#</span><strong>' +
      esc(metric.anubis.rank) +
      "</strong><small>/ " +
      esc(FMT.formatInteger(metric.rankedCount)) +
      "</small></div>" +
      '    <span class="ranking-spotlight-value" title="' +
      esc(formatValueTitle(metric.anubis.value, metric.unit)) +
      '">' +
      esc(formatValue(metric.anubis.value, metric.unit, false)) +
      "</span>" +
      "  </div>" +
      "</header>" +
      (insights.length
        ? '<div class="ranking-insights" aria-label="Anubis 排名位置详情">' +
          insights.join("") +
          "</div>"
        : "") +
      '<div class="ranking-table" role="table" aria-label="' +
      esc(metric.title) +
      '公链排名">' +
      '  <div class="ranking-row ranking-row-head" role="row">' +
      '    <span class="ranking-cell ranking-rank" role="columnheader">排名</span>' +
      '    <span class="ranking-cell ranking-chain" role="columnheader">公链</span>' +
      '    <span class="ranking-cell ranking-figure" role="columnheader">' +
      esc(metric.label) +
      "</span>" +
      "  </div>" +
      '  <div class="ranking-list">' +
      rows.join("") +
      "  </div>" +
      "</div>" +
      '<footer class="ranking-board-foot">' +
      "  <span>" +
      "展示前 " +
      FMT.formatInteger(top.length) +
      " 名 · " +
      trackedText +
      FMT.formatInteger(metric.rankedCount) +
      " 条公链有正数数据 · 更新于 " +
      formatStamp(state.data.generatedAt || metric.generatedAt) +
      "</span>" +
      '  <a href="' +
      esc(safeLink(metric.link)) +
      '" target="_blank" rel="noopener noreferrer">' +
      esc(metric.sourceLabel || metric.label) +
      ' <span aria-hidden="true">↗</span></a>' +
      "</footer>";
  }

  function render() {
    if (!state.data) {
      if (state.error) renderError(state.error);
      else renderLoading();
      return;
    }
    renderMetrics();
    renderBoard();
  }

  function scheduleRetry() {
    if (state.retryTimer) return;
    state.retryTimer = window.setTimeout(function () {
      state.retryTimer = null;
      load();
    }, RETRY_MS);
  }

  async function load() {
    try {
      var response = await fetch("/api/rankings", {
        cache: "no-store",
        headers: { accept: "application/json" },
      });
      if (!response.ok) throw new Error("HTTP " + response.status);
      var data = await response.json();
      state.error = null;
      if (!data || !data.ready || !data.metrics) {
        state.data = null;
        state.loading = true;
        renderLoading();
        scheduleRetry();
        return;
      }
      state.loading = false;
      state.data = data;
      var order = Array.isArray(data.order) ? data.order : Object.keys(data.metrics);
      if (!state.metricInitialized || !data.metrics[state.metricKey]) {
        var saved = null;
        if (!state.metricInitialized) {
          try {
            saved = localStorage.getItem(METRIC_STORAGE_KEY);
          } catch {
            /* ignore storage failures */
          }
        }
        state.metricKey =
          saved && data.metrics[saved]
            ? saved
            : data.metrics[state.metricKey]
              ? state.metricKey
              : order[0] || "tvl";
        state.metricInitialized = true;
      }
      render();
    } catch (error) {
      state.error = error.message || "网络请求失败";
      if (state.data) {
        var updated = document.getElementById("rankings-updated");
        if (updated) updated.textContent = "更新失败，保留上次排名";
      } else {
        renderError(state.error);
      }
      scheduleRetry();
    }
  }

  function bindEvents() {
    root.addEventListener("click", function (event) {
      if (!event.target || !event.target.closest) return;
      var button = event.target.closest("[data-ranking-metric]");
      if (!button || !state.data) return;
      var key = button.dataset.rankingMetric;
      if (!key || !state.data.metrics[key]) return;
      state.metricKey = key;
      try {
        localStorage.setItem(METRIC_STORAGE_KEY, key);
      } catch {
        /* ignore storage failures */
      }
      renderMetrics();
      renderBoard();
    });
  }

  renderShell();
  renderLoading();
  bindEvents();
  load();
  if (!window.ANUBIS_STATIC) window.setInterval(load, REFRESH_MS);

  window.AnubisRankings = { reload: load };
})();
