import { readJsonFile, writeJsonAtomic } from './store.js';

export const RANKINGS_VERSION = 1;
export const RANKING_ORDER = Object.freeze([
  'tvl',
  'stablecoins',
  'dex24h',
  'dex7d',
  'fees24h',
  'protocols',
]);

const SOURCE = 'DeFiLlama';
const API = 'https://api.llama.fi';
const STABLECOINS_API = 'https://stablecoins.llama.fi';
const TOP_COUNT = 20;
const ANUBIS = 'Anubis';

const METRIC_DEFS = {
  tvl: {
    key: 'tvl',
    label: 'TVL',
    title: '总锁仓量（TVL）',
    description: 'DeFiLlama 收录的全部链上 DeFi 协议锁仓价值合计。',
    unit: 'usd',
    link: 'https://defillama.com/chains',
    sourceLabel: 'DeFiLlama Chains TVL',
  },
  stablecoins: {
    key: 'stablecoins',
    label: '稳定币',
    title: '稳定币市值',
    description: '该公链上流通的稳定币总市值（按 peggedUSD 计价）。',
    unit: 'usd',
    link: 'https://defillama.com/stablecoins',
    sourceLabel: 'DeFiLlama Stablecoins',
  },
  dex24h: {
    key: 'dex24h',
    label: 'DEX 24h',
    title: '24 小时 DEX 成交额',
    description: '过去 24 小时该公链上 DEX 的成交额合计。',
    unit: 'usd',
    link: 'https://defillama.com/dexs',
    sourceLabel: 'DeFiLlama DEXs',
  },
  dex7d: {
    key: 'dex7d',
    label: 'DEX 7d',
    title: '7 日 DEX 成交额',
    description: '过去 7 日该公链上 DEX 的成交额合计。',
    unit: 'usd',
    link: 'https://defillama.com/dexs',
    sourceLabel: 'DeFiLlama DEXs',
  },
  fees24h: {
    key: 'fees24h',
    label: '费用 24h',
    title: '24 小时费用（Fees）',
    description: 'DeFiLlama Fees 口径下，过去 24 小时该公链产生的费用合计。',
    unit: 'usd',
    link: 'https://defillama.com/fees',
    sourceLabel: 'DeFiLlama Fees',
  },
  protocols: {
    key: 'protocols',
    label: '协议数',
    title: 'DeFi 协议收录数',
    description: 'DeFiLlama 已收录、且 chains 中包含该公链的协议条目数（不论 TVL 大小）。',
    unit: 'count',
    link: 'https://defillama.com/protocols',
    sourceLabel: 'DeFiLlama Protocols',
  },
};

function positiveNumber(value) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Clean, sort and number a list of { name, value } entries.
 * Only positive finite values are ranked; ties are resolved by name for a stable order.
 */
export function rankEntries(entries) {
  const seen = new Map();
  for (const entry of Array.isArray(entries) ? entries : []) {
    if (!entry || typeof entry.name !== 'string' || !positiveNumber(entry.value)) continue;
    const previous = seen.get(entry.name);
    if (!previous || entry.value > previous) seen.set(entry.name, entry.value);
  }
  return [...seen.entries()]
    .map(([name, value]) => ({ name, value }))
    .sort((a, b) => b.value - a.value || a.name.localeCompare(b.name, 'en'))
    .map((entry, index) => ({ ...entry, rank: index + 1 }));
}

