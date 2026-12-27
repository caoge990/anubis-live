const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function toBlockTag(block) {
  if (typeof block === 'number') return '0x' + block.toString(16);
  return block;
}

/**
 * 极简 JSON-RPC 客户端：多节点轮换、超时、批量调用。
 * 仅使用 Node 内置 fetch，无第三方依赖。
 */
export class RpcClient {
  constructor(urls, { timeoutMs = 20000, maxBatch = 80, logger = console } = {}) {
    if (!Array.isArray(urls) || urls.length === 0) {
      throw new Error('至少需要一个 Anubis RPC 地址');
    }
    this.urls = urls;
    this.timeoutMs = timeoutMs;
    this.maxBatch = maxBatch;
    this.logger = logger;
    this.active = 0;
  }

  async _post(url, payload, timeoutMs) {
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json',
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }
    const text = await response.text();
    let json;
    try {
      json = JSON.parse(text);
    } catch {
      throw new Error('RPC 返回了无法解析的 JSON（可能是限流页面）');
    }
    return json;
  }

  async _withFailover(buildPayload, parseResponse, timeoutMs) {
    let lastError = null;
    const total = this.urls.length;
    for (let pass = 0; pass < 2; pass += 1) {
      for (let offset = 0; offset < total; offset += 1) {
        const index = (this.active + offset) % total;
        const url = this.urls[index];
        try {
          const payload = buildPayload();
          const json = await this._post(url, payload, timeoutMs);
          const result = parseResponse(json);
          this.active = index;
          return result;
        } catch (error) {
          lastError = error;
          if (this.active === index) {
            this.active = (index + 1) % total;
          }
        }
      }
      if (pass === 0) await sleep(250);
    }
    throw new Error(
      `所有 Anubis RPC 均不可用：${lastError?.message || '未知错误'}`,
    );
  }

  async request(method, params, { timeoutMs = this.timeoutMs } = {}) {
    return this._withFailover(
      () => ({ jsonrpc: '2.0', id: 1, method, params }),
      (json) => {
        if (json.error) {
          throw new Error(
            `RPC ${method} 失败：${json.error.message || json.error.code}`,
          );
        }
        return json.result;
      },
      timeoutMs,
    );
  }

  async _batchChunk(calls, timeoutMs) {
    const ids = calls.map((_, index) => index + 1);
    return this._withFailover(
      () =>
        calls.map((call, index) => ({
          jsonrpc: '2.0',
          id: ids[index],
          method: call.method,
          params: call.params,
        })),
      (json) => {
        if (!Array.isArray(json)) {
          throw new Error('RPC 批量调用未返回数组');
        }
        const byId = new Map(json.map((item) => [item.id, item]));
        return calls.map((call, index) => {
          const item = byId.get(ids[index]);
          if (!item) throw new Error('RPC 批量调用缺少返回项');
          if (item.error) {
            throw new Error(
              `RPC 批量调用 ${call.method} 失败：${item.error.message || item.error.code}`,
            );
          }
          return item.result;
        });
      },
      timeoutMs,
    );
  }

  async batch(calls, { timeoutMs = this.timeoutMs, chunkSize = this.maxBatch } = {}) {
    const out = [];
    for (let start = 0; start < calls.length; start += chunkSize) {
      const chunk = calls.slice(start, start + chunkSize);
      out.push(...(await this._batchChunk(chunk, timeoutMs)));
    }
    return out;
  }

  async call(to, data, block = 'latest') {
    return this.request('eth_call', [{ to, data }, toBlockTag(block)]);
  }

  async getBlock(block, fullTransactions = false) {
    return this.request('eth_getBlockByNumber', [
      toBlockTag(block),
      fullTransactions,
    ]);
  }

  async getLogs(filter, { timeoutMs = this.timeoutMs } = {}) {
    return this.request('eth_getLogs', [filter], { timeoutMs });
  }

  /**
   * 找到第一个 timestamp >= targetTs 的区块。
   * 用于精确确定 24h 窗口起点，避免因平均出块时间误差导致成交额偏移。
   */
  async findBlockByTimestamp(targetTs, latestBlock) {
    const blockTimestamp = async (number) => {
      const block = await this.getBlock(number, false);
      if (!block || !block.timestamp) {
        throw new Error(`无法读取区块 ${number}`);
      }
      return Number.parseInt(block.timestamp, 16);
    };

    let low = Math.max(0, latestBlock - 200000);
    let high = latestBlock;
    while (low > 0 && (await blockTimestamp(low)) > targetTs) {
      high = low;
      low = Math.max(0, low - 200000);
    }
    while (low < high) {
      const mid = Math.floor((low + high) / 2);
      const ts = await blockTimestamp(mid);
      if (ts < targetTs) low = mid + 1;
      else high = mid;
    }
    return low;
  }
}
