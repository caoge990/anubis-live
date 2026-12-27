(function () {
  "use strict";

  const FMT = window.AnubisFormat;
  const DAY_MS = 24 * 60 * 60 * 1000;
  const POLL_INTERVAL_MS = 15000;
  const SSE_CONNECT_TIMEOUT_MS = 8000;
  const FEATURED_TOKEN_IDS = ["AILGNS", "LGNS"];
  const COMPACT_TOKEN_IDS = ["GLGNS", "FLGNS", "GD", "RM"];
  const TOKEN_MONOGRAM = {
    LGNS: "L",
    AILGNS: "Ai",
    GLGNS: "g",
    FLGNS: "f",
    GD: "GD",
    RM: "RM",
  };
  const CHAIN_TABS = {
    tps: {
      label: "TPS",
      pointKey: "tps",
      note: "TPS · 20 块滚动平均",
      color: "#4ad9c8",
      zeroBased: true,
      formatY: (value) => value.toFixed(2),
    },
    gas: {
      label: "Gas 利用率",
      pointKey: "gasUtil",
      note: "Gas 利用率 · 最新区块 gasUsed / gasLimit",
      color: "#e8b45a",
      zeroBased: true,
      formatY: (value) => value.toFixed(2) + "%",
    },
    blockTime: {
      label: "出块间隔",
      pointKey: "blockTimeMs",
      note: "出块间隔 · 区块时间差",
      color: "#6bb8ff",
      zeroBased: false,
      formatY: (value) => (value / 1000).toFixed(2) + "s",
    },
  };

  const state = {
    snapshot: null,
    chainHistory: [],
    tokenHistories: {},
    chainTab: "tps",
    detailId: null,
    connected: false,
    everConnected: false,
    polling: false,
    pollTimer: null,
    sseFallbackTimer: null,
    lastProgress: null,
    prevPrices: new Map(),
    es: null,
    toastTimer: null,
  };

  const $ = (selector, root) => (root || document).querySelector(selector);
  const $$ = (selector, root) => Array.from((root || document).querySelectorAll(selector));

  function esc(value) {
    return String(value === null || value === undefined ? "" : value)
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;")
      .replaceAll("'", "&#39;");
  }

  function isNum(value) {
    return typeof value === "number" && Number.isFinite(value);
  }

  function safeColor(value) {
    return /^#[0-9a-fA-F]{6}$/.test(String(value || "")) ? value : "#e8b45a";
  }

  function hexToRgba(hex, alpha) {
    const color = safeColor(hex).slice(1);
    return (
      "rgba(" +
      parseInt(color.slice(0, 2), 16) +
      "," +
      parseInt(color.slice(2, 4), 16) +
      "," +
      parseInt(color.slice(4, 6), 16) +
      "," +
      alpha +
      ")"
    );
  }

  function tokenStyle(token) {
    const color = safeColor(token.color);
    return (
      "--c:" +
      color +
      ";--c-soft:" +
      hexToRgba(color, 0.16) +
      ";--c-border:" +
      hexToRgba(color, 0.32) +
      ";"
    );
  }

  function tokenMonogram(token) {
    return TOKEN_MONOGRAM[token.id] || String(token.symbol || "?").slice(0, 2);
  }

  function validAddress(value) {
    return /^0x[0-9a-fA-F]{40}$/.test(String(value || ""));
  }

  function explorerBase() {
    const base = state.snapshot && state.snapshot.meta && state.snapshot.meta.explorer;
    return /^https:\/\/[a-z0-9.-]+$/i.test(String(base || ""))
      ? String(base).replace(/\/+$/, "")
      : "https://anubisscan.io";
  }

  function explorerUrl(path) {
    return explorerBase() + path;
  }

  function shortAddress(value, head, tail) {
    const text = String(value || "");
    if (!text) return "—";
    const h = head || 6;
    const t = tail || 4;
    if (text.length <= h + t + 2) return text;
    return text.slice(0, h) + "…" + text.slice(-t);
  }

  function formatClock(ms) {
    const date = new Date(ms);
    return (
      String(date.getHours()).padStart(2, "0") +
      ":" +
      String(date.getMinutes()).padStart(2, "0")
    );
  }

  function formatClockSeconds(value) {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return "—";
    return (
      String(date.getHours()).padStart(2, "0") +
      ":" +
      String(date.getMinutes()).padStart(2, "0") +
      ":" +
      String(date.getSeconds()).padStart(2, "0")
    );
  }

  function formatDateTime(value) {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return "—";
    return (
      date.getFullYear() +
      "-" +
      String(date.getMonth() + 1).padStart(2, "0") +
      "-" +
      String(date.getDate()).padStart(2, "0") +
      " " +
      formatClockSeconds(date)
    );
  }

  function timeAgo(value) {
    const ms = typeof value === "number" ? value : Date.parse(value);
    if (!Number.isFinite(ms)) return "—";
    const seconds = Math.max(0, Math.floor((Date.now() - ms) / 1000));
    if (seconds < 60) return seconds + " 秒前";
    const minutes = Math.floor(seconds / 60);
    if (minutes < 60) return minutes + " 分钟前";
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return hours + " 小时前";
    return Math.floor(hours / 24) + " 天前";
  }

  function changeMeta(value) {
    if (!isNum(value)) return { cls: "change-flat", arrow: "•", text: "—" };
    if (value > 0.000001) {
      return { cls: "change-up", arrow: "▲", text: FMT.formatSignedPercent(value, 2) };
    }
    if (value < -0.000001) {
      return { cls: "change-down", arrow: "▼", text: FMT.formatSignedPercent(value, 2) };
    }
    return { cls: "change-flat", arrow: "•", text: "0.00%" };
  }

  function rangeLabel(points) {
    if (!points || points.length < 2) return "";
    const span = points[points.length - 1].t - points[0].t;
    if (span >= 23.5 * 60 * 60 * 1000) return "最近 24 小时";
    if (span >= 60 * 60 * 1000) return "最近 " + (span / 3600000).toFixed(1) + " 小时";
    if (span >= 60 * 1000) return "最近 " + Math.round(span / 60000) + " 分钟";
    return "最近 " + Math.max(1, Math.round(span / 1000)) + " 秒";
  }

  function trimHistory(array, cutoff) {
    let index = 0;
    while (index < array.length && array[index].t < cutoff) index += 1;
    if (index > 0) array.splice(0, index);
    return array;
  }

  function pushHistory(array, point) {
    if (!point || !Number.isFinite(point.t)) return array;
    const target = Array.isArray(array) ? array : [];
    const last = target[target.length - 1];
    if (last && point.t <= last.t) return target;
    target.push(point);
    return trimHistory(target, Date.now() - DAY_MS - 60000);
  }

  function sortedHistoryFrom(points) {
    return points
      .filter((point) => point && Number.isFinite(point.t))
      .slice()
      .sort((a, b) => a.t - b.t);
  }

  function tokenHistory(tokenId) {
    const history = state.tokenHistories[tokenId];
    return Array.isArray(history) ? history : [];
  }

  function tokenSparkPoints(tokenId) {
    return tokenHistory(tokenId)
      .filter((point) => isNum(point.p))
      .map((point) => ({ t: point.t, p: point.p }));
  }

  function preparePrev(previous) {
    state.prevPrices = new Map(
      ((previous && previous.tokens) || []).map((token) => [token.id, token.price]),
    );
  }

  function flashClass(token) {
    const previous = state.prevPrices.get(token.id);
    if (isNum(previous) && isNum(token.price)) {
      if (token.price > previous) return "flash-up";
      if (token.price < previous) return "flash-down";
    }
    return "";
  }

  function showToast(message) {
    const toast = $("#m-toast");
    if (!toast) return;
    toast.textContent = message;
    toast.classList.add("show");
    clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(() => toast.classList.remove("show"), 1900);
  }

  function debounce(fn, delay) {
    let timer = null;
    return function () {
      clearTimeout(timer);
      timer = setTimeout(() => fn.apply(this, arguments), delay);
    };
  }

  // ---------------------------------------------------------------------------
  // Data
  // ---------------------------------------------------------------------------

  function applySnapshot(data) {
    if (!data || typeof data !== "object") return;
    preparePrev(state.snapshot);
    state.snapshot = data;
    state.chainHistory = sortedHistoryFrom(
      data.chain && Array.isArray(data.chain.history) ? data.chain.history : [],
    );
    state.tokenHistories = {};
    for (const token of data.tokens || []) {
      state.tokenHistories[token.id] = sortedHistoryFrom(
        Array.isArray(token.history) ? token.history : [],
      );
    }
    renderAll();
    updateLoaderUI();
  }

  function applyLive(live) {
    if (!live || typeof live !== "object" || !state.snapshot) return;
    const previous = state.snapshot;
    preparePrev(previous);
    const chain = Object.assign({}, previous.chain, live.chain);
    delete chain.point;
    delete chain.history;
    if (live.chain && live.chain.point) {
      state.chainHistory = pushHistory(state.chainHistory, live.chain.point);
    }
    const tokens = Array.isArray(live.tokens)
      ? live.tokens.map((token) => {
          const copy = Object.assign({}, token);
          delete copy.point;
          return copy;
        })
      : previous.tokens;
    if (Array.isArray(live.tokens)) {
      for (const token of live.tokens) {
        if (token.point) {
          if (!state.tokenHistories[token.id]) state.tokenHistories[token.id] = [];
          state.tokenHistories[token.id] = pushHistory(
            state.tokenHistories[token.id],
            token.point,
          );
        }
      }
    }
    state.snapshot = Object.assign({}, previous, live, {
      chain: chain,
      tokens: tokens,
    });
    renderAll();
    updateLoaderUI();
  }

  async function fetchSnapshot() {
    const response = await fetch("/api/snapshot", {
      cache: "no-store",
      headers: { accept: "application/json" },
    });
    if (!response.ok) throw new Error("HTTP " + response.status);
    return response.json();
  }

  async function refreshSnapshot(showMessage) {
    try {
      applySnapshot(await fetchSnapshot());
      if (showMessage) showToast("已刷新最新数据");
    } catch {
      if (showMessage) showToast("刷新失败，请稍后重试");
    }
  }

  // ---------------------------------------------------------------------------
  // Status / loader
  // ---------------------------------------------------------------------------

  function isPollingRequested() {
    const value = new URLSearchParams(window.location.search).get("poll");
    return value === "1" || value === "true";
  }

  // SSE 需要一条长期连接。某些公网隧道会等到完整响应才转发；
  // 这种情况下自动切换到定时拉取快照，页面仍会持续更新。
  function startPolling() {
    if (state.polling) return;
    state.polling = true;
    state.connected = true;
    if (state.sseFallbackTimer) {
      clearTimeout(state.sseFallbackTimer);
      state.sseFallbackTimer = null;
    }
    if (state.es) {
      const es = state.es;
      state.es = null;
      try {
        es.close();
      } catch {
        /* ignore */
      }
    }
    renderStatus();
    if (!state.pollTimer && !window.ANUBIS_STATIC) {
      state.pollTimer = setInterval(() => {
        if (!document.hidden) refreshSnapshot(false);
      }, POLL_INTERVAL_MS);
    }
  }

  function renderStatus() {
    const pill = $("#m-status-pill");
    const text = $("#m-status-text");
    const last = $("#m-last-update");
    if (!pill || !text || !last) return;

    let cls = "status-connecting";
    let label = "连接中";
    if (state.snapshot && state.polling) {
      if (state.snapshot.status === "degraded") {
        cls = "status-degraded";
        label = "数据源降级";
      } else if (window.ANUBIS_STATIC) {
        cls = "status-static";
        label = "静态快照";
      } else {
        cls = "status-live";
        label = "自动刷新";
      }
    } else if (state.snapshot && state.connected) {
      switch (state.snapshot.status) {
        case "ok":
          cls = "status-live";
          label = "实时";
          break;
        case "degraded":
          cls = "status-degraded";
          label = "数据源降级";
          break;
        case "syncing":
          cls = "status-syncing";
          label = "同步中";
          break;
        default:
          cls = "status-connecting";
          label = "连接中";
      }
    } else if (state.snapshot && !state.connected) {
      cls = state.everConnected ? "status-degraded" : "status-connecting";
      label = state.everConnected ? "重连中" : "连接中";
    }
    pill.className = "status-pill " + cls;
    text.textContent = label;
    if (state.snapshot) {
      last.textContent = "更新 " + formatClockSeconds(state.snapshot.serverTime);
      last.title = formatDateTime(state.snapshot.serverTime);
    } else {
      last.textContent = "等待数据…";
    }
  }

  function updateLoaderUI() {
    const data = state.snapshot;
    const loader = $("#m-loader");
    const warmbar = $("#m-warmbar");
    if (!loader || !warmbar) return;
    const progress =
      (data && data.progress) || state.lastProgress || { percent: 0, label: "连接 Anubis RPC…" };
    const percent = Math.max(0, Math.min(100, Number(progress.percent) || 0));

    if (!data || !data.hasData) {
      loader.classList.remove("hidden");
      $("#m-loader-bar").style.width = percent + "%";
      $("#m-loader-percent").textContent = Math.round(percent) + "%";
      $("#m-loader-label").textContent =
        data && data.error
          ? "连接失败：" + data.error + "，正在重试…"
          : progress.label || "连接 Anubis RPC…";
    } else {
      loader.classList.add("hidden");
    }
    if (data && data.hasData && data.warming && !data.ready) {
      warmbar.hidden = false;
      $("#m-warmbar-label").textContent = progress.label || "同步 24 小时主池历史…";
      $("#m-warmbar-fill").style.width = percent + "%";
      $("#m-warmbar-percent").textContent = Math.round(percent) + "%";
    } else {
      warmbar.hidden = true;
    }
  }

  function updateProgress(progress) {
    state.lastProgress = progress;
    if (!state.snapshot) {
      updateLoaderUI();
      return;
    }
    state.snapshot = Object.assign({}, state.snapshot, { progress: progress });
    updateLoaderUI();
  }

  // ---------------------------------------------------------------------------
  // Render
  // ---------------------------------------------------------------------------

  function renderAll() {
    if (!state.snapshot) {
      renderStatus();
      return;
    }
    renderStatus();
    renderChainData();
    renderTokenCards();
    if (state.detailId) renderSheet();
  }

  function renderChainData() {
    const chain = state.snapshot.chain || {};
    const priceQuote = (state.snapshot.meta && state.snapshot.meta.quotes) || [];
    const tpsEl = $("#m-tps");
    const blockEl = $("#m-block");
    const blockSubEl = $("#m-block-sub");
    if (tpsEl) tpsEl.textContent = isNum(chain.tps) ? chain.tps.toFixed(2) : "—";
    if (blockEl) blockEl.textContent = FMT.formatInteger(chain.blockHeight);
    if (blockSubEl) {
      blockSubEl.textContent = chain.latestBlockTimestamp
        ? "最新区块 · " + timeAgo(chain.latestBlockTimestamp)
        : "等待区块";
    }

    const metrics = [
      {
        label: "Gas 均价",
        value: isNum(chain.gasPrice && chain.gasPrice.average)
          ? chain.gasPrice.average.toFixed(2)
          : "—",
        unit: "Gwei",
      },
      {
        label: "网络利用率",
        value: FMT.formatPercent(chain.networkUtilization, 2),
      },
      {
        label: "平均出块",
        value: FMT.formatDuration(chain.averageBlockTimeMs),
      },
      {
        label: "DAI 价格",
        value: isNum(chain.daiPrice) ? FMT.formatUsdReference(chain.daiPrice) : "—",
      },
      {
        label: "今日交易",
        value: FMT.formatInteger(chain.transactionsToday),
      },
      {
        label: "累计交易",
        value: FMT.formatInteger(chain.totalTransactions),
      },
      {
        label: "链上地址",
        value: FMT.formatInteger(chain.totalAddresses),
      },
      {
        label: "RocketSwap TVL",
        value: FMT.formatUsd(chain.rocketSwapTvl),
      },
    ];
    const metricContainer = $("#m-chain-metrics");
    if (metricContainer) {
      metricContainer.innerHTML = metrics
        .map(
          (metric) =>
            '<div class="m-metric"><span>' +
            esc(metric.label) +
            '</span><strong title="' +
            esc(metric.value) +
            '">' +
            esc(metric.value) +
            "</strong>" +
            (metric.unit ? "<small>" + esc(metric.unit) + "</small>" : "") +
            "</div>",
        )
        .join("");
    }
    renderChainChart();
  }

  function renderChainChart() {
    const container = $("#m-chain-chart");
    if (!container) return;
    for (const button of $$("#m-chain-tabs [data-chain-tab]")) {
      const active = button.dataset.chainTab === state.chainTab;
      button.classList.toggle("active", active);
      button.setAttribute("aria-selected", active ? "true" : "false");
    }
    const tab = CHAIN_TABS[state.chainTab] || CHAIN_TABS.tps;
    const cutoff = Date.now() - DAY_MS - 60000;
    const points = state.chainHistory
      .filter((point) => point.t >= cutoff && isNum(point[tab.pointKey]))
      .map((point) => ({ t: point.t, v: point[tab.pointKey] }));
    const foot = $("#m-chain-foot");
    const range = $("#m-chain-range");
    if (foot) foot.textContent = tab.note;
    if (range) range.textContent = points.length ? rangeLabel(points) : "";
    if (points.length < 2) {
      container.innerHTML =
        '<div class="m-chart-empty">正在采集链上样本，图表会在 30 秒内出现…</div>';
      return;
    }
    drawLineChart(container, points, {
      id: "m-chain-" + state.chainTab,
      color: tab.color,
      zeroBased: tab.zeroBased,
      formatY: tab.formatY,
      formatTime: formatClock,
      label: tab.label,
      leftMargin: 46,
    });
  }

  function featuredTokenCard(token) {
    const color = safeColor(token.color);
    const change = changeMeta(token.change24h);
    const quote = token.quote || "DAI";
    const flash = flashClass(token);
    return (
      '<article class="m-token-card m-feature-card" role="button" tabindex="0" data-token-id="' +
      esc(token.id) +
      '" style="' +
      tokenStyle(token) +
      '" aria-label="查看 ' +
      esc(token.symbol) +
      ' 主池详情">' +
      '<div class="m-token-head">' +
      '<div class="m-token-id"><span class="m-token-icon">' +
      esc(tokenMonogram(token)) +
      '</span><div><strong>' +
      esc(token.symbol) +
      "</strong><span>" +
      esc(token.name || token.symbol) +
      "</span></div></div>" +
      '<span class="m-feature-tag">核心主池 · ' +
      esc(quote) +
      "</span>" +
      "</div>" +
      '<div class="m-live-label"><span class="m-live-dot"></span>实时价格 <small>USD</small></div>' +
      '<div class="m-price-row"><span class="m-price ' +
      flash +
      '">' +
      esc(FMT.formatPrice(token.price)) +
      '</span><span class="change-badge change-badge-large ' +
      change.cls +
      '">' +
      change.arrow +
      " " +
      esc(change.text) +
      "</span></div>" +
      '<div class="m-range">24h 最高 ' +
      esc(FMT.formatPrice(token.high24h)) +
      " · 最低 " +
      esc(FMT.formatPrice(token.low24h)) +
      "</div>" +
      '<div class="m-spark">' +
      sparklineSvg(tokenSparkPoints(token.id), color, token.id) +
      "</div>" +
      '<div class="m-token-metrics">' +
      '<div class="m-token-metric"><span>24h 成交额</span><strong title="' +
      esc(FMT.formatUsd(token.volume24h)) +
      '">' +
      esc(FMT.formatUsd(token.volume24h)) +
      "</strong></div>" +
      '<div class="m-token-metric"><span>流动性</span><strong title="' +
      esc(FMT.formatUsd(token.liquidity)) +
      '">' +
      esc(FMT.formatUsd(token.liquidity)) +
      "</strong></div>" +
      '<div class="m-token-metric"><span>FDV</span><strong title="' +
      esc(FMT.formatUsd(token.fdv)) +
      '">' +
      esc(FMT.formatUsd(token.fdv)) +
      "</strong></div>" +
      '<div class="m-token-metric"><span>24h 交易笔数</span><strong>' +
      esc(FMT.formatInteger(token.trades24h)) +
      "</strong></div>" +
      "</div>" +
      '<div class="m-card-foot"><span>主池 ' +
      esc(quote) +
      " · " +
      esc(shortAddress(token.poolAddress)) +
      '</span><span>查看详情 →</span></div>' +
      "</article>"
    );
  }

  function miniTokenCard(token) {
    const color = safeColor(token.color);
    const change = changeMeta(token.change24h);
    const flash = flashClass(token);
    return (
      '<article class="m-token-card m-mini-card" role="button" tabindex="0" data-token-id="' +
      esc(token.id) +
      '" style="' +
      tokenStyle(token) +
      '" aria-label="查看 ' +
      esc(token.symbol) +
      ' 主池详情">' +
      '<div class="m-mini-head">' +
      '<div class="m-token-id"><span class="m-token-icon">' +
      esc(tokenMonogram(token)) +
      '</span><div><strong>' +
      esc(token.symbol) +
      "</strong><span>" +
      esc(token.name || token.symbol) +
      "</span></div></div>" +
      '<span class="change-badge ' +
      change.cls +
      '">' +
      change.arrow +
      " " +
      esc(change.text) +
      "</span>" +
      "</div>" +
      '<div class="m-mini-price ' +
      flash +
      '">' +
      esc(FMT.formatPrice(token.price)) +
      "</div>" +
      '<div class="m-spark m-mini-spark">' +
      sparklineSvg(tokenSparkPoints(token.id), color, token.id + "-mini") +
      "</div>" +
      '<div class="m-mini-meta">' +
      '<div><span>24h 成交额</span><strong title="' +
      esc(FMT.formatUsd(token.volume24h)) +
      '">' +
      esc(FMT.formatUsdCompact(token.volume24h)) +
      "</strong></div>" +
      '<div><span>流动性</span><strong title="' +
      esc(FMT.formatUsd(token.liquidity)) +
      '">' +
      esc(FMT.formatUsdCompact(token.liquidity)) +
      "</strong></div>" +
      "</div>" +
      "</article>"
    );
  }

  function renderTokenCards() {
    const featuredContainer = $("#m-featured");
    const othersContainer = $("#m-others");
    if (!featuredContainer || !othersContainer) return;
    if (!state.snapshot || !Array.isArray(state.snapshot.tokens) || !state.snapshot.tokens.length) {
      featuredContainer.innerHTML = '<div class="m-empty">等待核心主池数据…</div>';
      othersContainer.innerHTML = "";
      return;
    }
    const byId = new Map(state.snapshot.tokens.map((token) => [token.id, token]));
    const seen = new Set();
    const featured = [];
    const compact = [];
    for (const id of FEATURED_TOKEN_IDS) {
      const token = byId.get(id);
      if (!token) continue;
      featured.push(token);
      seen.add(id);
    }
    for (const id of COMPACT_TOKEN_IDS) {
      const token = byId.get(id);
      if (!token) continue;
      compact.push(token);
      seen.add(id);
    }
    for (const token of state.snapshot.tokens) {
      if (!seen.has(token.id)) compact.push(token);
    }
    featuredContainer.innerHTML = featured.length
      ? featured.map(featuredTokenCard).join("")
      : '<div class="m-empty">等待核心主池数据…</div>';
    othersContainer.innerHTML = compact.length
      ? compact.map(miniTokenCard).join("")
      : '<div class="m-empty">暂无其他主池数据</div>';
  }

  function renderSheet() {
    if (!state.detailId || !state.snapshot) return;
    const token = (state.snapshot.tokens || []).find((item) => item.id === state.detailId);
    if (!token) {
      closeSheet();
      return;
    }
    const icon = $("#m-sheet-icon");
    if (icon) {
      icon.setAttribute("style", tokenStyle(token));
      icon.textContent = tokenMonogram(token);
    }
    const title = $("#m-sheet-title");
    const subtitle = $("#m-sheet-subtitle");
    if (title) title.textContent = token.symbol;
    if (subtitle) {
      subtitle.textContent =
        (token.name || token.symbol) +
        " · " +
        (token.quote || "DAI") +
        " 主池 · " +
        shortAddress(token.address, 8, 6);
    }
    const body = $("#m-sheet-body");
    if (!body) return;
    const change = changeMeta(token.change24h);
    const stats = [
      ["24h 成交额", FMT.formatUsd(token.volume24h), ""],
      ["流动性", FMT.formatUsd(token.liquidity), ""],
      ["FDV", FMT.formatUsd(token.fdv), ""],
      ["24h 交易笔数", FMT.formatInteger(token.trades24h), ""],
      ["持币地址", FMT.formatInteger(token.holders), ""],
      ["链上总供应量", FMT.formatDecimal(token.totalSupply, 2), token.symbol],
    ];
    const tokenAddress = validAddress(token.address) ? token.address : null;
    const poolAddress = validAddress(token.poolAddress) ? token.poolAddress : null;
    body.innerHTML =
      '<div class="m-sheet-price-row">' +
      '<div><span class="m-sheet-price-label">实时价格 · USD</span><span class="m-sheet-price">' +
      esc(FMT.formatPrice(token.price)) +
      "</span></div>" +
      '<span class="change-badge change-badge-large ' +
      change.cls +
      '">' +
      change.arrow +
      " " +
      esc(change.text) +
      "</span>" +
      "</div>" +
      '<div class="m-sheet-range">24h 最高 ' +
      esc(FMT.formatPrice(token.high24h)) +
      " · 最低 " +
      esc(FMT.formatPrice(token.low24h)) +
      "</div>" +
      '<div id="m-sheet-chart" class="m-sheet-chart"></div>' +
      '<div class="m-sheet-section-title">主池数据</div>' +
      '<div class="m-sheet-stats">' +
      stats
        .map(
          (stat) =>
            '<div class="m-sheet-stat"><span>' +
            esc(stat[0]) +
            "</span><strong>" +
            esc(stat[1]) +
            "</strong>" +
            (stat[2] ? "<small>" + esc(stat[2]) + "</small>" : "") +
            "</div>",
        )
        .join("") +
      "</div>" +
      '<div class="m-sheet-section-title">合约与储备</div>' +
      '<div class="m-sheet-pool">' +
      '<div class="m-sheet-row"><span>代币合约</span><span title="' +
      esc(token.address || "") +
      '">' +
      esc(tokenAddress ? shortAddress(tokenAddress, 10, 8) : "—") +
      "</span></div>" +
      '<div class="m-sheet-row"><span>主池合约</span><span title="' +
      esc(token.poolAddress || "") +
      '">' +
      esc(poolAddress ? shortAddress(poolAddress, 10, 8) : "—") +
      "</span></div>" +
      '<div class="m-sheet-row"><span>报价资产</span><span>' +
      esc(
        (token.quote || "DAI") +
          (isNum(token.quotePrice) ? " · " + FMT.formatUsdReference(token.quotePrice) : ""),
      ) +
      "</span></div>" +
      '<div class="m-sheet-row"><span>代币储备</span><span>' +
      esc(
        isNum(token.tokenReserve)
          ? FMT.formatDecimal(token.tokenReserve, 2) + " " + token.symbol
          : "—",
      ) +
      "</span></div>" +
      '<div class="m-sheet-row"><span>报价储备</span><span>' +
      esc(
        isNum(token.quoteReserve)
          ? FMT.formatDecimal(token.quoteReserve, 2) + " " + (token.quote || "DAI")
          : "—",
      ) +
      "</span></div>" +
      '<div class="m-sheet-row"><span>池子类型</span><span>' +
      esc((token.pool && token.pool.type) || "RocketSwap V2") +
      "</span></div>" +
      "</div>" +
      (tokenAddress
        ? '<a class="m-sheet-link" href="' +
          esc(explorerUrl("/token/" + tokenAddress)) +
          '" target="_blank" rel="noopener noreferrer">在 AnubisScan 查看代币 <span aria-hidden="true">↗</span></a>'
        : "");

    const chart = $("#m-sheet-chart");
    if (chart) {
      const cutoff = Date.now() - DAY_MS;
      const points = tokenHistory(token.id)
        .filter((point) => point.t >= cutoff && isNum(point.p))
        .map((point) => ({ t: point.t, v: point.p }));
      if (points.length < 2) {
        chart.innerHTML =
          '<div class="m-sheet-section-title">24 小时走势</div><div class="m-empty">历史样本不足</div>';
      } else {
        drawLineChart(chart, points, {
          id: "m-sheet-" + token.id,
          color: safeColor(token.color),
          zeroBased: false,
          formatY: FMT.formatPriceAxis,
          formatTime: formatClock,
          label: token.symbol + " 24 小时价格",
          leftMargin: 48,
        });
      }
    }
  }

  function openSheet(tokenId) {
    const token = (state.snapshot.tokens || []).find((item) => item.id === tokenId);
    if (!token) return;
    state.detailId = tokenId;
    const sheet = $("#m-sheet");
    if (!sheet) return;
    sheet.hidden = false;
    sheet.setAttribute("aria-hidden", "false");
    document.body.style.overflow = "hidden";
    renderSheet();
    const close = $("#m-sheet-close");
    if (close) close.focus({ preventScroll: true });
  }

  function closeSheet() {
    const sheet = $("#m-sheet");
    if (sheet) {
      sheet.hidden = true;
      sheet.setAttribute("aria-hidden", "true");
    }
    state.detailId = null;
    document.body.style.overflow = "";
  }

  // ---------------------------------------------------------------------------
  // Charts
  // ---------------------------------------------------------------------------

  function sparklineSvg(points, color, id) {
    const width = 240;
    const height = 56;
    if (!points || points.length < 2) {
      return (
        '<svg viewBox="0 0 240 56" preserveAspectRatio="none" aria-hidden="true">' +
        '<line x1="0" y1="28" x2="240" y2="28" stroke="' +
        hexToRgba(color, 0.28) +
        '" stroke-width="1.3" stroke-dasharray="4 5"/></svg>'
      );
    }
    const values = points.map((point) => point.p);
    let min = Math.min.apply(null, values);
    let max = Math.max.apply(null, values);
    if (max === min) {
      const pad = Math.abs(max || 1) * 0.02;
      min -= pad;
      max += pad;
    }
    const pad = (max - min) * 0.12;
    min -= pad;
    max += pad;
    const step = Math.max(1, Math.floor(points.length / 80));
    const sampled = [];
    for (let i = 0; i < points.length; i += step) sampled.push(points[i]);
    if (sampled[sampled.length - 1] !== points[points.length - 1]) {
      sampled.push(points[points.length - 1]);
    }
    const xOf = (index) => (index / (sampled.length - 1)) * width;
    const yOf = (value) => 5 + (1 - (value - min) / (max - min)) * (height - 10);
    const line = sampled
      .map(
        (point, index) =>
          (index === 0 ? "M" : "L") +
          xOf(index).toFixed(1) +
          " " +
          yOf(point.p).toFixed(1),
      )
      .join(" ");
    const area = line + " L" + width + " " + height + " L0 " + height + " Z";
    const safeId = String(id).replace(/[^a-zA-Z0-9_-]/g, "");
    return (
      '<svg viewBox="0 0 240 56" preserveAspectRatio="none" aria-hidden="true">' +
      "<defs>" +
      '<linearGradient id="m-spark-' +
      safeId +
      '" x1="0" y1="0" x2="0" y2="1">' +
      '<stop offset="0%" stop-color="' +
      color +
      '" stop-opacity="0.24"/>' +
      '<stop offset="100%" stop-color="' +
      color +
      '" stop-opacity="0"/>' +
      "</linearGradient>" +
      "</defs>" +
      '<path class="m-area-path" d="' +
      area +
      '" fill="url(#m-spark-' +
      safeId +
      ')"/>' +
      '<path class="m-line-path" d="' +
      line +
      '" stroke="' +
      color +
      '"/>' +
      "</svg>"
    );
  }

  function thinPoints(points, maxPoints) {
    if (!points || points.length <= maxPoints) return points || [];
    const result = [points[0]];
    const lastIndex = points.length - 1;
    let previousIndex = 0;
    for (let i = 1; i < maxPoints; i += 1) {
      const index = Math.round((i * lastIndex) / (maxPoints - 1));
      if (index !== 0 && index !== previousIndex) {
        result.push(points[index]);
        previousIndex = index;
      }
    }
    if (result[result.length - 1] !== points[lastIndex]) result.push(points[lastIndex]);
    return result;
  }

  function drawLineChart(container, rawPoints, options) {
    const width = Math.floor(container.clientWidth || 0);
    const height = Math.floor(container.clientHeight || 0);
    if (!width || !height) return;
    const points = thinPoints(rawPoints, 180);
    if (points.length < 2) {
      container.innerHTML = '<div class="m-chart-empty">历史数据不足</div>';
      return;
    }
    const margin = {
      top: 9,
      right: 8,
      bottom: 20,
      left: options.leftMargin || 46,
    };
    const plotW = Math.max(10, width - margin.left - margin.right);
    const plotH = Math.max(10, height - margin.top - margin.bottom);
    const timestamps = points.map((point) => point.t);
    const values = points.map((point) => point.v);
    const minT = timestamps[0];
    let maxT = timestamps[timestamps.length - 1];
    if (maxT === minT) maxT = minT + 1;
    let vMin = Math.min.apply(null, values);
    let vMax = Math.max.apply(null, values);
    if (options.zeroBased) {
      vMin = 0;
      vMax = vMax > 0 ? vMax * 1.1 : 1;
    } else {
      const spanValue = vMax - vMin;
      const padding = spanValue > 0 ? spanValue * 0.12 : Math.abs(vMax || 1) * 0.01 + 0.5;
      vMax += padding;
      vMin -= padding;
      if (vMin < 0 && Math.min.apply(null, values) >= 0) vMin = 0;
    }
    if (vMax <= vMin) vMax = vMin + 1;
    const xOf = (t) => margin.left + ((t - minT) / (maxT - minT)) * plotW;
    const yOf = (v) => margin.top + (1 - (v - vMin) / (vMax - vMin)) * plotH;

    const grid = [];
    for (let i = 0; i <= 3; i += 1) {
      const value = vMin + ((vMax - vMin) * i) / 3;
      const y = yOf(value);
      grid.push(
        '<line class="m-grid-line" x1="' +
          margin.left +
          '" y1="' +
          y.toFixed(1) +
          '" x2="' +
          (width - margin.right) +
          '" y2="' +
          y.toFixed(1) +
          '"/>' +
          '<text class="m-axis-label" x="' +
          (margin.left - 6) +
          '" y="' +
          (y + 3).toFixed(1) +
          '" text-anchor="end">' +
          esc(options.formatY(value)) +
          "</text>",
      );
    }
    const xLabels = [];
    for (let i = 0; i <= 2; i += 1) {
      const t = minT + ((maxT - minT) * i) / 2;
      const cls = i === 0 ? " start" : i === 2 ? " end" : "";
      xLabels.push(
        '<text class="m-x-label' +
          cls +
          '" x="' +
          xOf(t).toFixed(1) +
          '" y="' +
          (height - 5) +
          '">' +
          esc(options.formatTime(t)) +
          "</text>",
      );
    }
    const line = points
      .map(
        (point, index) =>
          (index === 0 ? "M" : "L") +
          xOf(point.t).toFixed(1) +
          " " +
          yOf(point.v).toFixed(1),
      )
      .join(" ");
    const baseY = (margin.top + plotH).toFixed(1);
    const xs = points.map((point) => xOf(point.t));
    const area =
      line +
      " L" +
      xs[xs.length - 1].toFixed(1) +
      " " +
      baseY +
      " L" +
      xs[0].toFixed(1) +
      " " +
      baseY +
      " Z";
    const safeId = String(options.id).replace(/[^a-zA-Z0-9_-]/g, "");
    const color = safeColor(options.color);
    container.innerHTML =
      '<svg width="' +
      width +
      '" height="' +
      height +
      '" viewBox="0 0 ' +
      width +
      " " +
      height +
      '" role="img" aria-label="' +
      esc(options.label || "趋势图") +
      '">' +
      "<defs>" +
      '<linearGradient id="m-grad-' +
      safeId +
      '" x1="0" y1="0" x2="0" y2="1">' +
      '<stop offset="0%" stop-color="' +
      color +
      '" stop-opacity="0.28"/>' +
      '<stop offset="100%" stop-color="' +
      color +
      '" stop-opacity="0"/>' +
      "</linearGradient>" +
      "</defs>" +
      grid.join("") +
      xLabels.join("") +
      '<path class="m-area-path" d="' +
      area +
      '" fill="url(#m-grad-' +
      safeId +
      ')"/>' +
      '<path class="m-line-path" d="' +
      line +
      '" stroke="' +
      color +
      '"/>' +
      '<circle class="m-last-dot" r="3.2" cx="' +
      xs[xs.length - 1].toFixed(1) +
      '" cy="' +
      yOf(points[points.length - 1].v).toFixed(1) +
      '" fill="' +
      color +
      '"/>' +
      "</svg>";
  }

  // ---------------------------------------------------------------------------
  // SSE / lifecycle
  // ---------------------------------------------------------------------------

  function handleSnapshotEvent(event) {
    try {
      applySnapshot(JSON.parse(event.data));
    } catch (error) {
      console.error("无法解析 snapshot 事件", error);
    }
  }

  function handleLiveEvent(event) {
    try {
      applyLive(JSON.parse(event.data));
    } catch (error) {
      console.error("无法解析 live 事件", error);
    }
  }

  function handleProgressEvent(event) {
    try {
      updateProgress(JSON.parse(event.data));
    } catch (error) {
      console.error("无法解析 progress 事件", error);
    }
  }

  function connectSse() {
    if (state.polling) return;
    if (state.es) {
      try {
        state.es.close();
      } catch {
        /* ignore */
      }
    }
    if (!("EventSource" in window)) return;
    const es = new EventSource("/api/stream");
    state.es = es;
    let opened = false;
    state.sseFallbackTimer = setTimeout(() => {
      if (!opened && state.es === es) startPolling();
    }, SSE_CONNECT_TIMEOUT_MS);
    es.onopen = () => {
      if (state.es !== es) return;
      opened = true;
      if (state.sseFallbackTimer) {
        clearTimeout(state.sseFallbackTimer);
        state.sseFallbackTimer = null;
      }
      state.connected = true;
      state.everConnected = true;
      renderStatus();
    };
    es.onerror = () => {
      if (state.es !== es || state.polling) return;
      state.connected = false;
      renderStatus();
    };
    es.addEventListener("snapshot", handleSnapshotEvent);
    es.addEventListener("live", handleLiveEvent);
    es.addEventListener("progress", handleProgressEvent);
  }

  async function initialLoad() {
    try {
      applySnapshot(await fetchSnapshot());
      startLiveUpdates();
    } catch {
      const loader = $("#m-loader");
      if (loader) loader.classList.remove("hidden");
      const label = $("#m-loader-label");
      if (label) label.textContent = "无法连接本地服务，3 秒后重试…";
      setTimeout(initialLoad, 3000);
    }
  }

  function startLiveUpdates() {
    if (isPollingRequested() || !("EventSource" in window)) {
      startPolling();
    } else {
      connectSse();
    }
  }

  function bindEvents() {
    const chainTabs = $("#m-chain-tabs");
    if (chainTabs) {
      chainTabs.addEventListener("click", (event) => {
        const button = event.target.closest("[data-chain-tab]");
        if (!button) return;
        state.chainTab = button.dataset.chainTab;
        renderChainChart();
      });
    }
    for (const container of [$("#m-featured"), $("#m-others")]) {
      if (!container) continue;
      container.addEventListener("click", (event) => {
        const card = event.target.closest("[data-token-id]");
        if (card) openSheet(card.dataset.tokenId);
      });
      container.addEventListener("keydown", (event) => {
        if (event.key !== "Enter" && event.key !== " ") return;
        const card = event.target.closest("[data-token-id]");
        if (!card) return;
        event.preventDefault();
        openSheet(card.dataset.tokenId);
      });
    }
    const refresh = $("#m-refresh-btn");
    if (refresh) {
      refresh.addEventListener("click", () => refreshSnapshot(true));
    }
    const sheet = $("#m-sheet");
    if (sheet) {
      const close = $("#m-sheet-close");
      if (close) close.addEventListener("click", closeSheet);
      sheet.addEventListener("click", (event) => {
        if (event.target.closest("[data-close-sheet]")) closeSheet();
      });
      document.addEventListener("keydown", (event) => {
        if (event.key === "Escape" && state.detailId) closeSheet();
      });
    }
    window.addEventListener(
      "resize",
      debounce(() => {
        if (!state.snapshot) return;
        renderChainChart();
        if (state.detailId) renderSheet();
      }, 160),
    );
  }

  async function boot() {
    bindEvents();
    await initialLoad();
    if (isPollingRequested() || !("EventSource" in window)) {
      startPolling();
      return;
    }
    setInterval(() => {
      if (!state.connected) refreshSnapshot(false);
    }, POLL_INTERVAL_MS);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }
})();
