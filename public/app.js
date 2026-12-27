(function () {
  "use strict";

  const DAY_MS = 24 * 60 * 60 * 1000;
  const RANGE_MS = {
    "1h": 60 * 60 * 1000,
    "6h": 6 * 60 * 60 * 1000,
    "24h": 24 * 60 * 60 * 1000,
  };
  const TOKEN_MONOGRAM = {
    LGNS: "L",
    AILGNS: "Ai",
    GLGNS: "g",
    FLGNS: "f",
    GD: "GD",
    RM: "RM",
  };
  const FORMAT = window.AnubisFormat;
  const FEATURED_TOKEN_IDS = ["AILGNS", "LGNS"];
  const COMPACT_TOKEN_IDS = ["GLGNS", "FLGNS", "GD", "RM"];
  const CHAIN_TABS = {
    tps: {
      label: "TPS",
      pointKey: "tps",
      note: "TPS · 20 块滚动平均",
      color: "#4ad9c8",
      zeroBased: true,
      formatY: (value) => value.toFixed(2),
      formatValue: (value) => value.toFixed(2) + " tx/s",
    },
    gas: {
      label: "Gas 利用率",
      pointKey: "gasUtil",
      note: "Gas 利用率 · 最新区块 gasUsed / gasLimit",
      color: "#e8b45a",
      zeroBased: true,
      formatY: (value) => value.toFixed(2) + "%",
      formatValue: (value) => value.toFixed(2) + "%",
    },
    blockTime: {
      label: "出块间隔",
      pointKey: "blockTimeMs",
      note: "出块间隔 · 区块时间差",
      color: "#6bb8ff",
      zeroBased: false,
      formatY: (value) => (value / 1000).toFixed(2) + "s",
      formatValue: (value) => (value / 1000).toFixed(2) + " s",
    },
  };

  const POLL_INTERVAL_MS = 15000;
  const SSE_CONNECT_TIMEOUT_MS = 8000;

  const state = {
    snapshot: null,
    chainHistory: [],
    tokenHistories: {},
    connected: false,
    everConnected: false,
    polling: false,
    pollTimer: null,
    sseFallbackTimer: null,
    paused: false,
    chainTab: "tps",
    detailId: null,
    detailRange: "24h",
    renderPrev: null,
    lastProgress: null,
    es: null,
    toastTimer: null,
    loaded: false,
  };

  const $ = (selector, root) => (root || document).querySelector(selector);
  const $$ = (selector, root) => Array.from((root || document).querySelectorAll(selector));

  // ---------------------------------------------------------------------------
  // 基础工具
  // ---------------------------------------------------------------------------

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
    const r = parseInt(color.slice(0, 2), 16);
    const g = parseInt(color.slice(2, 4), 16);
    const b = parseInt(color.slice(4, 6), 16);
    return "rgba(" + r + "," + g + "," + b + "," + alpha + ")";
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

  function validHash(value) {
    return /^0x[0-9a-fA-F]{64}$/.test(String(value || ""));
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

  function formatDateMMDD(dateText) {
    if (typeof dateText !== "string") return "";
    const parts = dateText.split("-");
    if (parts.length < 3) return dateText.slice(5);
    return parts[1] + "/" + parts[2];
  }

  function timeAgo(value) {
    const ms = typeof value === "number" ? value : Date.parse(value);
    if (!Number.isFinite(ms)) return "—";
    const delta = Math.max(0, Date.now() - ms);
    const seconds = Math.floor(delta / 1000);
    if (seconds < 60) return seconds + " 秒前";
    const minutes = Math.floor(seconds / 60);
    if (minutes < 60) return minutes + " 分钟前";
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return hours + " 小时前";
    return Math.floor(hours / 24) + " 天前";
  }

  function pct(value, digits) {
    return FORMAT.formatPercent(value, digits === undefined ? 2 : digits);
  }

  function signedPct(value) {
    return FORMAT.formatSignedPercent(value, 2);
  }

  function changeMeta(value) {
    if (!isNum(value)) return { cls: "change-flat", arrow: "•", text: "—" };
    if (value > 0.000001) {
      return { cls: "change-up", arrow: "▲", text: signedPct(value) };
    }
    if (value < -0.000001) {
      return { cls: "change-down", arrow: "▼", text: signedPct(value) };
    }
    return { cls: "change-flat", arrow: "•", text: "0.00%" };
  }

  function formatPrice(value) {
    return FORMAT.formatPrice(value);
  }

  function formatPriceAxis(value) {
    return FORMAT.formatPriceAxis(value);
  }

  function compactNumber(value) {
    return FORMAT.formatCompactNumber(value);
  }

  function formatUsdCompact(value) {
    return FORMAT.formatUsdCompact(value);
  }

  function formatUsdFull(value) {
    return FORMAT.formatUsd(value);
  }

  function formatUsdReference(value) {
    return FORMAT.formatUsdReference(value);
  }

  function formatInt(value) {
    return FORMAT.formatInteger(value);
  }

  function formatDecimal(value, digits) {
    return FORMAT.formatDecimal(value, digits === undefined ? 2 : digits);
  }

  function formatMs(value) {
    return FORMAT.formatDuration(value);
  }

  function formatDaiAmount(value) {
    return FORMAT.formatDaiAmount(value);
  }

  function formatMethod(method) {
    const raw = String(method || "调用").replace(/\(.*$/, "");
    if (!raw) return "调用";
    return raw.length > 20 ? raw.slice(0, 19) + "…" : raw;
  }

  function methodTone(method) {
    const text = String(method || "").toLowerCase();
    if (/transfer|send|enterarena|deposit|withdraw|claim/.test(text)) {
      return "method-green";
    }
    if (/swap|burn|stake|mint|buy|sell|approve/.test(text)) {
      return "method-gold";
    }
    return "";
  }

  function showToast(message) {
    const toast = $("#toast");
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

  function hashString(text) {
    let hash = 2166136261;
    for (let i = 0; i < text.length; i += 1) {
      hash ^= text.charCodeAt(i);
      hash = Math.imul(hash, 16777619);
    }
    return (hash >>> 0).toString(36);
  }

  function seriesHash(points) {
    let hash = 2166136261;
    for (const point of points) {
      hash ^= Math.floor(point.t / 1000);
      hash = Math.imul(hash, 16777619);
      const text = String(Number(point.v).toPrecision(10));
      for (let i = 0; i < text.length; i += 1) {
        hash ^= text.charCodeAt(i);
        hash = Math.imul(hash, 16777619);
      }
    }
    return (hash >>> 0).toString(36);
  }

  // ---------------------------------------------------------------------------
  // 历史数据
  // ---------------------------------------------------------------------------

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

  function sortedHistory() {
    return (state.chainHistory || [])
      .filter((p) => isNum(p.t))
      .slice()
      .sort((a, b) => a.t - b.t);
  }

  function tokenHistory(tokenId) {
    const history = state.tokenHistories[tokenId];
    return Array.isArray(history) ? history : [];
  }

  // ---------------------------------------------------------------------------
  // 状态 / 顶栏 / 加载进度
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
        if (!state.paused) refreshSnapshot(false);
      }, POLL_INTERVAL_MS);
    }
  }

  function renderStatus() {
    const pill = $("#status-pill");
    const text = $("#status-text");
    const last = $("#last-update");
    const pauseBtn = $("#pause-btn");
    if (!pill || !text || !last || !pauseBtn) return;

    let cls = "status-connecting";
    let label = "连接中";
    if (state.snapshot && state.polling) {
      if (state.paused) {
        cls = "status-paused";
        label = "已暂停";
      } else if (state.snapshot.status === "degraded") {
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
      if (state.paused) {
        cls = "status-paused";
        label = "已暂停";
      } else {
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
      }
    } else if (state.snapshot && !state.connected) {
      cls = state.everConnected ? "status-degraded" : "status-connecting";
      label = state.everConnected ? "重连中" : "连接中";
    }
    pill.className = "status-pill " + cls;
    text.textContent = label;

    let healthText = "等待数据源";
    const health = state.snapshot && state.snapshot.health;
    if (health) {
      const labels = {
        rpc: "RPC",
        explorer: "浏览器 API",
        rpcLogs: "主池日志",
        llama: "TVL",
      };
      const bad = Object.keys(labels).filter((key) => health[key] && !health[key].ok);
      healthText = bad.length
        ? "异常：" + bad.map((key) => labels[key]).join("、")
        : "所有数据源正常";
    }
    pill.title = healthText;

    if (state.snapshot) {
      last.textContent = "更新 " + formatClockSeconds(state.snapshot.serverTime);
      last.title = formatDateTime(state.snapshot.serverTime);
    } else {
      last.textContent = "等待数据…";
      last.title = "";
    }

    pauseBtn.textContent = state.paused ? "继续" : "暂停";
    pauseBtn.setAttribute("aria-pressed", state.paused ? "true" : "false");
  }

  function updateLoaderUI() {
    const data = state.snapshot;
    const loader = $("#loader");
    const warmbar = $("#warmbar");
    if (!loader || !warmbar) return;

    const progress =
      (data && data.progress) || state.lastProgress || { percent: 0, label: "连接 Anubis RPC…" };
    const percent = Math.max(0, Math.min(100, Number(progress.percent) || 0));

    if (!data || !data.hasData) {
      loader.classList.remove("hidden");
      $("#loader-bar").style.width = percent + "%";
      $("#loader-percent").textContent = Math.round(percent) + "%";
      const label =
        data && data.error
          ? "连接失败：" + data.error + "，正在重试…"
          : progress.label || "连接 Anubis RPC…";
      $("#loader-label").textContent = label;
    } else {
      loader.classList.add("hidden");
    }

    if (data && data.hasData && data.warming && !data.ready) {
      warmbar.hidden = false;
      $("#warmbar-label").textContent = progress.label || "同步 24 小时主池历史…";
      $("#warmbar-fill").style.width = percent + "%";
      $("#warmbar-percent").textContent = Math.round(percent) + "%";
    } else {
      warmbar.hidden = true;
    }
  }

  function updateProgress(progress) {
    state.lastProgress = progress;
    if (!state.snapshot || state.paused) {
      updateLoaderUI();
      return;
    }
    state.snapshot = Object.assign({}, state.snapshot, { progress: progress });
    updateLoaderUI();
  }

  // ---------------------------------------------------------------------------
  // 应用快照 / 实时增量
  // ---------------------------------------------------------------------------

  function prepareRenderPrev(previous) {
    if (!previous) {
      state.renderPrev = {
        chain: null,
        prices: new Map(),
        maxBlock: null,
        txHashes: null,
      };
      return;
    }
    const previousBlocks = Array.isArray(previous.chain && previous.chain.blocks)
      ? previous.chain.blocks
      : [];
    const previousTxs = Array.isArray(previous.chain && previous.chain.txs)
      ? previous.chain.txs
      : [];
    state.renderPrev = {
      chain: previous.chain || null,
      prices: new Map(
        (previous.tokens || []).map((token) => [token.id, token.price]),
      ),
      maxBlock: previousBlocks.length
        ? Math.max.apply(null, previousBlocks.map((block) => block.number))
        : 0,
      txHashes: new Set(previousTxs.map((tx) => tx.hash)),
    };
  }

  function applySnapshot(data) {
    if (!data || typeof data !== "object") return;
    const previous = state.snapshot;
    prepareRenderPrev(previous);
    state.snapshot = data;
    state.loaded = true;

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
    state.renderPrev = null;
  }

  function sortedHistoryFrom(points) {
    return points
      .filter((point) => point && Number.isFinite(point.t))
      .slice()
      .sort((a, b) => a.t - b.t);
  }

  function applyLive(live) {
    if (!live || typeof live !== "object") return;
    if (!state.snapshot) return;
    const previous = state.snapshot;
    prepareRenderPrev(previous);

    const chain = Object.assign({}, previous.chain, live.chain);
    delete chain.point;
    delete chain.history;
    chain.dailyTx = previous.chain ? previous.chain.dailyTx : [];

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
    state.renderPrev = null;
  }

  async function fetchSnapshot() {
    const response = await fetch("/api/snapshot", {
      cache: "no-store",
      headers: { accept: "application/json" },
    });
    if (!response.ok) throw new Error("HTTP " + response.status);
    return response.json();
  }

  // ---------------------------------------------------------------------------
  // 渲染总入口
  // ---------------------------------------------------------------------------

  function renderAll() {
    if (!state.snapshot) {
      renderStatus();
      return;
    }
    renderStatus();
    renderKpis();
    renderSubstats();
    renderChainChart();
    renderDailyChart();
    renderPoolSummary();
    renderTokenCards();
    renderBlocks();
    renderTxs();
    renderFooterMeta();
    if (state.detailId) renderDialog();
    state.renderPrev = null;
  }

  function renderFooterMeta() {
    const data = state.snapshot;
    if (!data) return;
    const chain = data.chain || {};
    const meta = data.meta || {};
    const parts = [];
    if (chain.blockHeight) parts.push("区块 #" + formatInt(chain.blockHeight));
    if (meta.chainName) parts.push(meta.chainName + " 主网");
    if (data.serverTime) parts.push("数据时间 " + formatDateTime(data.serverTime));
    $("#footer-meta").textContent = parts.join(" · ");
  }

  // ---------------------------------------------------------------------------
  // KPI / 补充指标
  // ---------------------------------------------------------------------------

  function renderKpis() {
    const container = $("#kpis");
    const chain = state.snapshot.chain || {};
    const previous = state.renderPrev && state.renderPrev.chain;
    const gas = chain.gasPrice || {};
    const blockFlash =
      previous &&
      isNum(previous.blockHeight) &&
      isNum(chain.blockHeight) &&
      chain.blockHeight > previous.blockHeight
        ? "flash-up"
        : "";
    const utilization = isNum(chain.networkUtilization)
      ? Math.max(0, Math.min(100, chain.networkUtilization))
      : 0;
    const cards = [
      {
        label: "区块高度",
        value: formatInt(chain.blockHeight),
        trend: "LIVE",
        sub:
          "最新区块 · " +
          (chain.latestBlockTimestamp ? timeAgo(chain.latestBlockTimestamp) : "等待区块"),
        flash: blockFlash,
      },
      {
        label: "实时 TPS",
        value: isNum(chain.tps) ? chain.tps.toFixed(2) : "—",
        unit: "tx/s",
        trend: "20B AVG",
        sub: "最近 20 个区块的滚动平均",
      },
      {
        label: "平均出块",
        value: formatMs(chain.averageBlockTimeMs),
        trend: "AVG",
        sub: "浏览器统计的平均出块间隔",
      },
      {
        label: "Gas 均价",
        value: isNum(gas.average) ? gas.average.toFixed(2) : "—",
        unit: "Gwei",
        trend: "GAS",
        sub:
          "慢 " +
          (isNum(gas.slow) ? gas.slow.toFixed(2) : "—") +
          " · 快 " +
          (isNum(gas.fast) ? gas.fast.toFixed(2) : "—"),
      },
      {
        label: "网络利用率",
        value: pct(chain.networkUtilization),
        trend: "UTIL",
        sub: "最近区块 Gas 使用率 " + pct(chain.gasUtilization),
        bar: utilization,
      },
      {
        label: "DAI 价格",
        value: isNum(chain.daiPrice) ? formatUsdReference(chain.daiPrice) : "—",
        trend: "STABLE",
        sub: "USDT " + (() => {
          const quote = (state.snapshot.meta && state.snapshot.meta.quotes) || [];
          const usdt = quote.find((item) => item.key === "USDT");
          return usdt && isNum(usdt.price) ? formatUsdReference(usdt.price) : "—";
        })(),
      },
    ];

    container.innerHTML = cards
      .map(
        (card) =>
          '<article class="kpi-card ' +
          (card.flash || "") +
          '">' +
          '<div class="kpi-head"><span class="kpi-label">' +
          esc(card.label) +
          '</span><span class="kpi-trend">' +
          esc(card.trend) +
          "</span></div>" +
          '<div class="kpi-value">' +
          esc(card.value) +
          (card.unit ? '<span class="kpi-unit">' + esc(card.unit) + "</span>" : "") +
          "</div>" +
          '<div class="kpi-sub">' +
          esc(card.sub) +
          "</div>" +
          (card.bar === undefined
            ? ""
            : '<div class="kpi-bar"><span style="width:' +
              card.bar.toFixed(2) +
              '%"></span></div>') +
          "</article>",
      )
      .join("");
  }

  function renderSubstats() {
    const container = $("#substats");
    const chain = state.snapshot.chain || {};
    const totals = state.snapshot.totals || {};
    const items = [
      { label: "累计交易数", value: formatInt(chain.totalTransactions) },
      { label: "今日交易数", value: formatInt(chain.transactionsToday) },
      { label: "链上地址数", value: formatInt(chain.totalAddresses) },
      { label: "RocketSwap TVL", value: formatUsdFull(chain.rocketSwapTvl) },
      { label: "六池总流动性", value: formatUsdFull(totals.liquidity) },
      { label: "六币主池 24h 成交额", value: formatUsdFull(totals.volume24h) },
    ];
    container.innerHTML = items
      .map(
        (item) =>
          '<div class="substat"><div class="substat-label">' +
          esc(item.label) +
          '</div><div class="substat-value" title="' +
          esc(item.value) +
          '">' +
          esc(item.value) +
          "</div></div>",
      )
      .join("");
  }

  // ---------------------------------------------------------------------------
  // 图表：实时链上脉搏 + 30 天交易柱状图
  // ---------------------------------------------------------------------------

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
    if (result[result.length - 1] !== points[lastIndex]) {
      result.push(points[lastIndex]);
    }
    return result;
  }

  function chartSize(container) {
    return {
      width: Math.max(240, Math.floor(container.clientWidth || 0)),
      height: Math.max(160, Math.floor(container.clientHeight || 0)),
    };
  }

  function renderChainChart() {
    const container = $("#chain-chart");
    const note = $("#chain-chart-note");
    const range = $("#chain-chart-range");
    if (!container) return;

    for (const button of $$("#chain-tabs [data-chain-tab]")) {
      const active = button.dataset.chainTab === state.chainTab;
      button.classList.toggle("active", active);
      button.setAttribute("aria-selected", active ? "true" : "false");
    }

    const tab = CHAIN_TABS[state.chainTab] || CHAIN_TABS.tps;
    const cutoff = Date.now() - DAY_MS - 60000;
    const points = sortedHistory()
      .filter((point) => point.t >= cutoff && isNum(point[tab.pointKey]))
      .map((point) => ({ t: point.t, v: point[tab.pointKey] }));
    if (note) note.textContent = tab.note;
    if (range) range.textContent = points.length ? rangeLabel(points) : "";

    if (points.length < 2) {
      container.dataset.sig = "";
      container.innerHTML = '<div class="chart-empty">正在采集链上样本，图表会在 30 秒内出现…</div>';
      return;
    }
    drawLineChart(container, points, {
      id: "chain-" + state.chainTab,
      color: tab.color,
      zeroBased: tab.zeroBased,
      formatY: tab.formatY,
      formatValue: tab.formatValue,
      formatTime: formatClock,
      label: tab.label,
      extraSig: "chain",
    });
  }

  function renderDailyChart() {
    const container = $("#daily-chart");
    const totalEl = $("#daily-total");
    const noteEl = $("#daily-note");
    if (!container) return;
    const rows = (state.snapshot.chain && state.snapshot.chain.dailyTx) || [];
    const total = rows.reduce((sum, row) => sum + (Number(row.count) || 0), 0);
    if (totalEl) totalEl.textContent = total ? formatInt(total) : "—";
    if (noteEl) {
      noteEl.textContent = rows.length
        ? "日均 " + formatInt(Math.round(total / rows.length))
        : "";
    }
    if (!rows.length) {
      container.dataset.sig = "";
      container.innerHTML = '<div class="chart-empty">读取每日交易数据…</div>';
      return;
    }
    drawBarChart(container, rows, {
      id: "daily",
      color: "#e8b45a",
      formatY: (value) => compactNumber(value),
      formatValue: (value) => formatInt(value) + " tx",
      extraSig: "daily",
    });
  }

  function rangeLabel(points) {
    if (!points || points.length < 2) return "";
    const span = points[points.length - 1].t - points[0].t;
    if (span >= 23.5 * 60 * 60 * 1000) return "最近 24 小时";
    if (span >= 60 * 60 * 1000) return "最近 " + (span / 3600000).toFixed(1) + " 小时";
    if (span >= 60 * 1000) return "最近 " + Math.round(span / 60000) + " 分钟";
    return "最近 " + Math.max(1, Math.round(span / 1000)) + " 秒";
  }

  function drawLineChart(container, rawPoints, options) {
    const size = chartSize(container);
    const width = size.width;
    const height = size.height;
    if (!container.clientWidth || !container.clientHeight) return;

    const points = thinPoints(rawPoints, 280);
    if (points.length < 2) {
      container.dataset.sig = "";
      container.innerHTML = '<div class="chart-empty">历史数据不足</div>';
      return;
    }
    const sig =
      [options.id, options.extraSig || "", width, height, seriesHash(points)].join("|");
    if (container.dataset.sig === sig) return;
    container.dataset.sig = sig;

    const margin = {
      top: 14,
      right: 14,
      bottom: 26,
      left: width < 470 ? 48 : 58,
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
      vMax = vMax > 0 ? vMax : 1;
    } else {
      const spanValue = vMax - vMin;
      const padding = spanValue > 0 ? spanValue * 0.12 : Math.abs(vMax || 1) * 0.01 + 0.5;
      vMax += padding;
      vMin -= padding;
      if (vMin < 0 && Math.min.apply(null, values) >= 0) vMin = 0;
    }
    if (vMax <= vMin) vMax = vMin + 1;
    if (options.zeroBased) vMax *= 1.1;

    const xOf = (t) => margin.left + ((t - minT) / (maxT - minT)) * plotW;
    const yOf = (v) => margin.top + (1 - (v - vMin) / (vMax - vMin)) * plotH;
    const xs = timestamps.map(xOf);
    const ys = values.map(yOf);

    const gridLines = [];
    const yTicks = 4;
    for (let i = 0; i <= yTicks; i += 1) {
      const value = vMin + ((vMax - vMin) * i) / yTicks;
      const y = yOf(value);
      gridLines.push(
        '<line class="grid-line" x1="' +
          margin.left +
          '" y1="' +
          y.toFixed(1) +
          '" x2="' +
          (width - margin.right) +
          '" y2="' +
          y.toFixed(1) +
          '"/>' +
          '<text class="axis-label" x="' +
          (margin.left - 8) +
          '" y="' +
          (y + 3).toFixed(1) +
          '" text-anchor="end">' +
          esc(options.formatY(value)) +
          "</text>",
      );
    }

    const xTickCount = width < 520 ? 3 : 4;
    const xLabels = [];
    const seenXLabels = new Set();
    for (let i = 0; i <= xTickCount; i += 1) {
      const t = minT + ((maxT - minT) * i) / xTickCount;
      const x = xOf(t);
      const label = options.formatTime(t);
      if (seenXLabels.has(label) && i !== 0 && i !== xTickCount) continue;
      seenXLabels.add(label);
      const anchorClass = i === 0 ? " start" : i === xTickCount ? " end" : "";
      xLabels.push(
        '<text class="x-label' +
          anchorClass +
          '" x="' +
          x.toFixed(1) +
          '" y="' +
          (height - 6) +
          '">' +
          esc(label) +
          "</text>",
      );
    }

    const linePath = points
      .map(
        (point, index) =>
          (index === 0 ? "M" : "L") +
          xOf(point.t).toFixed(1) +
          " " +
          yOf(point.v).toFixed(1),
      )
      .join(" ");
    const baseY = (margin.top + plotH).toFixed(1);
    const areaPath =
      linePath +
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
    const lastX = xs[xs.length - 1].toFixed(1);
    const lastY = ys[ys.length - 1].toFixed(1);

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
      '<linearGradient id="grad-' +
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
      gridLines.join("") +
      xLabels.join("") +
      '<path class="area-path" d="' +
      areaPath +
      '" fill="url(#grad-' +
      safeId +
      ')"/>' +
      '<path class="line-path" d="' +
      linePath +
      '" stroke="' +
      color +
      '"/>' +
      '<g class="hover-group" style="display:none">' +
      '<line class="hover-line" x1="0" y1="' +
      margin.top +
      '" x2="0" y2="' +
      (margin.top + plotH) +
      '"/>' +
      '<circle class="hover-dot" r="4" cx="0" cy="0" fill="' +
      color +
      '"/>' +
      "</g>" +
      '<circle class="last-dot" r="3.6" cx="' +
      lastX +
      '" cy="' +
      lastY +
      '" fill="' +
      color +
      '"/>' +
      '<rect class="chart-overlay" x="' +
      margin.left +
      '" y="' +
      margin.top +
      '" width="' +
      plotW +
      '" height="' +
      plotH +
      '" fill="transparent"/>' +
      "</svg>" +
      '<div class="chart-tip"></div>';

    const svg = $("svg", container);
    const overlay = $(".chart-overlay", container);
    const hoverGroup = $(".hover-group", container);
    const hoverLine = $(".hover-line", container);
    const hoverDot = $(".hover-dot", container);
    const tip = $(".chart-tip", container);
    if (!svg || !overlay || !hoverGroup || !hoverLine || !hoverDot || !tip) return;

    const hide = () => {
      hoverGroup.style.display = "none";
      tip.classList.remove("show");
    };
    const show = (event) => {
      const rect = svg.getBoundingClientRect();
      const scaleX = width / (rect.width || 1);
      const scaleY = height / (rect.height || 1);
      const mx = (event.clientX - rect.left) * scaleX;
      const my = (event.clientY - rect.top) * scaleY;
      if (mx < margin.left - 2 || mx > width - margin.right + 2) {
        hide();
        return;
      }
      let low = 0;
      let high = xs.length - 1;
      while (low < high) {
        const mid = Math.floor((low + high) / 2);
        if (xs[mid] < mx) low = mid + 1;
        else high = mid;
      }
      let index = low;
      if (index > 0 && Math.abs(xs[index - 1] - mx) < Math.abs(xs[index] - mx)) {
        index -= 1;
      }
      const x = xs[index];
      const y = ys[index];
      const point = points[index];
      hoverGroup.style.display = "";
      hoverLine.setAttribute("x1", x);
      hoverLine.setAttribute("x2", x);
      hoverDot.setAttribute("cx", x);
      hoverDot.setAttribute("cy", y);
      tip.innerHTML =
        '<span class="tip-time">' +
        esc(formatDateTime(point.t)) +
        "</span>" +
        esc(options.label || "") +
        " · <strong>" +
        esc(options.formatValue(point.v)) +
        "</strong>";
      tip.classList.add("show");
      const tipW = tip.offsetWidth || 150;
      const tipH = tip.offsetHeight || 46;
      let left = mx + 12;
      if (left + tipW > width - 4) left = mx - tipW - 12;
      left = Math.max(4, Math.min(width - tipW - 4, left));
      let top = my - tipH - 12;
      if (top < 4) top = my + 14;
      top = Math.max(4, Math.min(height - tipH - 4, top));
      tip.style.left = left.toFixed(0) + "px";
      tip.style.top = top.toFixed(0) + "px";
    };
    overlay.addEventListener("pointermove", show);
    overlay.addEventListener("pointerleave", hide);
    overlay.addEventListener("pointercancel", hide);
  }

  function drawBarChart(container, rows, options) {
    const size = chartSize(container);
    const width = size.width;
    const height = size.height;
    if (!container.clientWidth || !container.clientHeight) return;
    const sig = [
      options.id,
      options.extraSig || "",
      width,
      height,
      rows.map((row) => row.date).join(","),
      seriesHash(rows.map((row, index) => ({ t: index, v: row.count }))),
    ].join("|");
    if (container.dataset.sig === sig) return;
    container.dataset.sig = sig;

    const margin = { top: 14, right: 8, bottom: 26, left: width < 470 ? 42 : 52 };
    const plotW = Math.max(10, width - margin.left - margin.right);
    const plotH = Math.max(10, height - margin.top - margin.bottom);
    const values = rows.map((row) => Number(row.count) || 0);
    const maxValue = Math.max.apply(null, values.concat([1]));
    const yMax = maxValue * 1.12;
    const yOf = (value) => margin.top + (1 - value / yMax) * plotH;
    const color = safeColor(options.color);
    const slot = plotW / rows.length;
    const barWidth = Math.max(2, Math.min(28, slot * 0.66));
    const grid = [];
    const yTicks = 4;
    for (let i = 0; i <= yTicks; i += 1) {
      const value = (yMax * i) / yTicks;
      const y = yOf(value);
      grid.push(
        '<line class="grid-line" x1="' +
          margin.left +
          '" y1="' +
          y.toFixed(1) +
          '" x2="' +
          (width - margin.right) +
          '" y2="' +
          y.toFixed(1) +
          '"/>' +
          '<text class="axis-label" x="' +
          (margin.left - 7) +
          '" y="' +
          (y + 3).toFixed(1) +
          '" text-anchor="end">' +
          esc(options.formatY(value)) +
          "</text>",
      );
    }
    const labelEvery = Math.max(1, Math.ceil(rows.length / 6));
    const labelSet = new Set();
    for (let i = 0; i < rows.length; i += labelEvery) labelSet.add(i);
    labelSet.add(rows.length - 1);
    const bars = [];
    const xsCenters = [];
    for (let i = 0; i < rows.length; i += 1) {
      const value = values[i];
      const center = margin.left + slot * (i + 0.5);
      xsCenters.push(center);
      const y = yOf(value);
      const barHeight = Math.max(1, margin.top + plotH - y);
      const isLatest = i === rows.length - 1;
      bars.push(
        '<rect class="bar' +
          (isLatest ? " bar-latest" : "") +
          '" data-index="' +
          i +
          '" x="' +
          (center - barWidth / 2).toFixed(1) +
          '" y="' +
          y.toFixed(1) +
          '" width="' +
          barWidth.toFixed(1) +
          '" height="' +
          barHeight.toFixed(1) +
          '" rx="' +
          Math.min(3, barWidth / 2).toFixed(1) +
          '" fill="' +
          color +
          '" fill-opacity="' +
          (isLatest ? "1" : "0.58") +
          '"/>',
      );
      if (labelSet.has(i)) {
        const anchorClass = i === 0 ? " start" : i === rows.length - 1 ? " end" : "";
        bars.push(
          '<text class="x-label' +
            anchorClass +
            '" x="' +
            center.toFixed(1) +
            '" y="' +
            (height - 6) +
            '">' +
            esc(formatDateMMDD(rows[i].date)) +
            "</text>",
        );
      }
    }
    const safeId = String(options.id).replace(/[^a-zA-Z0-9_-]/g, "");
    container.innerHTML =
      '<svg width="' +
      width +
      '" height="' +
      height +
      '" viewBox="0 0 ' +
      width +
      " " +
      height +
      '" role="img" aria-label="每日交易数">' +
      "<defs>" +
      '<linearGradient id="bar-' +
      safeId +
      '" x1="0" y1="0" x2="0" y2="1">' +
      '<stop offset="0%" stop-color="' +
      color +
      '"/>' +
      '<stop offset="100%" stop-color="' +
      hexToRgba(color, 0.45) +
      '"/>' +
      "</linearGradient>" +
      "</defs>" +
      grid.join("") +
      bars.join("") +
      '<rect class="chart-overlay" x="' +
      margin.left +
      '" y="' +
      margin.top +
      '" width="' +
      plotW +
      '" height="' +
      plotH +
      '" fill="transparent"/>' +
      "</svg>" +
      '<div class="chart-tip"></div>';

    const svg = $("svg", container);
    const overlay = $(".chart-overlay", container);
    const tip = $(".chart-tip", container);
    if (!svg || !overlay || !tip) return;
    const hide = () => tip.classList.remove("show");
    const show = (event) => {
      const rect = svg.getBoundingClientRect();
      const scaleX = width / (rect.width || 1);
      const mx = (event.clientX - rect.left) * scaleX;
      const index = Math.max(
        0,
        Math.min(rows.length - 1, Math.floor((mx - margin.left) / slot)),
      );
      const row = rows[index];
      tip.innerHTML =
        '<span class="tip-time">' +
        esc(row.date) +
        "</span>" +
        esc(options.formatValue(values[index]));
      tip.classList.add("show");
      const tipW = tip.offsetWidth || 140;
      const tipH = tip.offsetHeight || 44;
      let left = xsCenters[index] + 10;
      if (left + tipW > width - 4) left = xsCenters[index] - tipW - 10;
      left = Math.max(4, Math.min(width - tipW - 4, left));
      let top = yOf(values[index]) - tipH - 10;
      if (top < 4) top = yOf(values[index]) + 12;
      top = Math.max(4, Math.min(height - tipH - 4, top));
      tip.style.left = left.toFixed(0) + "px";
      tip.style.top = top.toFixed(0) + "px";
    };
    overlay.addEventListener("pointermove", show);
    overlay.addEventListener("pointerleave", hide);
    overlay.addEventListener("pointercancel", hide);
  }

  // ---------------------------------------------------------------------------
  // 代币卡片
  // ---------------------------------------------------------------------------

  function sparklineSvg(points, color, id) {
    const width = 240;
    const height = 56;
    if (!points || points.length < 2) {
      return (
        '<svg class="sparkline" viewBox="0 0 240 56" preserveAspectRatio="none" aria-hidden="true">' +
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
    const area =
      line +
      " L" +
      width +
      " " +
      height +
      " L0 " +
      height +
      " Z";
    const safeId = String(id).replace(/[^a-zA-Z0-9_-]/g, "");
    return (
      '<svg class="sparkline" viewBox="0 0 ' +
      width +
      " " +
      height +
      '" preserveAspectRatio="none" aria-hidden="true">' +
      "<defs>" +
      '<linearGradient id="spark-' +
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
      '<path d="' +
      area +
      '" fill="url(#spark-' +
      safeId +
      ')"/>' +
      '<path d="' +
      line +
      '" fill="none" stroke="' +
      color +
      '" stroke-width="1.8" vector-effect="non-scaling-stroke" stroke-linecap="round" stroke-linejoin="round"/>' +
      "</svg>"
    );
  }

  function renderPoolSummary() {
    const container = $("#pool-summary");
    const totals = state.snapshot.totals || {};
    const tokens = state.snapshot.tokens || [];
    const withChange = tokens.filter((token) => isNum(token.change24h));
    const best = withChange.slice().sort((a, b) => b.change24h - a.change24h)[0];
    const worst = withChange.slice().sort((a, b) => a.change24h - b.change24h)[0];
    const chips = [
      { label: "六池总流动性", value: formatUsdFull(totals.liquidity) },
      { label: "24h 主池成交额", value: formatUsdFull(totals.volume24h) },
      { label: "24h 交易笔数", value: formatInt(totals.trades24h) },
    ];
    if (best) {
      chips.push({
        label: "领涨 · " + best.symbol,
        value: signedPct(best.change24h),
        tone: "up",
      });
    }
    if (worst) {
      chips.push({
        label: "领跌 · " + worst.symbol,
        value: signedPct(worst.change24h),
        tone: "down",
      });
    }
    container.innerHTML = chips
      .map(
        (chip) =>
          '<span class="sum-chip"><span>' +
          esc(chip.label) +
          '</span><strong class="' +
          (chip.tone || "") +
          '">' +
          esc(chip.value) +
          "</strong></span>",
      )
      .join("");
  }

  function tokenSparkPoints(tokenId) {
    return tokenHistory(tokenId)
      .filter((point) => isNum(point.p))
      .map((point) => ({ t: point.t, p: point.p }));
  }

  function tokenFlashClass(token, previousPrices) {
    const prevPrice = previousPrices.get(token.id);
    if (isNum(prevPrice) && isNum(token.price)) {
      if (token.price > prevPrice) return "flash-up";
      if (token.price < prevPrice) return "flash-down";
    }
    return "";
  }

  function featuredTokenCard(token, previousPrices) {
    const color = safeColor(token.color);
    const change = changeMeta(token.change24h);
    const quote = token.quote || "DAI";
    const flash = tokenFlashClass(token, previousPrices);
    return (
      '<article class="token-card featured-token" role="button" tabindex="0" data-token-id="' +
      esc(token.id) +
      '" style="' +
      tokenStyle(token) +
      '" aria-label="查看 ' +
      esc(token.symbol) +
      ' 核心主池详情">' +
      '<div class="featured-head">' +
      '<div class="token-top">' +
      '<span class="token-icon token-icon-featured">' +
      esc(tokenMonogram(token)) +
      "</span>" +
      '<span class="token-title"><span class="token-symbol">' +
      esc(token.symbol) +
      '</span><span class="token-name">' +
      esc(token.name || token.symbol) +
      "</span></span>" +
      "</div>" +
      '<span class="featured-tag">核心主池 · ' +
      esc(quote) +
      "</span>" +
      "</div>" +
      '<div class="featured-price-block">' +
      '<div class="live-price-label"><span class="live-price-dot"></span>实时价格 <span class="live-price-unit">USD</span></div>' +
      '<div class="featured-price-row">' +
      '<span class="featured-price ' +
      flash +
      '">' +
      esc(formatPrice(token.price)) +
      "</span>" +
      '<span class="change-badge change-badge-large ' +
      change.cls +
      '">' +
      change.arrow +
      " " +
      esc(change.text) +
      "</span>" +
      "</div>" +
      '<div class="featured-range">24h 最高 ' +
      esc(formatPrice(token.high24h)) +
      " · 最低 " +
      esc(formatPrice(token.low24h)) +
      "</div>" +
      "</div>" +
      '<div class="featured-spark">' +
      sparklineSvg(tokenSparkPoints(token.id), color, token.id) +
      "</div>" +
      '<div class="featured-metrics">' +
      '<div class="featured-metric"><span class="featured-metric-label">24h 成交额</span><strong class="featured-metric-value">' +
      esc(formatUsdFull(token.volume24h)) +
      "</strong></div>" +
      '<div class="featured-metric"><span class="featured-metric-label">流动性</span><strong class="featured-metric-value">' +
      esc(formatUsdFull(token.liquidity)) +
      "</strong></div>" +
      '<div class="featured-metric"><span class="featured-metric-label">FDV</span><strong class="featured-metric-value">' +
      esc(formatUsdFull(token.fdv)) +
      "</strong></div>" +
      '<div class="featured-metric"><span class="featured-metric-label">24h 交易笔数</span><strong class="featured-metric-value">' +
      esc(formatInt(token.trades24h)) +
      "</strong></div>" +
      "</div>" +
      '<div class="token-footer featured-footer"><span>主池 ' +
      esc(quote) +
      " · " +
      esc(shortAddress(token.poolAddress)) +
      '</span><span class="detail-hint">查看详情 →</span></div>' +
      "</article>"
    );
  }

  function compactTokenCard(token, previousPrices) {
    const color = safeColor(token.color);
    const change = changeMeta(token.change24h);
    const quote = token.quote || "DAI";
    const flash = tokenFlashClass(token, previousPrices);
    return (
      '<article class="token-card token-card-compact" role="button" tabindex="0" data-token-id="' +
      esc(token.id) +
      '" style="' +
      tokenStyle(token) +
      '" aria-label="查看 ' +
      esc(token.symbol) +
      ' 主池详情">' +
      '<div class="compact-head">' +
      '<span class="token-icon token-icon-compact">' +
      esc(tokenMonogram(token)) +
      "</span>" +
      '<span class="token-title"><span class="token-symbol">' +
      esc(token.symbol) +
      '</span><span class="token-name">' +
      esc(token.name || token.symbol) +
      "</span></span>" +
      '<span class="change-badge change-badge-small ' +
      change.cls +
      '">' +
      change.arrow +
      " " +
      esc(change.text) +
      "</span>" +
      "</div>" +
      '<div class="compact-price-row">' +
      '<span class="compact-price ' +
      flash +
      '">' +
      esc(formatPrice(token.price)) +
      "</span>" +
      '<span class="compact-quote">' +
      esc(quote) +
      " 主池</span>" +
      "</div>" +
      '<div class="compact-spark">' +
      sparklineSvg(tokenSparkPoints(token.id), color, token.id + "-compact") +
      "</div>" +
      '<div class="compact-meta">' +
      '<div class="compact-metric"><span>24h 成交额</span><strong title="' +
      esc(formatUsdFull(token.volume24h)) +
      '">' +
      esc(formatUsdCompact(token.volume24h)) +
      "</strong></div>" +
      '<div class="compact-metric"><span>流动性</span><strong title="' +
      esc(formatUsdFull(token.liquidity)) +
      '">' +
      esc(formatUsdCompact(token.liquidity)) +
      "</strong></div>" +
      "</div>" +
      "</article>"
    );
  }

  function renderTokenCards() {
    const featuredContainer = $("#featured-tokens");
    const compactContainer = $("#token-grid");
    if (!featuredContainer || !compactContainer) return;

    if (!state.snapshot || !Array.isArray(state.snapshot.tokens)) {
      featuredContainer.innerHTML =
        '<div class="empty-cell token-empty">等待代币数据…</div>';
      compactContainer.innerHTML = "";
      return;
    }
    if (!state.snapshot.tokens.length) {
      featuredContainer.innerHTML =
        '<div class="empty-cell token-empty">正在读取核心主池…</div>';
      compactContainer.innerHTML = "";
      return;
    }

    const previous = state.renderPrev || {};
    const previousPrices = previous.prices || new Map();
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
      ? featured.map((token) => featuredTokenCard(token, previousPrices)).join("")
      : '<div class="empty-cell token-empty">等待核心主池数据…</div>';
    compactContainer.innerHTML = compact.length
      ? compact.map((token) => compactTokenCard(token, previousPrices)).join("")
      : '<div class="empty-cell token-empty">暂无其他主池数据</div>';
  }

  // ---------------------------------------------------------------------------
  // 最新区块 / 交易
  // ---------------------------------------------------------------------------

  function renderBlocks() {
    const body = $("#blocks-body");
    const note = $("#blocks-note");
    const blocks = (state.snapshot.chain && state.snapshot.chain.blocks) || [];
    const prev = state.renderPrev;
    const prevMax = prev ? prev.maxBlock : null;
    if (note) note.textContent = blocks.length ? blocks.length + " 条最新区块" : "等待数据…";
    if (!blocks.length) {
      body.innerHTML = '<tr><td colspan="4" class="empty-cell">正在读取区块…</td></tr>';
      return;
    }
    body.innerHTML = blocks
      .map((block) => {
        const isNew = prevMax !== null && Number.isFinite(prevMax) && block.number > prevMax;
        const height = Number(block.number);
        const link =
          Number.isFinite(height)
            ? '<a class="block-link" href="' +
              esc(explorerUrl("/block/" + height)) +
              '" target="_blank" rel="noopener noreferrer">#' +
              esc(formatInt(height)) +
              "</a>"
            : "—";
        const gas = isNum(block.gasUsedPct) ? Math.max(0, Math.min(100, block.gasUsedPct)) : 0;
        return (
          '<tr class="' +
          (isNew ? "row-new" : "") +
          '">' +
          "<td>" +
          link +
          "</td>" +
          '<td><span class="block-time" title="' +
          esc(formatDateTime(block.timestamp)) +
          '">' +
          esc(formatClockSeconds(block.timestamp)) +
          " · " +
          esc(timeAgo(block.timestamp)) +
          "</span></td>" +
          '<td class="num">' +
          esc(formatInt(block.txCount)) +
          "</td>" +
          '<td class="num"><span class="gas-cell"><span class="mini-bar"><span style="width:' +
          gas.toFixed(1) +
          '%"></span></span>' +
          esc(isNum(block.gasUsedPct) ? block.gasUsedPct.toFixed(1) + "%" : "—") +
          "</span></td>" +
          "</tr>"
        );
      })
      .join("");
  }

  function renderTxs() {
    const container = $("#tx-list");
    const note = $("#tx-note");
    const txs = (state.snapshot.chain && state.snapshot.chain.txs) || [];
    const previousHashes = state.renderPrev ? state.renderPrev.txHashes : null;
    if (note) note.textContent = txs.length ? txs.length + " 笔最新交易" : "等待数据…";
    if (!txs.length) {
      container.innerHTML = '<div class="empty-cell">正在读取交易…</div>';
      return;
    }
    container.innerHTML = txs
      .map((tx) => {
        const hashOk = validHash(tx.hash);
        const isNew = previousHashes && !previousHashes.has(tx.hash);
        const hashHtml = hashOk
          ? '<a class="tx-hash" href="' +
            esc(explorerUrl("/tx/" + tx.hash)) +
            '" target="_blank" rel="noopener noreferrer" title="' +
            esc(tx.hash) +
            '">' +
            esc(shortAddress(tx.hash, 12, 8)) +
            "</a>"
          : '<span class="tx-hash">' +
            esc(shortAddress(tx.hash, 12, 8)) +
            "</span>";
        const route =
          '<span class="tx-route" title="' +
          esc(
            (tx.from || "") +
              " → " +
              (tx.toName ? tx.toName + " " : "") +
              (tx.to || ""),
          ) +
          '">' +
          esc(shortAddress(tx.from, 6, 4)) +
          '<span class="arrow">→</span>' +
          esc(tx.toName || shortAddress(tx.to, 6, 4)) +
          "</span>";
        const method = formatMethod(tx.method);
        const tone = methodTone(tx.method);
        const value = isNum(tx.valueDAI) ? formatDaiAmount(tx.valueDAI) : "—";
        const fee = isNum(tx.feeDAI) ? formatDaiAmount(tx.feeDAI) : "—";
        return (
          '<div class="tx-item ' +
          (isNew ? "new" : "") +
          '">' +
          '<span class="method-badge ' +
          tone +
          '" title="' +
          esc(tx.method || "调用") +
          '">' +
          esc(method) +
          "</span>" +
          '<div class="tx-main">' +
          hashHtml +
          route +
          "</div>" +
          '<div class="tx-side">' +
          '<div class="tx-value">' +
          esc(value) +
          "</div>" +
          '<div class="tx-fee">费 ' +
          esc(fee) +
          " · " +
          esc(timeAgo(tx.timestamp)) +
          "</div>" +
          "</div>" +
          "</div>"
        );
      })
      .join("");
  }

  // ---------------------------------------------------------------------------
  // 代币详情弹窗
  // ---------------------------------------------------------------------------

  function selectedToken() {
    if (!state.detailId || !state.snapshot) return null;
    return (
      (state.snapshot.tokens || []).find((token) => token.id === state.detailId) || null
    );
  }

  function statBox(label, value, options) {
    const opts = options || {};
    return (
      '<div class="dlg-stat"><div class="dlg-stat-label">' +
      esc(label) +
      '</div><div class="dlg-stat-value ' +
      (opts.tone || "") +
      '">' +
      esc(value) +
      "</div>" +
      (opts.note ? '<div class="dlg-stat-note">' + esc(opts.note) + "</div>" : "") +
      "</div>"
    );
  }

  function copyButton(value, label) {
    if (!value) return "";
    return (
      '<button type="button" class="copy-btn" data-copy="' +
      esc(value) +
      '" data-label="' +
      esc(label || "内容") +
      '">复制</button>'
    );
  }

  function renderDialog() {
    if (!state.detailId) return;
    const token = selectedToken();
    if (!token) {
      closeDialog();
      return;
    }
    const color = safeColor(token.color);
    const icon = $("#dlg-icon");
    icon.setAttribute("style", tokenStyle(token));
    icon.textContent = tokenMonogram(token);
    $("#dlg-title").textContent = token.symbol;
    $("#dlg-subtitle").textContent =
      (token.name || token.symbol) +
      " · " +
      (token.quote || "DAI") +
      " 主池 · " +
      shortAddress(token.address, 8, 6);

    const change = changeMeta(token.change24h);
    const stats = [
      statBox("最新价格", formatPrice(token.price), { note: "主池储备比即时价" }),
      statBox("24h 涨跌", change.arrow + " " + change.text, {
        tone: change.cls === "change-up" ? "up" : change.cls === "change-down" ? "down" : "",
      }),
      statBox("24h 成交额", formatUsdFull(token.volume24h), {
        note: "主池 Swap 口径",
      }),
      statBox("流动性", formatUsdFull(token.liquidity), {
        note: "稳定币侧储备 × 2",
      }),
      statBox(
        "24h 高 / 低",
        formatPrice(token.high24h) + " / " + formatPrice(token.low24h),
      ),
      statBox("FDV", formatUsdFull(token.fdv), { note: "按链上总供应量" }),
      statBox("持币地址", formatInt(token.holders), { note: "Blockscout 统计" }),
      statBox("链上总供应量", formatDecimal(token.totalSupply, 2), {
        note: token.symbol,
      }),
    ];
    $("#dlg-stats").innerHTML = stats.join("");

    const range = state.detailRange;
    const cutoff = Date.now() - (RANGE_MS[range] || DAY_MS);
    const allHistory = tokenHistory(token.id).filter((point) => isNum(point.p));
    const points = allHistory
      .filter((point) => point.t >= cutoff)
      .map((point) => ({ t: point.t, v: point.p }));
    for (const button of $$("#dlg-ranges [data-range]")) {
      const active = button.dataset.range === range;
      button.classList.toggle("active", active);
      button.setAttribute("aria-selected", active ? "true" : "false");
    }
    const rangeText = range === "1h" ? "1 小时" : range === "6h" ? "6 小时" : "24 小时";
    $("#dlg-chart-note").textContent =
      rangeText +
      " · 主池 Sync 成交价" +
      (points.length < 2 ? " · 所选区间内样本不足" : "");
    const chart = $("#dlg-chart");
    if (points.length < 2) {
      chart.dataset.sig = "";
      chart.innerHTML =
        '<div class="chart-empty">所选区间内历史样本不足，切换到更长时间范围试试。</div>';
    } else {
      drawLineChart(chart, points, {
        id: "detail-" + token.id + "-" + range,
        color: color,
        zeroBased: false,
        formatY: formatPriceAxis,
        formatValue: formatPrice,
        formatTime: formatClock,
        label: token.symbol,
        extraSig: "detail",
      });
    }

    const poolAddress = validAddress(token.poolAddress) ? token.poolAddress : null;
    const tokenAddress = validAddress(token.address) ? token.address : null;
    const quotePrice = isNum(token.quotePrice) ? token.quotePrice : null;
    const poolRows = [
      {
        label: "代币合约",
        html:
          (tokenAddress ? esc(shortAddress(tokenAddress, 10, 8)) : "—") +
          (tokenAddress ? copyButton(tokenAddress, "代币地址") : ""),
      },
      {
        label: "主池合约",
        html:
          (poolAddress ? esc(shortAddress(poolAddress, 10, 8)) : "—") +
          (poolAddress ? copyButton(poolAddress, "主池地址") : ""),
      },
      {
        label: "池子类型",
        html: esc((token.pool && token.pool.type) || "RocketSwap V2"),
      },
      {
        label: "报价资产",
        html: esc(
          (token.quote || "DAI") +
            (quotePrice !== null ? " · " + formatUsdReference(quotePrice) : ""),
        ),
      },
      {
        label: "代币精度",
        html: esc(isNum(token.decimals) ? token.decimals + " decimals" : "—"),
      },
      {
        label: "代币储备",
        html: esc(
          isNum(token.tokenReserve)
            ? formatDecimal(token.tokenReserve, 2) + " " + token.symbol
            : "—",
        ),
      },
      {
        label: "报价储备",
        html: esc(
          isNum(token.quoteReserve)
            ? formatDecimal(token.quoteReserve, 2) + " " + (token.quote || "DAI")
            : "—",
        ),
      },
      { label: "24h 交易笔数", html: esc(formatInt(token.trades24h)) },
      {
        label: "池子更新时间",
        html: esc(token.updatedAt ? formatClockSeconds(token.updatedAt) : "—"),
      },
    ];
    $("#dlg-pool").innerHTML = poolRows
      .map(
        (row) =>
          '<div class="pool-row"><span class="pool-label">' +
          esc(row.label) +
          '</span><span class="pool-value">' +
          row.html +
          "</span></div>",
      )
      .join("");

    const explorerLink = $("#dlg-explorer");
    const pairLink = $("#dlg-pair");
    if (explorerLink) {
      if (tokenAddress) {
        explorerLink.hidden = false;
        explorerLink.href = explorerUrl("/token/" + tokenAddress);
      } else {
        explorerLink.hidden = true;
      }
    }
    if (pairLink) {
      if (poolAddress) {
        pairLink.hidden = false;
        pairLink.href = explorerUrl("/address/" + poolAddress);
      } else {
        pairLink.hidden = true;
      }
    }
  }

  function openDialog(tokenId) {
    const token = (state.snapshot.tokens || []).find((item) => item.id === tokenId);
    if (!token) return;
    state.detailId = tokenId;
    state.detailRange = "24h";
    const dialog = $("#token-dialog");
    if (dialog && typeof dialog.showModal === "function" && !dialog.open) {
      dialog.showModal();
      document.documentElement.style.overflow = "hidden";
    }
    renderDialog();
  }

  function closeDialog() {
    const dialog = $("#token-dialog");
    if (dialog && dialog.open) dialog.close();
    state.detailId = null;
    document.documentElement.style.overflow = "";
  }

  // ---------------------------------------------------------------------------
  // SSE / 轮询
  // ---------------------------------------------------------------------------

  function handleSnapshotEvent(event) {
    if (state.paused) return;
    try {
      const data = JSON.parse(event.data);
      applySnapshot(data);
    } catch (error) {
      console.error("无法解析 snapshot 事件", error);
    }
  }

  function handleLiveEvent(event) {
    if (state.paused) return;
    try {
      const live = JSON.parse(event.data);
      applyLive(live);
    } catch (error) {
      console.error("无法解析 live 事件", error);
    }
  }

  function handleProgressEvent(event) {
    if (state.paused) return;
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
      updateLoaderUI();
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

  async function refreshSnapshot(showMessage) {
    try {
      const data = await fetchSnapshot();
      applySnapshot(data);
      if (showMessage) showToast("已刷新最新数据");
    } catch (error) {
      if (showMessage) showToast("刷新失败，正在重试…");
    }
  }

  async function initialLoad() {
    try {
      const data = await fetchSnapshot();
      applySnapshot(data);
      startLiveUpdates();
    } catch (error) {
      const loader = $("#loader");
      if (loader) loader.classList.remove("hidden");
      const label = $("#loader-label");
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

  // ---------------------------------------------------------------------------
  // 事件绑定
  // ---------------------------------------------------------------------------

  function togglePause() {
    state.paused = !state.paused;
    renderStatus();
    if (state.paused) {
      showToast("已暂停实时更新");
    } else {
      showToast("继续实时更新");
      refreshSnapshot(false);
    }
  }

  function bindEvents() {
    $("#pause-btn").addEventListener("click", togglePause);
    $("#refresh-btn").addEventListener("click", async () => {
      state.paused = false;
      renderStatus();
      await refreshSnapshot(true);
    });

    const chainTabs = $("#chain-tabs");
    if (chainTabs) {
      chainTabs.addEventListener("click", (event) => {
        const button = event.target.closest("[data-chain-tab]");
        if (!button) return;
        state.chainTab = button.dataset.chainTab;
        renderChainChart();
      });
    }

    for (const container of [$("#featured-tokens"), $("#token-grid")]) {
      if (!container) continue;
      container.addEventListener("click", (event) => {
        const card = event.target.closest("[data-token-id]");
        if (card) openDialog(card.dataset.tokenId);
      });
      container.addEventListener("keydown", (event) => {
        if (event.key !== "Enter" && event.key !== " ") return;
        const card = event.target.closest("[data-token-id]");
        if (!card) return;
        event.preventDefault();
        openDialog(card.dataset.tokenId);
      });
    }

    const dialog = $("#token-dialog");
    if (dialog) {
      $("#dlg-close").addEventListener("click", closeDialog);
      dialog.addEventListener("click", (event) => {
        if (event.target === dialog) closeDialog();
      });
      dialog.addEventListener("close", () => {
        state.detailId = null;
        document.documentElement.style.overflow = "";
      });
    }

    const ranges = $("#dlg-ranges");
    if (ranges) {
      ranges.addEventListener("click", (event) => {
        const button = event.target.closest("[data-range]");
        if (!button) return;
        state.detailRange = button.dataset.range;
        if (state.detailId) renderDialog();
      });
    }

    document.addEventListener("click", async (event) => {
      const button = event.target.closest("[data-copy]");
      if (!button) return;
      const value = button.dataset.copy;
      if (!value) return;
      try {
        await navigator.clipboard.writeText(value);
        showToast("已复制" + (button.dataset.label || ""));
      } catch {
        showToast("复制失败，请手动选择地址");
      }
    });

    window.addEventListener(
      "resize",
      debounce(() => {
        if (!state.snapshot) return;
        renderChainChart();
        renderDailyChart();
        if (state.detailId) renderDialog();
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
      if (!state.connected && !state.paused) {
        refreshSnapshot(false);
      }
    }, POLL_INTERVAL_MS);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }
})();
