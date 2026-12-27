import { EventEmitter } from 'node:events';
import crypto from 'node:crypto';
import { RpcClient } from './rpc.js';
import { ExplorerClient, fetchRocketSwapTvl } from './explorer.js';
import { readJsonFile, writeJsonAtomic } from './store.js';
import {
  DAY_MS,
  HISTORY_STEP_MS,
  SELECTOR,
  TOPIC_SWAP,
  TOPIC_SYNC,
  appendHistoryPoint,
  computePoolValues,
  decodeAddressResult,
  decodeReservesResult,
  decodeSwapData,
  decodeSyncData,
  decodeUintResult,
  priceStats,
  pruneHistory,
  roundNumber,
  toUnits,
} from './metrics.js';

const MINUTE_MS = 60 * 1000;
const HISTORY_BUCKETS = Math.floor(DAY_MS / HISTORY_STEP_MS);
const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;
const CACHE_VERSION = 1;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function isAddress(value) {
  return typeof value === 'string' && ADDRESS_RE.test(value);
}

function finiteNumber(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function safeBigIntToNumber(value) {
  try {
    if (value === null || value === undefined || value === '') return null;
    const number = Number(BigInt(value));
    return Number.isFinite(number) ? number : null;
  } catch {
    return null;
  }
}

function mergeHistories(existing, added) {
  const map = new Map();
  for (const point of existing) map.set(point.t, point);
  for (const point of added) map.set(point.t, point);
  return [...map.values()].sort((a, b) => a.t - b.t);
}

/**
 * 负责：
 *  - 轮询 Anubis RPC（主池储备、区块、Swap/Sync 日志）
 *  - 轮询 Blockscout API（统计、交易、代币元数据）
 *  - 计算 6 个代币主池的价格、24h 成交额、流动性、历史曲线
 *  - 维护 24h 滚动缓存并通过事件广播给 HTTP/SSE 层
 */
export class Collector extends EventEmitter {
  constructor({ config, logger = console, cacheFile = null }) {
    super();
    this.config = config;
    this.poll = config.poll || {};
    this.logger = logger;
    this.cacheFile = cacheFile;
    this.explorerBase = String(config.chain.explorer || 'https://anubisscan.io').replace(
      /\/+$/,
      '',
    );

    this.rpc = new RpcClient(config.chain.rpcUrls, {
      timeoutMs: this.poll.httpTimeoutMs || 20000,
      logger,
    });
    this.explorer = new ExplorerClient(config.chain.blockscoutApi, {
      timeoutMs: this.poll.httpTimeoutMs || 20000,
    });

    this.quotes = {};
    for (const [key, value] of Object.entries(config.quotes || {})) {
      if (!isAddress(value.address)) {
        throw new Error(`报价资产 ${key} 地址无效`);
      }
      this.quotes[key] = {
        key,
        address: value.address.toLowerCase(),
        decimals: Number(value.decimals),
        price: 1,
      };
    }

    const seenIds = new Set();
    this.poolList = (config.tokens || []).map((definition) => {
      if (seenIds.has(definition.id)) throw new Error(`代币 id 重复：${definition.id}`);
      seenIds.add(definition.id);
      if (!isAddress(definition.address)) {
        throw new Error(`代币 ${definition.id} 地址无效`);
      }
      if (!isAddress(definition.pool?.address)) {
        throw new Error(`代币 ${definition.id} 的主池地址无效`);
      }
      const quote = this.quotes[definition.pool.quote];
      if (!quote) throw new Error(`代币 ${definition.id} 使用了未知报价资产`);

      return {
        id: definition.id,
        symbol: definition.symbol,
        name: definition.name,
        color: definition.color,
        tokenAddress: definition.address.toLowerCase(),
        configDecimals: Number(definition.decimals),
        tokenDecimals: Number(definition.decimals),
        tokenTotalSupply: null,
        poolAddress: definition.pool.address.toLowerCase(),
        quoteKey: definition.pool.quote,
        quoteAddress: quote.address,
        quoteDecimals: quote.decimals,
        token0: null,
        token1: null,
        tokenIs0: null,
        quoteIs0: null,
        reserves: null,
        currentPrice: null,
        buckets: new Map(),
        volumeReady: false,
        lastScannedBlock: null,
        priceBuckets: null,
      };
    });
    this.pools = new Map(this.poolList.map((pool) => [pool.id, pool]));
    if (this.poolList.length === 0) throw new Error('配置中至少需要一个代币');

    this.chain = {
      chainId: Number(config.chain.id),
      name: config.chain.name,
      nativeSymbol: config.chain.nativeSymbol,
      blockHeight: null,
      tps: null,
      liveBlockTimeMs: null,
      averageBlockTimeMs: null,
      gasPrice: { slow: null, average: null, fast: null },
      networkUtilization: null,
      gasUtilization: null,
      totalTransactions: null,
      transactionsToday: null,
      totalAddresses: null,
      totalBlocks: null,
      gasUsedToday: null,
      daiPrice: null,
      rocketSwapTvl: null,
      latestBlockTimestamp: null,
      updatedAt: null,
    };
    this.chainHistory = [];
    this.dailyTx = [];
    this.blocks = [];
    this.txs = [];
    this.tokens = [];
    this.tokenHistories = new Map();
    this._cachedTokens = new Map();
    this._metaDaiPrice = null;

    this.hasData = false;
    this.ready = false;
    this.warming = true;
    this.error = null;
    this.progress = { percent: 0, label: '启动中' };
    this.startedAt = Date.now();
    this._started = false;
    this._stopping = false;
    this._timers = [];
    this._busy = {
      fast: false,
      slow: false,
      meta: false,
      daily: false,
      tvl: false,
      cache: false,
    };
    this.lastChainPush = 0;
    this.lastTokenPush = 0;
    this._latestBlockNum = null;
    this._latestBlockTs = null;
    this._latestWindow = null;
    this._secPerBlock = 1;
    this._resumeAllowed = false;
    this._cacheSavedAt = 0;

    this.health = {
      rpc: { ok: false, lastOk: null, lastError: null },
      explorer: { ok: false, lastOk: null, lastError: null },
      rpcLogs: { ok: false, lastOk: null, lastError: null },
      llama: { ok: false, lastOk: null, lastError: null },
    };

    this.signature = crypto
      .createHash('sha1')
      .update(
        JSON.stringify({
          tokens: config.tokens.map((item) => ({
            id: item.id,
            address: item.address.toLowerCase(),
            pool: item.pool.address.toLowerCase(),
            quote: item.pool.quote,
          })),
          quotes: Object.fromEntries(
            Object.entries(this.quotes).map(([key, value]) => [
              key,
              value.address,
            ]),
          ),
        }),
      )
      .digest('hex')
      .slice(0, 16);
  }

  /**
   * 立即返回。缓存先加载，随后后台预热，预热完成后启动定时器。
   */
  async start() {
    this._stopping = false;
    await this._loadCache();
    this._warmupLoop();
  }

  async stop() {
    this._stopping = true;
    for (const timer of this._timers) clearInterval(timer);
    this._timers = [];
    await this._saveCache(true);
  }

  _markHealth(key, ok, error) {
    if (!this.health[key]) {
      this.health[key] = { ok: false, lastOk: null, lastError: null };
    }
    const target = this.health[key];
    if (ok) {
      target.ok = true;
      target.lastOk = new Date().toISOString();
      target.lastError = null;
    } else {
      target.ok = false;
      target.lastError = error?.message || String(error || 'unknown error');
    }
  }

  _setProgress(percent, label) {
    this.progress = {
      percent: Math.max(0, Math.min(100, Math.round(percent))),
      label,
    };
    this.emit('progress', this.progress);
  }

  getSnapshot() {
    const base = this._livePayload();
    base.chain = {
      ...base.chain,
      history: this.chainHistory,
      dailyTx: this.dailyTx,
    };
    base.tokens = this.tokens.map((token) => ({
      ...token,
      history: this.tokenHistories.get(token.id) || [],
    }));
    return base;
  }

  getLive() {
    return this._livePayload();
  }

  _livePayload({ tokenSamples = null, chainSample = null } = {}) {
    const chain = { ...this.chain, blocks: this.blocks, txs: this.txs };
    if (chainSample) chain.point = chainSample;
    return {
      serverTime: new Date().toISOString(),
      status: this._status(),
      hasData: this.hasData,
      ready: this.ready,
      warming: this.warming,
      error: this.error,
      progress: this.progress,
      health: this.health,
      chain,
      tokens: this.tokens.map((token) => {
        const item = { ...token };
        const sample = tokenSamples?.get(token.id);
        if (sample) item.point = sample;
        return item;
      }),
      totals: this._totals(),
      meta: this._meta(),
      sources: this._sources(),
    };
  }

  _status() {
    if (!this.hasData) return 'connecting';
    if (!this.ready) return 'syncing';
    if (this.health.rpc.ok && this.health.rpcLogs.ok && this.health.explorer.ok) {
      return 'ok';
    }
    return 'degraded';
  }

  _meta() {
    return {
      chainName: this.chain.name,
      chainId: this.chain.chainId,
      nativeSymbol: this.chain.nativeSymbol,
      explorer: this.explorerBase,
      quotes: Object.values(this.quotes).map((quote) => ({
        key: quote.key,
        address: quote.address,
        decimals: quote.decimals,
        price: quote.price,
      })),
      serverStartedAt: new Date(this.startedAt).toISOString(),
    };
  }

  _sources() {
    return [
      {
        id: 'rpc',
        name: 'Anubis RPC（主池储备 / 区块 / Swap-Sync 事件）',
        url: this.config.chain.rpcUrls?.[0] || '',
      },
      {
        id: 'explorer',
        name: 'AnubisScan（Blockscout API：统计 / 交易 / 持币地址）',
        url: this.config.chain.blockscoutApi,
      },
      {
        id: 'llama',
        name: 'DeFiLlama（RocketSwap TVL）',
        url: this.config.chain.tvlApi,
      },
    ];
  }

  _totals() {
    let liquidity = 0;
    let volume24h = 0;
    let trades24h = 0;
    let readyCount = 0;
    for (const token of this.tokens) {
      liquidity += Number.isFinite(token.liquidity) ? token.liquidity : 0;
      volume24h += Number.isFinite(token.volume24h) ? token.volume24h : 0;
      trades24h += Number.isFinite(token.trades24h) ? token.trades24h : 0;
      if (token.volume24h !== null) readyCount += 1;
    }
    return {
      liquidity: roundNumber(liquidity, 2),
      volume24h: readyCount > 0 ? roundNumber(volume24h, 2) : null,
      trades24h: readyCount > 0 ? trades24h : null,
      tokensReady: readyCount,
    };
  }

  // ---------------------------------------------------------------------------
  // 缓存
  // ---------------------------------------------------------------------------

  async _loadCache() {
    if (!this.cacheFile) return;
    try {
      const cache = await readJsonFile(this.cacheFile);
      if (
        !cache ||
        cache.version !== CACHE_VERSION ||
        cache.signature !== this.signature ||
        !cache.snapshot
      ) {
        return;
      }
      this._applyCachedSnapshot(cache.snapshot);
      this._applyCachedPoolState(cache.pools);
      const savedAt = Date.parse(cache.savedAt || "");
      this._cacheSavedAt = Number.isFinite(savedAt) ? savedAt : 0;
      const maxAge = this.poll.resumeMaxAgeMs || 6 * 60 * 60 * 1000;
      const fresh = this._cacheSavedAt > 0 && Date.now() - this._cacheSavedAt <= maxAge;
      const allPoolsRestored = this.poolList.every(
        (pool) =>
          pool.volumeReady &&
          Number.isFinite(pool.lastScannedBlock) &&
          (this.tokenHistories.get(pool.id) || []).length > 1,
      );
      this._resumeAllowed = fresh && allPoolsRestored;
      this.logger.info?.(
        `[cache] 已载入上次快照（${cache.savedAt || "未知时间"}）` +
          (this._resumeAllowed ? "，可增量续接" : "，将重新回填 24h 历史"),
      );
    } catch (error) {
      this.logger.warn?.(`[cache] 读取失败，忽略缓存：${error.message}`);
    }
  }

  _applyCachedSnapshot(snapshot) {
    const sourceChain = snapshot.chain || {};
    const { history, dailyTx, blocks, txs, point, ...chainFields } = sourceChain;
    this.chain = { ...this.chain, ...chainFields };
    this.blocks = Array.isArray(blocks) ? blocks : [];
    this.txs = Array.isArray(txs) ? txs : [];
    this.dailyTx = Array.isArray(dailyTx) ? dailyTx : [];
    const now = Date.now();
    this.chainHistory = pruneHistory(
      (Array.isArray(history) ? history : []).sort((a, b) => a.t - b.t),
      now - DAY_MS,
    );

    this.tokens = [];
    this.tokenHistories = new Map();
    this._cachedTokens = new Map();
    for (const raw of Array.isArray(snapshot.tokens) ? snapshot.tokens : []) {
      if (!raw || typeof raw.id !== 'string') continue;
      const { history: tokenHistory, point: ignoredPoint, ...token } = raw;
      this.tokens.push(token);
      this._cachedTokens.set(token.id, token);
      this.tokenHistories.set(
        token.id,
        pruneHistory(
          (Array.isArray(tokenHistory) ? tokenHistory : []).sort((a, b) => a.t - b.t),
          now - DAY_MS,
        ),
      );
    }
    this.hasData = true;
    this.ready = false;
    this.warming = true;
    this.error = null;
    this.progress = { percent: 2, label: '已载入缓存，正在连接链上数据…' };
  }

  _applyCachedPoolState(pools) {
    if (!pools || typeof pools !== "object") return;
    for (const pool of this.poolList) {
      const saved = pools[pool.id];
      if (!saved || typeof saved !== "object") continue;
      const buckets = new Map();
      let valid = Array.isArray(saved.buckets);
      if (valid) {
        for (const entry of saved.buckets) {
          if (
            !Array.isArray(entry) ||
            entry.length < 3 ||
            !Number.isFinite(Number(entry[0]))
          ) {
            valid = false;
            break;
          }
          try {
            const quoteRaw = BigInt(entry[1]);
            const trades = Number(entry[2]);
            if (!Number.isFinite(trades) || trades < 0) throw new Error("bad trades");
            buckets.set(Number(entry[0]), { quoteRaw, trades });
          } catch {
            valid = false;
            break;
          }
        }
      }
      if (!valid) continue;
      pool.buckets = buckets;
      pool.volumeReady = Boolean(saved.volumeReady);
      pool.lastScannedBlock = Number.isInteger(saved.lastScannedBlock)
        ? saved.lastScannedBlock
        : null;
      pool.priceBuckets = null;
    }
  }

  async _saveCache(force = false) {
    if (!this.cacheFile || this._busy.cache) return;
    if (!force && !this.hasData) return;
    this._busy.cache = true;
    try {
      await writeJsonAtomic(this.cacheFile, {
        version: CACHE_VERSION,
        signature: this.signature,
        savedAt: new Date().toISOString(),
        snapshot: this.getSnapshot(),
        pools: Object.fromEntries(
          this.poolList.map((pool) => [
            pool.id,
            {
              lastScannedBlock: pool.lastScannedBlock,
              volumeReady: pool.volumeReady,
              buckets: [...pool.buckets.entries()]
                .sort((a, b) => a[0] - b[0])
                .map(([minute, bucket]) => [
                  minute,
                  bucket.quoteRaw.toString(),
                  bucket.trades,
                ]),
            },
          ]),
        ),
      });
    } catch (error) {
      this.logger.warn?.(`[cache] 写入失败：${error.message}`);
    } finally {
      this._busy.cache = false;
    }
  }

  // ---------------------------------------------------------------------------
  // 预热与回填
  // ---------------------------------------------------------------------------

  async _warmupLoop() {
    while (!this._started && !this._stopping) {
      try {
        await this._warmup();
        if (this._stopping) return;
        this._started = true;
        this._startTimers();
        this.logger.info?.(
          `[ready] Anubis 实时数据已就绪：${this.poolList.length} 个主池，RPC 当前节点 ${this.rpc.urls[this.rpc.active]}`,
        );
        setTimeout(() => {
          this._runFast().catch((error) => this.logger.error?.(error));
        }, 1200).unref?.();
      } catch (error) {
        this.error = error.message;
        this._markHealth('rpc', false, error);
        this.logger.error?.(`[warmup] ${error.message}`);
        this._setProgress(
          Math.max(this.progress?.percent || 0, 2),
          '数据源暂不可用，15 秒后自动重试…',
        );
        this.emit('snapshot', this.getSnapshot());
        await sleep(15000);
      }
    }
  }

  async _warmup() {
    this.error = null;
    this._setProgress(2, '连接 Anubis RPC');
    const [latestHex, chainIdHex] = await Promise.all([
      this.rpc.request('eth_blockNumber', []),
      this.rpc.request('eth_chainId', []),
    ]);
    let latestNumber = Number.parseInt(latestHex, 16);
    const chainId = Number.parseInt(chainIdHex, 16);
    if (chainId !== Number(this.config.chain.id)) {
      this.logger.warn?.(
        `[warmup] RPC chainId=${chainId} 与配置 ${this.config.chain.id} 不一致`,
      );
    }
    this.chain.chainId = chainId;
    this._markHealth('rpc', true);

    const statsPromise = this.explorer.stats();
    const metaPromise = this._fetchAllTokenMeta();
    const txsPromise = this.explorer.latestTransactions();
    const dailyPromise = this.explorer.dailyTransactions();
    const tvlPromise = fetchRocketSwapTvl(this.config.chain.tvlApi, {
      timeoutMs: this.poll.httpTimeoutMs || 20000,
    });
    const explorerResults = Promise.allSettled([
      statsPromise,
      metaPromise,
      txsPromise,
      dailyPromise,
      tvlPromise,
    ]);

    this._setProgress(6, '读取主池方向、代币精度与总供应量');
    await this._initPoolsOnChain();

    this._setProgress(12, '读取最新区块与网络 TPS');
    const blockStart = Math.max(0, latestNumber - 119);
    const blockCalls = [];
    for (let number = blockStart; number <= latestNumber; number += 1) {
      blockCalls.push({
        method: 'eth_getBlockByNumber',
        params: ['0x' + number.toString(16), false],
      });
    }
    const blockResults = await this.rpc.batch(blockCalls, {
      timeoutMs: this.poll.httpTimeoutMs || 20000,
    });
    const blocks = blockResults.filter(Boolean);
    if (!blocks.length) throw new Error('无法读取最新区块');
    const maxFetched = Math.max(...blocks.map((b) => Number.parseInt(b.number, 16)));
    if (Number.isFinite(maxFetched)) latestNumber = maxFetched;
    this._handleBlocks(blocks, { seedHistory: true });

    const [statsResult, metaResult, txsResult, dailyResult, tvlResult] =
      await explorerResults;
    let explorerOk = false;
    if (statsResult.status === 'fulfilled') {
      this._applyStats(statsResult.value);
      explorerOk = true;
    } else {
      this.logger.warn?.(`[warmup] 浏览器统计失败：${statsResult.reason?.message}`);
    }
    if (metaResult.status === 'fulfilled') {
      this._applyMetaMap(metaResult.value);
      explorerOk = explorerOk || metaResult.value.items.size > 0;
    } else {
      this.logger.warn?.(`[warmup] 代币元数据失败：${metaResult.reason?.message}`);
    }
    if (txsResult.status === 'fulfilled') {
      this._applyTxs(txsResult.value);
      explorerOk = true;
    } else {
      this.logger.warn?.(`[warmup] 最新交易失败：${txsResult.reason?.message}`);
    }
    if (dailyResult.status === 'fulfilled') {
      this._applyDailyTx(dailyResult.value);
      explorerOk = true;
    } else {
      this.logger.warn?.(`[warmup] 每日交易图失败：${dailyResult.reason?.message}`);
    }
    if (tvlResult.status === 'fulfilled') {
      this.chain.rocketSwapTvl = tvlResult.value;
      this._markHealth('llama', true);
    } else {
      this._markHealth('llama', false, tvlResult.reason);
      this.logger.warn?.(`[warmup] TVL 失败：${tvlResult.reason?.message}`);
    }
    this._markHealth(
      'explorer',
      explorerOk,
      explorerOk ? null : statsResult.reason || txsResult.reason || new Error('Blockscout API 不可用'),
    );

    this._applyQuotePrices();
    const now = Date.now();
    this._refreshTokenValues(now, { pushHistory: false });
    this.hasData = true;
    this.ready = false;
    this.warming = true;
    this._setProgress(20, '同步 24 小时主池历史…');
    this.emit('snapshot', this.getSnapshot());

    const latestNum = this._latestBlockNum;
    const latestTs = this._latestBlockTs;
    if (!Number.isFinite(latestNum) || !Number.isFinite(latestTs)) {
      throw new Error('缺少最新区块信息');
    }
    let allOk = true;
    let firstError = null;
    if (this._resumeAllowed) {
      const result = await this._resumeFromCache(latestNum);
      allOk = result.allOk;
      firstError = result.firstError;
      this._resumeAllowed = false;
    } else {
      this._resetPoolLogState();
      const cutoffTs = latestTs - Math.floor(DAY_MS / 1000);
      let cutoffBlock = null;
      let cutoffBlockTs = cutoffTs;
      try {
        cutoffBlock = await this.rpc.findBlockByTimestamp(cutoffTs, latestNum);
        const cutoffBlockData = await this.rpc.getBlock(cutoffBlock, false);
        cutoffBlockTs = Number.parseInt(cutoffBlockData.timestamp, 16);
      } catch (error) {
        this.logger.warn?.(
          `[backfill] 无法精确定位 24h 起点，改用平均出块时间估算：${error.message}`,
        );
        const estimate = Math.max(
          0,
          latestNum - Math.ceil(DAY_MS / 1000 / this._secPerBlock),
        );
        cutoffBlock = estimate;
        cutoffBlockTs = latestTs - Math.floor(DAY_MS / 1000);
      }
      const blocksInWindow = Math.max(1, latestNum - cutoffBlock);
      const secPerBlock =
        latestTs > cutoffBlockTs
          ? (latestTs - cutoffBlockTs) / blocksInWindow
          : this._secPerBlock;
      const timeMapper = (blockNumber) =>
        (cutoffBlockTs + (blockNumber - cutoffBlock) * secPerBlock) * 1000;
      const windowStartMs = cutoffTs * 1000;

      let nextIndex = 0;
      let completed = 0;
      const totalPools = this.poolList.length;
      const concurrency = Math.max(
        1,
        Math.min(this.poll.backfillPoolConcurrency || 2, totalPools),
      );
      const worker = async () => {
        while (!this._stopping) {
          const index = nextIndex;
          nextIndex += 1;
          if (index >= totalPools) return;
          const pool = this.poolList[index];
          try {
            pool.priceBuckets = new Array(HISTORY_BUCKETS + 1).fill(null);
            await this._scanLogs(
              pool,
              cutoffBlock,
              latestNum,
              [TOPIC_SWAP, TOPIC_SYNC],
              (logs) => {
                for (const log of logs) {
                  const blockNumber = Number.parseInt(log.blockNumber, 16);
                  const t = timeMapper(blockNumber);
                  this._consumeLog(pool, log, t, {
                    collectHistory: true,
                    windowStartMs,
                  });
                }
              },
            );
            this.tokenHistories.set(
              pool.id,
              this._buildHistory(pool, windowStartMs, Date.now()),
            );
            pool.lastScannedBlock = latestNum;
            pool.volumeReady = true;
          } catch (error) {
            allOk = false;
            firstError = firstError || error;
            this.logger.error?.(
              `[backfill] ${pool.symbol} 历史回填失败：${error.message}`,
            );
            pool.priceBuckets = null;
            pool.lastScannedBlock = null;
          }
          completed += 1;
          this._refreshTokenValues(Date.now(), { pushHistory: false });
          this._setProgress(
            22 + (completed / totalPools) * 70,
            `回填主池历史 ${completed}/${totalPools} · ${pool.symbol} 已完成`,
          );
          this.emit('snapshot', this.getSnapshot());
        }
      };
      await Promise.all(Array.from({ length: concurrency }, () => worker()));
    }
    this._markHealth('rpcLogs', allOk, firstError);
    this._refreshTokenValues(Date.now(), { pushHistory: false });
    this.lastChainPush = Date.now();
    this.lastTokenPush = Date.now();
    this.ready = true;
    this.warming = false;
    this.hasData = true;
    this._setProgress(100, '实时数据已就绪');
    this.emit('snapshot', this.getSnapshot());
    await this._saveCache(true);
  }

  async _initPoolsOnChain() {
    const calls = [];
    for (const pool of this.poolList) {
      calls.push(
        {
          method: 'eth_call',
          params: [{ to: pool.poolAddress, data: SELECTOR.token0 }, 'latest'],
        },
        {
          method: 'eth_call',
          params: [{ to: pool.poolAddress, data: SELECTOR.token1 }, 'latest'],
        },
        {
          method: 'eth_call',
          params: [{ to: pool.poolAddress, data: SELECTOR.getReserves }, 'latest'],
        },
      );
    }
    for (const pool of this.poolList) {
      calls.push(
        {
          method: 'eth_call',
          params: [{ to: pool.tokenAddress, data: SELECTOR.decimals }, 'latest'],
        },
        {
          method: 'eth_call',
          params: [{ to: pool.tokenAddress, data: SELECTOR.totalSupply }, 'latest'],
        },
      );
    }
    for (const quote of Object.values(this.quotes)) {
      calls.push({
        method: 'eth_call',
        params: [{ to: quote.address, data: SELECTOR.decimals }, 'latest'],
      });
    }
    const results = await this.rpc.batch(calls, {
      timeoutMs: this.poll.httpTimeoutMs || 20000,
    });

    let index = 0;
    const poolRead = [];
    for (const pool of this.poolList) {
      poolRead.push({
        token0: decodeAddressResult(results[index++]),
        token1: decodeAddressResult(results[index++]),
        reserves: decodeReservesResult(results[index++]),
      });
    }

    for (let i = 0; i < this.poolList.length; i += 1) {
      const pool = this.poolList[i];
      const read = poolRead[i];
      const decimals = decodeUintResult(results[index++]);
      const totalSupply = decodeUintResult(results[index++]);
      if (decimals === null || totalSupply === null) {
        throw new Error(`无法读取 ${pool.symbol} 的精度或总供应量`);
      }
      pool.tokenDecimals = Number(decimals);
      if (pool.tokenDecimals !== pool.configDecimals) {
        this.logger.warn?.(
          `[config] ${pool.symbol} 配置精度 ${pool.configDecimals} 与链上 ${pool.tokenDecimals} 不一致，已使用链上值`,
        );
      }
      pool.tokenTotalSupply = toUnits(totalSupply, pool.tokenDecimals);
    }
    for (const quote of Object.values(this.quotes)) {
      const decimals = decodeUintResult(results[index++]);
      if (decimals === null) throw new Error(`无法读取 ${quote.key} 精度`);
      quote.decimals = Number(decimals);
    }

    for (let i = 0; i < this.poolList.length; i += 1) {
      const pool = this.poolList[i];
      const read = poolRead[i];
      if (!read.token0 || !read.token1) {
        throw new Error(`${pool.symbol} 主池 token0/token1 读取失败`);
      }
      if (read.token0 === read.token1) {
        throw new Error(`${pool.symbol} 主池 token0 与 token1 相同`);
      }
      const matchesToken =
        read.token0 === pool.tokenAddress || read.token1 === pool.tokenAddress;
      const matchesQuote =
        read.token0 === pool.quoteAddress || read.token1 === pool.quoteAddress;
      if (!matchesToken || !matchesQuote) {
        throw new Error(
          `${pool.symbol} 主池配置与链上 token0/token1 不一致，请检查 config/app.json`,
        );
      }
      pool.token0 = read.token0;
      pool.token1 = read.token1;
      pool.tokenIs0 = read.token0 === pool.tokenAddress;
      pool.quoteIs0 = read.token0 === pool.quoteAddress;
      pool.reserves = read.reserves;
    }

    this._buildRuntimeTokens();
  }

  _buildRuntimeTokens() {
    const carried = new Map(this._cachedTokens);
    for (const token of this.tokens) carried.set(token.id, token);

    this.tokens = this.poolList.map((pool) => {
      const old = carried.get(pool.id);
      return {
        id: pool.id,
        symbol: pool.symbol,
        name: pool.name,
        address: pool.tokenAddress,
        decimals: pool.tokenDecimals,
        color: pool.color,
        quote: pool.quoteKey,
        quoteSymbol: pool.quoteKey,
        poolAddress: pool.poolAddress,
        pool: {
          address: pool.poolAddress,
          quote: pool.quoteKey,
          quoteAddress: pool.quoteAddress,
          token0: pool.token0,
          token1: pool.token1,
          type: 'RocketSwap V2',
        },
        price: old?.price ?? null,
        quotePrice: old?.quotePrice ?? null,
        tokenReserve: old?.tokenReserve ?? null,
        quoteReserve: old?.quoteReserve ?? null,
        liquidity: old?.liquidity ?? null,
        fdv: old?.fdv ?? null,
        totalSupply: pool.tokenTotalSupply,
        holders: old?.holders ?? null,
        volume24h: old?.volume24h ?? null,
        trades24h: old?.trades24h ?? null,
        change24h: old?.change24h ?? null,
        high24h: old?.high24h ?? null,
        low24h: old?.low24h ?? null,
        updatedAt: old?.updatedAt ?? null,
        links: {
          token: `${this.explorerBase}/token/${pool.tokenAddress}`,
          pair: `${this.explorerBase}/address/${pool.poolAddress}`,
        },
      };
    });
  }

  async _fetchAllTokenMeta() {
    const addresses = new Set();
    for (const pool of this.poolList) addresses.add(pool.tokenAddress);
    for (const quote of Object.values(this.quotes)) addresses.add(quote.address);
    const list = [...addresses];
    const items = new Map();
    const failures = [];
    let cursor = 0;
    const workers = Array.from({ length: Math.min(3, list.length) }, async () => {
      while (cursor < list.length) {
        const address = list[cursor];
        cursor += 1;
        try {
          const data = await this.explorer.token(address);
          if (data && data.address_hash) items.set(address, data);
        } catch (error) {
          failures.push({ address, message: error.message });
        }
      }
    });
    await Promise.all(workers);
    if (failures.length) {
      this.logger.warn?.(
        `[meta] ${failures.length} 个代币元数据读取失败（不影响主池价格）`,
      );
    }
    return { items, failures };
  }

  _applyMetaMap(result) {
    if (!result || !result.items) return;
    const items = result.items;
    for (const token of this.tokens) {
      const meta = items.get(token.address);
      if (meta) {
        const holders = finiteNumber(meta.holders_count);
        if (holders !== null) token.holders = holders;
        if (!Number.isFinite(token.totalSupply)) {
          try {
            token.totalSupply = toUnits(
              BigInt(meta.total_supply),
              token.decimals,
            );
          } catch {
            /* 保留原有值 */
          }
        }
      }
    }
    const daiMeta = items.get(this.quotes.DAI?.address);
    if (daiMeta) {
      const price = finiteNumber(daiMeta.exchange_rate);
      if (price !== null && price > 0) this._metaDaiPrice = price;
    }
    const usdtMeta = items.get(this.quotes.USDT?.address);
    if (usdtMeta) {
      const price = finiteNumber(usdtMeta.exchange_rate);
      if (price !== null && price > 0) this.quotes.USDT.price = price;
    }
  }

  _applyStats(stats) {
    if (!stats || typeof stats !== 'object') return;
    const gasPrices = stats.gas_prices || {};
    this.chain.gasPrice = {
      slow: finiteNumber(gasPrices.slow) ?? this.chain.gasPrice.slow,
      average:
        finiteNumber(gasPrices.average) ?? this.chain.gasPrice.average,
      fast: finiteNumber(gasPrices.fast) ?? this.chain.gasPrice.fast,
    };
    const averageBlockTime = finiteNumber(stats.average_block_time);
    if (averageBlockTime !== null && averageBlockTime > 0) {
      this.chain.averageBlockTimeMs = averageBlockTime;
    }
    this.chain.networkUtilization =
      finiteNumber(stats.network_utilization_percentage) ??
      this.chain.networkUtilization;
    this.chain.totalTransactions =
      finiteNumber(stats.total_transactions) ?? this.chain.totalTransactions;
    this.chain.transactionsToday =
      finiteNumber(stats.transactions_today) ?? this.chain.transactionsToday;
    this.chain.totalAddresses =
      finiteNumber(stats.total_addresses) ?? this.chain.totalAddresses;
    this.chain.totalBlocks =
      finiteNumber(stats.total_blocks) ?? this.chain.totalBlocks;
    this.chain.gasUsedToday =
      finiteNumber(stats.gas_used_today) ?? this.chain.gasUsedToday;
    const daiPrice = finiteNumber(stats.coin_price);
    if (daiPrice !== null && daiPrice > 0) this.chain.daiPrice = daiPrice;
    this.chain.updatedAt = new Date().toISOString();
  }

  _applyQuotePrices() {
    const daiPrice =
      finiteNumber(this.chain.daiPrice) ||
      finiteNumber(this._metaDaiPrice) ||
      this.quotes.DAI?.price ||
      1;
    if (this.quotes.DAI) this.quotes.DAI.price = daiPrice;
    if (this.quotes.USDT && !(this.quotes.USDT.price > 0)) {
      this.quotes.USDT.price = 1;
    }
  }

  _applyTxs(rawTransactions) {
    if (!Array.isArray(rawTransactions)) return;
    const list = [];
    for (const tx of rawTransactions.slice(0, 12)) {
      if (!tx || typeof tx.hash !== 'string') continue;
      const value = safeBigIntToNumber(tx.value);
      const fee = safeBigIntToNumber(tx.fee?.value);
      list.push({
        hash: tx.hash,
        method:
          tx.decoded_input?.method_call ||
          tx.method ||
          (tx.raw_input ? String(tx.raw_input).slice(0, 10) : '调用'),
        from: tx.from?.hash || null,
        to: tx.to?.hash || null,
        toName: tx.to?.name || null,
        valueDAI: value === null ? null : value / 1e18,
        feeDAI: fee === null ? null : fee / 1e18,
        status: tx.status || tx.result || 'unknown',
        blockNumber: finiteNumber(tx.block_number),
        timestamp: tx.timestamp || null,
      });
    }
    this.txs = list;
  }

  _applyDailyTx(rows) {
    if (!Array.isArray(rows) || !rows.length) return;
    this.dailyTx = rows.slice(-30);
  }

  _handleBlocks(rawBlocks, { seedHistory = false } = {}) {
    const valid = rawBlocks
      .filter(Boolean)
      .map((block) => ({
        number: Number.parseInt(block.number, 16),
        timestamp: Number.parseInt(block.timestamp, 16),
        txCount: Array.isArray(block.transactions) ? block.transactions.length : 0,
        gasUsed: Number(BigInt(block.gasUsed || '0x0')),
        gasLimit: Number(BigInt(block.gasLimit || '0x0')),
        hash: block.hash,
      }))
      .filter((block) => Number.isFinite(block.number))
      .sort((a, b) => a.number - b.number);
    if (!valid.length) return;

    const latest = valid[valid.length - 1];
    const windowBlocks = valid.slice(-20);
    const first = windowBlocks[0];
    const span = latest.timestamp - first.timestamp;
    const txSum = windowBlocks.reduce((sum, block) => sum + block.txCount, 0);
    const tps = span > 0 ? txSum / span : null;
    const liveBlockTimeMs =
      span > 0 && windowBlocks.length > 1
        ? (span / (windowBlocks.length - 1)) * 1000
        : this._secPerBlock * 1000;

    this._latestBlockNum = latest.number;
    this._latestBlockTs = latest.timestamp;
    this._latestWindow = { first, latest, span };
    this._secPerBlock = liveBlockTimeMs / 1000;
    this.chain.blockHeight = latest.number;
    this.chain.tps = tps === null ? null : roundNumber(tps, 2);
    this.chain.liveBlockTimeMs = roundNumber(liveBlockTimeMs, 2);
    if (!Number.isFinite(this.chain.averageBlockTimeMs)) {
      this.chain.averageBlockTimeMs = this.chain.liveBlockTimeMs;
    }
    this.chain.gasUtilization =
      latest.gasLimit > 0 ? roundNumber((latest.gasUsed / latest.gasLimit) * 100, 3) : null;
    this.chain.latestBlockTimestamp = new Date(latest.timestamp * 1000).toISOString();
    this.chain.updatedAt = new Date().toISOString();

    this.blocks = valid
      .slice(-8)
      .reverse()
      .map((block) => ({
        number: block.number,
        hash: block.hash,
        timestamp: new Date(block.timestamp * 1000).toISOString(),
        txCount: block.txCount,
        gasUsedPct:
          block.gasLimit > 0
            ? roundNumber((block.gasUsed / block.gasLimit) * 100, 2)
            : null,
      }));

    if (seedHistory) {
      const seedPoints = [];
      for (let i = 1; i < valid.length; i += 1) {
        const previous = valid[i - 1];
        const current = valid[i];
        const delta = current.timestamp - previous.timestamp;
        if (delta <= 0) continue;
        seedPoints.push({
          t: current.timestamp * 1000,
          tps: roundNumber(current.txCount / delta, 2),
          gasUtil:
            current.gasLimit > 0
              ? roundNumber((current.gasUsed / current.gasLimit) * 100, 3)
              : 0,
          blockTimeMs: roundNumber(delta * 1000, 2),
          b: current.number,
        });
      }
      const now = Date.now();
      const cutoff = now - DAY_MS;
      const seedStart = seedPoints[0]?.t ?? now;
      const kept = this.chainHistory.filter(
        (point) => point.t >= cutoff && point.t < seedStart,
      );
      this.chainHistory = [...kept, ...seedPoints]
        .sort((a, b) => a.t - b.t)
        .filter((point) => point.t >= cutoff)
        .slice(-6000);
      this.lastChainPush = now;
    }
  }

  _applyReserveResults(results) {
    for (let i = 0; i < this.poolList.length; i += 1) {
      if (!results[i]) continue;
      try {
        this.poolList[i].reserves = decodeReservesResult(results[i]);
      } catch (error) {
        this.logger.warn?.(
          `[reserves] ${this.poolList[i].symbol} 储备解码失败：${error.message}`,
        );
      }
    }
  }

  _priceFromReserves(pool, reserves) {
    const quote = this.quotes[pool.quoteKey];
    if (!quote || !reserves) return null;
    const tokenRaw = pool.tokenIs0 ? reserves.reserve0 : reserves.reserve1;
    const quoteRaw = pool.quoteIs0 ? reserves.reserve0 : reserves.reserve1;
    if (tokenRaw <= 0n || quoteRaw <= 0n || !(quote.price > 0)) return null;
    const price =
      (toUnits(quoteRaw, pool.quoteDecimals) * quote.price) /
      toUnits(tokenRaw, pool.tokenDecimals);
    return Number.isFinite(price) && price > 0 ? price : null;
  }

  _consumeLog(pool, log, timestampMs, { collectHistory = false, windowStartMs = 0 } = {}) {
    const topic = log.topics?.[0];
    if (topic === TOPIC_SWAP) {
      if (!Number.isFinite(timestampMs)) return;
      const data = decodeSwapData(log.data);
      const quoteRaw = pool.quoteIs0
        ? data.amount0In + data.amount0Out
        : data.amount1In + data.amount1Out;
      if (quoteRaw <= 0n) return;
      const bucketTs = Math.floor(timestampMs / MINUTE_MS) * MINUTE_MS;
      let bucket = pool.buckets.get(bucketTs);
      if (!bucket) {
        bucket = { quoteRaw: 0n, trades: 0 };
        pool.buckets.set(bucketTs, bucket);
      }
      bucket.quoteRaw += quoteRaw;
      bucket.trades += 1;
      return;
    }
    if (collectHistory && topic === TOPIC_SYNC) {
      const data = decodeSyncData(log.data);
      const price = this._priceFromReserves(pool, data);
      if (price === null) return;
      const index = Math.max(
        0,
        Math.min(
          HISTORY_BUCKETS,
          Math.floor((timestampMs - windowStartMs) / HISTORY_STEP_MS),
        ),
      );
      if (pool.priceBuckets) pool.priceBuckets[index] = price;
    }
  }

  _buildHistory(pool, windowStartMs, now) {
    const buckets = pool.priceBuckets || [];
    const currentPrice = pool.currentPrice;
    let firstPrice = null;
    for (let i = 0; i < buckets.length; i += 1) {
      if (Number.isFinite(buckets[i]) && buckets[i] > 0) {
        firstPrice = buckets[i];
        break;
      }
    }
    if (firstPrice === null) firstPrice = currentPrice;
    if (!Number.isFinite(firstPrice) || firstPrice <= 0) {
      pool.priceBuckets = null;
      return [];
    }

    const points = [];
    let value = firstPrice;
    for (let i = 0; i <= HISTORY_BUCKETS; i += 1) {
      if (Number.isFinite(buckets[i]) && buckets[i] > 0) value = buckets[i];
      const t = windowStartMs + i * HISTORY_STEP_MS;
      if (t > now) break;
      points.push({ t, p: roundNumber(value, 12) });
    }
    if (
      Number.isFinite(currentPrice) &&
      currentPrice > 0 &&
      (!points.length || now - points[points.length - 1].t > 1000)
    ) {
      points.push({ t: now, p: roundNumber(currentPrice, 12) });
    }
    pool.priceBuckets = null;
    return points;
  }

  _refreshTokenValues(now, { pushHistory = false } = {}) {
    const tokenSamples = new Map();
    const cutoff = now - DAY_MS;
    const cutoffMinute = Math.floor(cutoff / MINUTE_MS) * MINUTE_MS;
    const pruneBelow = cutoffMinute - 2 * 60 * MINUTE_MS;
    const shouldPushHistory = pushHistory && this.ready;

    for (const pool of this.poolList) {
      const token = this.tokens.find((item) => item.id === pool.id);
      if (!token) continue;
      const quote = this.quotes[pool.quoteKey];
      if (!quote || !pool.reserves) continue;

      const tokenRaw = pool.tokenIs0 ? pool.reserves.reserve0 : pool.reserves.reserve1;
      const quoteRaw = pool.quoteIs0 ? pool.reserves.reserve0 : pool.reserves.reserve1;
      const values = computePoolValues({
        tokenReserveRaw: tokenRaw,
        quoteReserveRaw: quoteRaw,
        tokenDecimals: pool.tokenDecimals,
        quoteDecimals: pool.quoteDecimals,
        quotePrice: quote.price,
        tokenTotalSupply: pool.tokenTotalSupply,
      });
      pool.currentPrice = values.price;
      token.quotePrice = quote.price;
      token.tokenReserve = roundNumber(values.tokenReserve, 6);
      token.quoteReserve = roundNumber(values.quoteReserve, 6);
      token.price =
        values.price === null ? null : Number(values.price.toPrecision(12));
      token.liquidity =
        values.price === null ? 0 : roundNumber(values.liquidity, 2);
      token.fdv =
        values.fdv === null || values.fdv === undefined
          ? null
          : roundNumber(values.fdv, 2);
      token.totalSupply = roundNumber(pool.tokenTotalSupply, 6);

      for (const bucketKey of [...pool.buckets.keys()]) {
        if (bucketKey < pruneBelow) pool.buckets.delete(bucketKey);
      }
      if (pool.volumeReady) {
        let quoteTotal = 0n;
        let trades = 0;
        for (const [bucketKey, bucket] of pool.buckets) {
          if (bucketKey < cutoffMinute) continue;
          quoteTotal += bucket.quoteRaw;
          trades += bucket.trades;
        }
        token.volume24h = roundNumber(
          toUnits(quoteTotal, pool.quoteDecimals) * quote.price,
          2,
        );
        token.trades24h = trades;
      }

      let history = this.tokenHistories.get(pool.id) || [];
      if (
        shouldPushHistory &&
        token.price !== null &&
        now - this.lastTokenPush >= (this.poll.tokenHistoryMs || 60000)
      ) {
        const point = { t: now, p: token.price };
        history = appendHistoryPoint(history, point, cutoff);
        this.tokenHistories.set(pool.id, history);
        tokenSamples.set(pool.id, point);
      }
      const stats = priceStats(history, token.price, cutoff);
      if (token.price !== null) {
        token.change24h = stats.change24h;
        token.high24h = stats.high24h;
        token.low24h = stats.low24h;
      } else {
        token.change24h = null;
        token.high24h = null;
        token.low24h = null;
      }
      token.updatedAt = new Date(now).toISOString();
    }

    if (shouldPushHistory && tokenSamples.size > 0) {
      this.lastTokenPush = now;
    }
    return tokenSamples;
  }

  _maybePushChainSample(now) {
    if (!this.ready) return null;
    if (now - this.lastChainPush < (this.poll.chainHistoryMs || 30000)) return null;
    if (!Number.isFinite(this.chain.tps)) return null;
    const point = {
      t: now,
      tps: this.chain.tps,
      gasUtil: this.chain.gasUtilization,
      blockTimeMs: this.chain.liveBlockTimeMs,
      b: this.chain.blockHeight,
    };
    this.chainHistory = appendHistoryPoint(this.chainHistory, point, now - DAY_MS);
    this.lastChainPush = now;
    return point;
  }

  // ---------------------------------------------------------------------------
  // 日志扫描
  // ---------------------------------------------------------------------------

  async _fetchLogRange(pool, from, to, topics) {
    try {
      const logs = await this.rpc.getLogs(
        {
          address: pool.poolAddress,
          topics: [topics],
          fromBlock: '0x' + from.toString(16),
          toBlock: '0x' + to.toString(16),
        },
        { timeoutMs: this.poll.logTimeoutMs || 60000 },
      );
      return Array.isArray(logs) ? logs : [];
    } catch (error) {
      if (to - from > 1000) {
        const mid = Math.floor((from + to) / 2);
        const left = await this._fetchLogRange(pool, from, mid, topics);
        const right = await this._fetchLogRange(pool, mid + 1, to, topics);
        return [...left, ...right];
      }
      throw error;
    }
  }

  _resetPoolLogState() {
    for (const pool of this.poolList) {
      pool.buckets = new Map();
      pool.volumeReady = false;
      pool.lastScannedBlock = null;
      pool.priceBuckets = null;
    }
  }

  /**
   * 缓存未过期时的快速启动：只扫描上次缓存之后的缺口区块，
   * 用 Sync 事件补齐价格曲线，用 Swap 事件补齐 24h 成交额。
   */
  async _resumeFromCache(latestNum) {
    const timeMapper = this._incrementalTimeMapper();
    const total = this.poolList.length;
    let allOk = true;
    let firstError = null;
    for (let index = 0; index < total; index += 1) {
      const pool = this.poolList[index];
      const from = Number.isFinite(pool.lastScannedBlock)
        ? pool.lastScannedBlock + 1
        : latestNum + 1;
      if (from <= latestNum) {
        try {
          const logs = [];
          await this._scanLogs(pool, from, latestNum, [TOPIC_SWAP, TOPIC_SYNC], (chunk) => {
            for (const log of chunk) logs.push(log);
          });
          const windowStartMs =
            Math.floor(timeMapper(from) / HISTORY_STEP_MS) * HISTORY_STEP_MS;
          pool.priceBuckets = new Array(HISTORY_BUCKETS + 1).fill(null);
          for (const log of logs) {
            const blockNumber = Number.parseInt(log.blockNumber, 16);
            this._consumeLog(pool, log, timeMapper(blockNumber), {
              collectHistory: true,
              windowStartMs,
            });
          }
          const gapPoints = this._buildHistory(pool, windowStartMs, Date.now());
          const existing = this.tokenHistories.get(pool.id) || [];
          const lastExistingT = existing.length
            ? existing[existing.length - 1].t
            : -Infinity;
          this.tokenHistories.set(
            pool.id,
            mergeHistories(
              existing,
              gapPoints.filter((point) => point.t > lastExistingT),
            ),
          );
          pool.lastScannedBlock = latestNum;
          pool.priceBuckets = null;
        } catch (error) {
          allOk = false;
          firstError = firstError || error;
          pool.priceBuckets = null;
          this.logger.warn?.(
            `[resume] ${pool.symbol} 缺口同步失败：${error.message}`,
          );
        }
      }
      this._refreshTokenValues(Date.now(), { pushHistory: false });
      this._setProgress(
        22 + ((index + 1) / total) * 70,
        `增量同步 ${index + 1}/${total} · ${pool.symbol}`,
      );
      this.emit("snapshot", this.getSnapshot());
    }
    return { allOk, firstError };
  }

  async _scanLogs(pool, from, to, topics, onLogs) {
    if (from > to) return;
    const maxRange = this.poll.maxLogRange || 5000;
    const concurrency = Math.max(1, this.poll.logConcurrency || 3);
    const ranges = [];
    for (let start = from; start <= to; start += maxRange) {
      ranges.push([start, Math.min(to, start + maxRange - 1)]);
    }
    for (let index = 0; index < ranges.length; index += concurrency) {
      const batch = ranges.slice(index, index + concurrency);
      const results = await Promise.all(
        batch.map(([start, end]) => this._fetchLogRange(pool, start, end, topics)),
      );
      for (const logs of results) onLogs(logs);
    }
  }

  _incrementalTimeMapper() {
    const window = this._latestWindow;
    if (!window || !this._latestBlockNum || !this._latestBlockTs) {
      return () => Date.now();
    }
    const anchorBlock = window.first.number;
    const anchorTs = window.first.timestamp;
    const latestBlock = this._latestBlockNum;
    const latestTs = this._latestBlockTs;
    const spanBlocks = latestBlock - anchorBlock;
    const secPerBlock =
      spanBlocks > 0 ? (latestTs - anchorTs) / spanBlocks : this._secPerBlock;
    return (blockNumber) =>
      (anchorTs + (blockNumber - anchorBlock) * secPerBlock) * 1000;
  }

  async _scanIncrementalLogs(latestNum) {
    const timeMapper = this._incrementalTimeMapper();
    let allOk = true;
    let firstError = null;
    for (const pool of this.poolList) {
      if (pool.lastScannedBlock === null) continue;
      if (latestNum <= pool.lastScannedBlock) continue;
      let from = pool.lastScannedBlock + 1;
      if (latestNum - from > 90000) from = latestNum - 90000;
      try {
        const logs = [];
        await this._scanLogs(pool, from, latestNum, [TOPIC_SWAP], (chunk) => {
          for (const log of chunk) logs.push(log);
        });
        for (const log of logs) {
          const blockNumber = Number.parseInt(log.blockNumber, 16);
          this._consumeLog(pool, log, timeMapper(blockNumber), {
            collectHistory: false,
          });
        }
        pool.lastScannedBlock = latestNum;
      } catch (error) {
        allOk = false;
        firstError = firstError || error;
        this.logger.warn?.(
          `[logs] ${pool.symbol} 增量日志失败：${error.message}`,
        );
      }
    }
    this._markHealth('rpcLogs', allOk, firstError);
  }

  // ---------------------------------------------------------------------------
  // 定时轮询
  // ---------------------------------------------------------------------------

  _startTimers() {
    const poll = this.poll;
    const add = (ms, name, handler) => {
      const timer = setInterval(() => {
        handler().catch((error) =>
          this.logger.error?.(`[poll:${name}] ${error.message}`),
        );
      }, ms);
      timer.unref?.();
      this._timers.push(timer);
    };
    add(poll.fastMs || 10000, 'fast', () => this._runFast());
    add(poll.slowMs || 20000, 'slow', () => this._runSlow());
    add(poll.metaMs || 300000, 'meta', () => this._runMeta());
    add(poll.dailyTxMs || 3600000, 'daily', () => this._runDaily());
    add(poll.tvlMs || 300000, 'tvl', () => this._runTvl());
    add(poll.cacheMs || 60000, 'cache', () => this._saveCache());
  }

  async _runFast() {
    if (!this.ready || this._busy.fast) return;
    this._busy.fast = true;
    try {
      const latestHex = await this.rpc.request('eth_blockNumber', []);
      const latestNum = Number.parseInt(latestHex, 16);
      const blockCalls = [];
      const start = Math.max(0, latestNum - 19);
      for (let number = start; number <= latestNum; number += 1) {
        blockCalls.push({
          method: 'eth_getBlockByNumber',
          params: ['0x' + number.toString(16), false],
        });
      }
      const reserveCalls = this.poolList.map((pool) => ({
        method: 'eth_call',
        params: [{ to: pool.poolAddress, data: SELECTOR.getReserves }, 'latest'],
      }));
      const results = await this.rpc.batch([...blockCalls, ...reserveCalls], {
        timeoutMs: this.poll.httpTimeoutMs || 20000,
      });
      const blockCount = latestNum - start + 1;
      const blocks = results.slice(0, blockCount);
      const reserves = results.slice(blockCount);
      this._handleBlocks(blocks, { seedHistory: false });
      this._applyReserveResults(reserves);
      this._markHealth('rpc', true);

      await this._scanIncrementalLogs(latestNum);

      const now = Date.now();
      const tokenSamples = this._refreshTokenValues(now, { pushHistory: true });
      const chainSample = this._maybePushChainSample(now);
      this.emit(
        'live',
        this._livePayload({ tokenSamples, chainSample }),
      );
    } catch (error) {
      this._markHealth('rpc', false, error);
      this.logger.warn?.(`[poll:fast] ${error.message}`);
      this.emit('live', this._livePayload());
    } finally {
      this._busy.fast = false;
    }
  }

  async _runSlow() {
    if (!this.ready || this._busy.slow) return;
    this._busy.slow = true;
    try {
      const [statsResult, txsResult] = await Promise.allSettled([
        this.explorer.stats(),
        this.explorer.latestTransactions(),
      ]);
      let success = 0;
      let firstError = null;
      if (statsResult.status === 'fulfilled') {
        this._applyStats(statsResult.value);
        success += 1;
      } else {
        firstError = statsResult.reason;
      }
      if (txsResult.status === 'fulfilled') {
        this._applyTxs(txsResult.value);
        success += 1;
      } else {
        firstError = firstError || txsResult.reason;
      }
      this._markHealth('explorer', success > 0, success > 0 ? null : firstError);
      if (statsResult.status === 'fulfilled') {
        this._applyQuotePrices();
        this._refreshTokenValues(Date.now(), { pushHistory: false });
      }
      this.emit('live', this._livePayload());
    } finally {
      this._busy.slow = false;
    }
  }

  async _runMeta() {
    if (!this.ready || this._busy.meta) return;
    this._busy.meta = true;
    try {
      const result = await this._fetchAllTokenMeta();
      this._applyMetaMap(result);
      this._applyQuotePrices();
      this._refreshTokenValues(Date.now(), { pushHistory: false });
      this._markHealth('explorer', result.items.size > 0);
      this.emit('live', this._livePayload());
    } finally {
      this._busy.meta = false;
    }
  }

  async _runDaily() {
    if (!this.ready || this._busy.daily) return;
    this._busy.daily = true;
    try {
      const rows = await this.explorer.dailyTransactions();
      this._applyDailyTx(rows);
      this._markHealth('explorer', true);
      this.emit('snapshot', this.getSnapshot());
    } catch (error) {
      this._markHealth('explorer', false, error);
      this.logger.warn?.(`[poll:daily] ${error.message}`);
    } finally {
      this._busy.daily = false;
    }
  }

  async _runTvl() {
    if (!this.ready || this._busy.tvl) return;
    this._busy.tvl = true;
    try {
      const value = await fetchRocketSwapTvl(this.config.chain.tvlApi, {
        timeoutMs: this.poll.httpTimeoutMs || 20000,
      });
      this.chain.rocketSwapTvl = value;
      this._markHealth('llama', true);
      this.emit('live', this._livePayload());
    } catch (error) {
      this._markHealth('llama', false, error);
      this.logger.warn?.(`[poll:tvl] ${error.message}`);
      this.emit('live', this._livePayload());
    } finally {
      this._busy.tvl = false;
    }
  }
}