export function buildMetric(key, entries, trackedCount, generatedAt, topCount = TOP_COUNT) {
  const def = METRIC_DEFS[key];
  if (!def) throw new Error(`Unknown ranking metric: ${key}`);
  const ranked = rankEntries(entries);
  const index = ranked.findIndex((entry) => entry.name === ANUBIS);
  if (index < 0) throw new Error(`Ranking metric ${key} has no Anubis entry`);
  const current = ranked[index];
  const previous = index > 0 ? ranked[index - 1] : null;
  const next = index + 1 < ranked.length ? ranked[index + 1] : null;
  const top10Entry = ranked.length >= 10 ? ranked[9] : null;
  const tiedCount = ranked.filter((entry) => entry.value === current.value).length;
  return {
    ...def,
    generatedAt,
    rankedCount: ranked.length,
    trackedCount: Number.isFinite(trackedCount) ? trackedCount : ranked.length,
    anubis: {
      rank: current.rank,
      value: current.value,
      percentile: Math.round((current.rank / ranked.length) * 1000) / 10,
      tiedCount,
      previous: previous
        ? { rank: previous.rank, name: previous.name, value: previous.value }
        : null,
      next: next ? { rank: next.rank, name: next.name, value: next.value } : null,
      top10: top10Entry
        ? { rank: 10, name: top10Entry.name, value: top10Entry.value }
        : null,
    },
    top: ranked.slice(0, topCount).map(({ rank, name, value }) => ({ rank, name, value })),
  };
}

