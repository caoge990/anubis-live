const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function fetchJson(url, timeoutMs, attempts = 2) {
  let lastError = null;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      const response = await fetch(url, {
        headers: {
          accept: 'application/json',
          'user-agent': 'AnubisLive/1.0 (+local read-only dashboard)',
        },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      const text = await response.text();
      try {
        return JSON.parse(text);
      } catch {
        throw new Error('返回内容不是有效 JSON');
      }
    } catch (error) {
      lastError = error;
      if (attempt < attempts) await sleep(350 * attempt);
    }
  }
  throw new Error(`请求失败：${lastError?.message || '未知错误'}`);
}

/**
 * Anubis 链 Blockscout API 客户端。
 * anubisscan.io 前端不开放 /api/v2，公开的 Blockscout API 位于 browser.anubispace.org。
 */
export class ExplorerClient {
  constructor(baseUrl, { timeoutMs = 20000 } = {}) {
    this.baseUrl = baseUrl.replace(/\/+$/, '');
    this.timeoutMs = timeoutMs;
  }

  async get(path, options = {}) {
    const timeoutMs = options.timeoutMs || this.timeoutMs;
    const url = `${this.baseUrl}${path.startsWith('/') ? path : `/${path}`}`;
    return fetchJson(url, timeoutMs, options.attempts || 2);
  }

  async stats() {
    return this.get('/stats');
  }

  async token(address) {
    return this.get(`/tokens/${address}`);
  }

  async latestTransactions() {
    return this.get('/main-page/transactions', { timeoutMs: Math.min(this.timeoutMs, 15000) });
  }

  async dailyTransactions() {
    const result = await this.get('/stats/charts/transactions');
    const rows = Array.isArray(result?.chart_data) ? result.chart_data : [];
    return rows
      .filter((row) => row && typeof row.date === 'string')
      .map((row) => ({
        date: row.date,
        count: Number(row.transactions_count) || 0,
      }))
      .sort((a, b) => a.date.localeCompare(b.date));
  }
}

/**
 * DeFiLlama 的 RocketSwap Anubis TVL（V2 + V3，父协议）。
 */
export async function fetchRocketSwapTvl(url, { timeoutMs = 20000 } = {}) {
  const json = await fetchJson(url, timeoutMs, 1);
  const value =
    json?.currentChainTvls?.Anubis ??
    json?.chainTvls?.Anubis?.tvl?.[json.chainTvls.Anubis.tvl.length - 1]
      ?.totalLiquidityUSD ??
    null;
  if (!Number.isFinite(Number(value))) {
    throw new Error('TVL 返回格式异常');
  }
  return Number(value);
}
