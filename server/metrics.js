export const TOPIC_SWAP =
  '0xd78ad95fa46c994b6551d0da85fc275fe613ce37657fb8d5e3d130840159d822';
export const TOPIC_SYNC =
  '0x1c411e9a96e071241c2f21f7726b17ae89e3cab4c78be50e062b03a9fffbbad1';

export const SELECTOR = {
  getReserves: '0x0902f1ac',
  token0: '0x0dfe1681',
  token1: '0xd21220a7',
  decimals: '0x313ce567',
  totalSupply: '0x18160ddd',
};

export const DAY_MS = 24 * 60 * 60 * 1000;
export const HISTORY_STEP_MS = 5 * 60 * 1000;

export function hexToBigInt(value) {
  if (value === null || value === undefined || value === '' || value === '0x') return 0n;
  return BigInt(value);
}

export function decodeAddressResult(hex) {
  if (!hex || hex.length < 42) return null;
  return '0x' + hex.slice(-40).toLowerCase();
}

export function decodeUintResult(hex) {
  if (!hex || hex === '0x') return null;
  return hexToBigInt(hex);
}

export function decodeReservesResult(hex) {
  if (!hex || hex.length < 130) throw new Error('getReserves 返回数据长度不足');
  const body = hex.slice(2);
  return {
    reserve0: BigInt('0x' + body.slice(0, 64)),
    reserve1: BigInt('0x' + body.slice(64, 128)),
  };
}

function wordAt(data, index) {
  const body = data.startsWith('0x') ? data.slice(2) : data;
  const word = body.slice(index * 64, (index + 1) * 64);
  if (word.length < 64) throw new Error('事件数据长度不足');
  return BigInt('0x' + word);
}

export function decodeSwapData(data) {
  return {
    amount0In: wordAt(data, 0),
    amount1In: wordAt(data, 1),
    amount0Out: wordAt(data, 2),
    amount1Out: wordAt(data, 3),
  };
}

export function decodeSyncData(data) {
  return {
    reserve0: wordAt(data, 0),
    reserve1: wordAt(data, 1),
  };
}

export function toUnits(raw, decimals) {
  if (raw === null || raw === undefined) return 0;
  return Number(raw) / 10 ** decimals;
}

/**
 * 由主池储备计算代币价格、稳定币流动性、完全稀释估值。
 * price = quoteReserve * quoteUsd / tokenReserve
 * liquidity = 2 * quoteReserve * quoteUsd
 */
export function computePoolValues({
  tokenReserveRaw,
  quoteReserveRaw,
  tokenDecimals,
  quoteDecimals,
  quotePrice,
  tokenTotalSupply,
}) {
  const tokenReserve = toUnits(tokenReserveRaw, tokenDecimals);
  const quoteReserve = toUnits(quoteReserveRaw, quoteDecimals);
  if (
    !Number.isFinite(tokenReserve) ||
    !Number.isFinite(quoteReserve) ||
    tokenReserve <= 0 ||
    quoteReserve <= 0 ||
    !Number.isFinite(quotePrice) ||
    quotePrice <= 0
  ) {
    return {
      tokenReserve,
      quoteReserve,
      price: null,
      liquidity: 0,
      fdv: null,
    };
  }
  const price = (quoteReserve * quotePrice) / tokenReserve;
  const liquidity = 2 * quoteReserve * quotePrice;
  return {
    tokenReserve,
    quoteReserve,
    price,
    liquidity,
    fdv:
      Number.isFinite(tokenTotalSupply) && tokenTotalSupply > 0
        ? price * tokenTotalSupply
        : null,
  };
}

export function changePercent(current, previous) {
  if (
    !Number.isFinite(current) ||
    !Number.isFinite(previous) ||
    previous <= 0 ||
    current <= 0
  ) {
    return null;
  }
  return ((current - previous) / previous) * 100;
}

/**
 * 从按时间升序的 {t, p} 历史中计算 24h 涨跌、最高、最低。
 * 历史数据可以包含窗口之前的点，本函数会自动截取。
 */
export function priceStats(history, currentPrice, cutoffTs) {
  const points = (history || []).filter(
    (p) =>
      p &&
      Number.isFinite(p.t) &&
      Number.isFinite(p.p) &&
      p.p > 0 &&
      p.t >= cutoffTs,
  );
  if (!Number.isFinite(currentPrice) || currentPrice <= 0) {
    return { base: null, change24h: null, high24h: null, low24h: null };
  }
  if (points.length === 0) {
    return {
      base: null,
      change24h: null,
      high24h: currentPrice,
      low24h: currentPrice,
    };
  }
  let high = currentPrice;
  let low = currentPrice;
  for (const point of points) {
    if (point.p > high) high = point.p;
    if (point.p < low) low = point.p;
  }
  const base = points[0].p;
  return {
    base,
    change24h: changePercent(currentPrice, base),
    high24h: high,
    low24h: low,
  };
}

export function pruneHistory(points, minT) {
  const source = Array.isArray(points) ? points : [];
  let index = 0;
  while (index < source.length && source[index].t < minT) index += 1;
  return source.slice(index);
}

export function appendHistoryPoint(points, point, minT) {
  const source = pruneHistory(points, minT);
  if (!point || !Number.isFinite(point.t)) return source;
  const last = source[source.length - 1];
  if (last && point.t <= last.t) return source;
  source.push(point);
  return source;
}

export function downsample(points, maxPoints = 280) {
  if (!points || points.length <= maxPoints) return points || [];
  const bucket = points.length / maxPoints;
  const out = [];
  for (let i = 0; i < maxPoints; i += 1) {
    const end = Math.min(points.length - 1, Math.floor((i + 1) * bucket));
    out.push(points[end]);
  }
  return out;
}

export function median(values) {
  const nums = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!nums.length) return null;
  const mid = Math.floor(nums.length / 2);
  return nums.length % 2 ? nums[mid] : (nums[mid - 1] + nums[mid]) / 2;
}

export function roundNumber(value, digits = 6) {
  if (!Number.isFinite(value)) return null;
  return Number(value.toFixed(digits));
}