async function fetchJson(fetchImpl, url, timeoutMs) {
  const response = await fetchImpl(url, {
    headers: { accept: 'application/json', 'user-agent': 'AnubisLive/1.0 ranking' },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) {
    const error = new Error(`HTTP ${response.status} ${url}`);
    error.status = response.status;
    const retryAfter = Number(response.headers.get("retry-after"));
    if (Number.isFinite(retryAfter) && retryAfter > 0) {
      error.retryAfterMs = Math.min(retryAfter * 1000, 15000);
    }
    throw error;
  }
  return response.json();
}

async function fetchChainTotals(
  kind,
  names,
  { fetchImpl, concurrency, timeoutMs, attempts, retryBaseMs, logger },
) {
  const results = new Map();
  const failures = [];
  let cursor = 0;
  let done = 0;
  async function worker() {
    while (true) {
      const index = cursor++;
      if (index >= names.length) break;
      const name = names[index];
      const url =
        `${API}/overview/${kind}/${encodeURIComponent(name)}` +
        '?excludeTotalDataChart=true&excludeTotalDataChartBreakdown=true';
      let lastError = null;
      for (let attempt = 0; attempt < attempts; attempt += 1) {
        try {
          const data = await fetchJson(fetchImpl, url, timeoutMs);
          results.set(name, {
            total24h: positiveNumber(data.total24h) ? data.total24h : 0,
            total7d: positiveNumber(data.total7d) ? data.total7d : 0,
            total30d: positiveNumber(data.total30d) ? data.total30d : 0,
          });
          lastError = null;
          break;
        } catch (error) {
          lastError = error;
          if (attempt < attempts - 1) {
            const exponential = Math.min(8000, retryBaseMs * 2 ** attempt);
            const jitter = Math.floor(Math.random() * 300);
            await sleep(Math.max(lastError.retryAfterMs || 0, exponential + jitter));
          }
        }
      }
      if (lastError) failures.push({ name, error: lastError.message });
      done += 1;
      if (done % 75 === 0 && logger) {
        logger.log(`[rankings] ${kind}: ${done}/${names.length}`);
      }
    }
  }
  await Promise.all(Array.from({ length: concurrency }, () => worker()));
  if (failures.length) {
    const error = new Error(
      `${kind} chain totals incomplete: ${failures.length} failed (${failures
        .slice(0, 3)
        .map((item) => item.name)
        .join(', ')})`,
    );
    error.failures = failures;
    throw error;
  }
  return { results, names };
}

function totalsMetricEntries(results, field) {
  return [...results.entries()].map(([name, totals]) => ({ name, value: totals[field] }));
}

/**
 * Fetch everything needed for the public-chain ranking from DeFiLlama's free API.
 * Chain-level volume and fee totals are fetched per chain so the ranking uses
 * DeFiLlama's official chain totals rather than summing protocol breakdowns
 * (which can double-count parent/child protocols).
 */
export async function fetchRankingsData({
  fetchImpl = globalThis.fetch,
  concurrency = 6,
  timeoutMs = 25000,
  attempts = 5,
  retryBaseMs = 800,
  topCount = TOP_COUNT,
  logger = console,
} = {}) {
  if (typeof fetchImpl !== 'function') throw new Error('fetch is unavailable');
  const started = Date.now();
  logger?.log?.('[rankings] fetching DeFiLlama chain datasets…');

  const [tvlRaw, stableRaw, protocolsRaw, dexsOverview, feesOverview] = await Promise.all([
    fetchJson(fetchImpl, `${API}/v2/chains`, timeoutMs),
    fetchJson(fetchImpl, `${STABLECOINS_API}/stablecoinchains`, timeoutMs),
    fetchJson(fetchImpl, `${API}/protocols`, Math.max(timeoutMs, 60000)),
    fetchJson(
      fetchImpl,
      `${API}/overview/dexs?excludeTotalDataChart=true&excludeTotalDataChartBreakdown=true`,
      Math.max(timeoutMs, 40000),
    ),
    fetchJson(
      fetchImpl,
      `${API}/overview/fees?excludeTotalDataChart=true&excludeTotalDataChartBreakdown=true`,
      Math.max(timeoutMs, 40000),
    ),
  ]);

  const dexNames = Array.isArray(dexsOverview.allChains) ? dexsOverview.allChains : [];
  const feeNames = Array.isArray(feesOverview.allChains) ? feesOverview.allChains : [];
  if (!dexNames.length || !feeNames.length) {
    throw new Error('DeFiLlama overview did not return a chain list');
  }

  const dexTotals = await fetchChainTotals('dexs', dexNames, {
    fetchImpl,
    concurrency,
    timeoutMs,
    attempts,
    retryBaseMs,
    logger,
  });
  const feeTotals = await fetchChainTotals('fees', feeNames, {
    fetchImpl,
    concurrency,
    timeoutMs,
    attempts,
    retryBaseMs,
    logger,
  });

  const tvlEntries = Array.isArray(tvlRaw)
    ? tvlRaw.map((chain) => ({ name: chain.name, value: chain.tvl }))
    : [];
  const stableEntries = Array.isArray(stableRaw)
    ? stableRaw.map((chain) => ({
        name: chain.name,
        value: chain.totalCirculatingUSD && chain.totalCirculatingUSD.peggedUSD,
      }))
    : [];
  const protocolCounts = new Map();
  for (const protocol of Array.isArray(protocolsRaw) ? protocolsRaw : []) {
    for (const chain of new Set(Array.isArray(protocol.chains) ? protocol.chains : [])) {
      protocolCounts.set(chain, (protocolCounts.get(chain) || 0) + 1);
    }
  }
  const protocolEntries = [...protocolCounts.entries()].map(([name, value]) => ({ name, value }));

  const generatedAt = new Date().toISOString();
  const rawMetrics = {
    tvl: [tvlEntries, Array.isArray(tvlRaw) ? tvlRaw.length : 0],
    stablecoins: [stableEntries, Array.isArray(stableRaw) ? stableRaw.length : 0],
    dex24h: [totalsMetricEntries(dexTotals.results, 'total24h'), dexTotals.names.length],
    dex7d: [totalsMetricEntries(dexTotals.results, 'total7d'), dexTotals.names.length],
    fees24h: [totalsMetricEntries(feeTotals.results, 'total24h'), feeTotals.names.length],
    protocols: [protocolEntries, protocolCounts.size],
  };
  const metrics = {};
  for (const key of RANKING_ORDER) {
    const [entries, trackedCount] = rawMetrics[key];
    metrics[key] = buildMetric(key, entries, trackedCount, generatedAt, topCount);
  }

  const data = {
    version: RANKINGS_VERSION,
    source: SOURCE,
    generatedAt,
    durationMs: Date.now() - started,
    order: [...RANKING_ORDER],
    metrics,
  };
  logger?.log?.(
    `[rankings] ready: TVL #${metrics.tvl.anubis.rank}/${metrics.tvl.rankedCount}, ` +
      `DEX24h #${metrics.dex24h.anubis.rank}/${metrics.dex24h.rankedCount}, ` +
      `Fees24h #${metrics.fees24h.anubis.rank}/${metrics.fees24h.rankedCount}`,
  );
  return data;
}

export class RankingService {
  constructor({
    cacheFile,
    logger = console,
    fetchImpl = globalThis.fetch,
    refreshMs = 30 * 60 * 1000,
    maxCacheAgeMs = 45 * 60 * 1000,
    concurrency = 6,
    timeoutMs = 25000,
    attempts = 5,
    retryBaseMs = 800,
  }) {
    this.cacheFile = cacheFile;
    this.logger = logger;
    this.fetchImpl = fetchImpl;
    this.refreshMs = refreshMs;
    this.maxCacheAgeMs = maxCacheAgeMs;
    this.concurrency = concurrency;
    this.timeoutMs = timeoutMs;
    this.attempts = attempts;
    this.retryBaseMs = retryBaseMs;
    this.data = null;
    this.generatedAtMs = 0;
    this.refreshing = null;
    this.lastError = null;
    this.timer = null;
  }

  async loadCache() {
    try {
      const cached = await readJsonFile(this.cacheFile);
      if (
        !cached ||
        cached.version !== RANKINGS_VERSION ||
        !cached.metrics ||
        !Array.isArray(cached.order) ||
        !RANKING_ORDER.every((key) => cached.metrics[key])
      ) {
        return false;
      }
      this.data = cached;
      this.generatedAtMs = Date.parse(cached.generatedAt) || 0;
      return true;
    } catch (error) {
      this.logger?.warn?.(`[rankings] 无法读取缓存：${error.message}`);
      return false;
    }
  }

  isStale() {
    if (!this.data) return true;
    return Date.now() - this.generatedAtMs > this.maxCacheAgeMs;
  }

  start() {
    void this.loadCache().then(() => {
      if (this.isStale()) {
        this.refresh().catch((error) => {
          this.logger?.error?.(`[rankings] 首次更新失败：${error.message}`);
        });
      }
      if (!this.timer) {
        this.timer = setInterval(() => {
          this.refresh().catch((error) => {
            this.logger?.error?.(`[rankings] 定时更新失败：${error.message}`);
          });
        }, this.refreshMs);
        this.timer.unref?.();
      }
    });
  }

  refresh() {
    if (this.refreshing) return this.refreshing;
    this.refreshing = (async () => {
      try {
        const data = await fetchRankingsData({
          fetchImpl: this.fetchImpl,
          concurrency: this.concurrency,
          timeoutMs: this.timeoutMs,
          attempts: this.attempts,
          retryBaseMs: this.retryBaseMs,
          logger: this.logger,
        });
        this.data = data;
        this.generatedAtMs = Date.parse(data.generatedAt) || Date.now();
        this.lastError = null;
        if (this.cacheFile) {
          try {
            await writeJsonAtomic(this.cacheFile, data);
          } catch (error) {
            this.logger?.warn?.(`[rankings] 无法写入缓存：${error.message}`);
          }
        }
        return data;
      } catch (error) {
        this.lastError = error.message;
        throw error;
      } finally {
        this.refreshing = null;
      }
    })();
    return this.refreshing;
  }

  getPayload() {
    if (!this.data) {
      return {
        ready: false,
        loading: Boolean(this.refreshing),
        error: this.lastError,
        source: SOURCE,
        order: [...RANKING_ORDER],
        metrics: {},
      };
    }
    return {
      ...this.data,
      ready: true,
      refreshing: Boolean(this.refreshing),
      stale: this.isStale(),
      error: this.lastError,
    };
  }

  getHealth() {
    return {
      ready: Boolean(this.data),
      refreshing: Boolean(this.refreshing),
      generatedAt: this.data?.generatedAt || null,
      stale: this.data ? this.isStale() : null,
      error: this.lastError,
    };
  }

  stop() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }
}
