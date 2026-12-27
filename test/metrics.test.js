import test from 'node:test';
import assert from 'node:assert/strict';
import {
  TOPIC_SWAP,
  TOPIC_SYNC,
  appendHistoryPoint,
  computePoolValues,
  decodeReservesResult,
  decodeSwapData,
  decodeSyncData,
  downsample,
  priceStats,
  pruneHistory,
} from '../server/metrics.js';

function word(value) {
  return value.toString(16).padStart(64, '0');
}

test('事件 topic 与 RocketSwap V2 一致', () => {
  assert.equal(
    TOPIC_SWAP,
    '0xd78ad95fa46c994b6551d0da85fc275fe613ce37657fb8d5e3d130840159d822',
  );
  assert.equal(
    TOPIC_SYNC,
    '0x1c411e9a96e071241c2f21f7726b17ae89e3cab4c78be50e062b03a9fffbbad1',
  );
});

test('decodeSwapData 解析四个 Swap 数量', () => {
  const data =
    '0x' +
    word(11n) +
    word(22n) +
    word(33n) +
    word(44n);
  assert.deepEqual(decodeSwapData(data), {
    amount0In: 11n,
    amount1In: 22n,
    amount0Out: 33n,
    amount1Out: 44n,
  });
});

test('decodeSyncData / decodeReservesResult 解析储备', () => {
  const sync = '0x' + word(123456789n) + word(987654321n);
  assert.deepEqual(decodeSyncData(sync), {
    reserve0: 123456789n,
    reserve1: 987654321n,
  });
  assert.deepEqual(decodeReservesResult(sync), {
    reserve0: 123456789n,
    reserve1: 987654321n,
  });
});

test('computePoolValues：价格、流动性、FDV', () => {
  const result = computePoolValues({
    tokenReserveRaw: 100n * 10n ** 18n,
    quoteReserveRaw: 25n * 10n ** 18n,
    tokenDecimals: 18,
    quoteDecimals: 18,
    quotePrice: 1,
    tokenTotalSupply: 1000,
  });
  assert.equal(result.tokenReserve, 100);
  assert.equal(result.quoteReserve, 25);
  assert.equal(result.price, 0.25);
  assert.equal(result.liquidity, 50);
  assert.equal(result.fdv, 250);
});

test('computePoolValues：报价资产为 USDT（6 位精度）', () => {
  const result = computePoolValues({
    tokenReserveRaw: 2n * 10n ** 18n,
    quoteReserveRaw: 1000n * 10n ** 6n,
    tokenDecimals: 18,
    quoteDecimals: 6,
    quotePrice: 0.999,
    tokenTotalSupply: 10,
  });
  assert.ok(Math.abs(result.price - 499.5) < 1e-9);
  assert.ok(Math.abs(result.liquidity - 1998) < 1e-9);
  assert.ok(Math.abs(result.fdv - 4995) < 1e-9);
});

test('computePoolValues：零储备返回空价格且流动性为 0', () => {
  const result = computePoolValues({
    tokenReserveRaw: 0n,
    quoteReserveRaw: 10n ** 18n,
    tokenDecimals: 18,
    quoteDecimals: 18,
    quotePrice: 1,
    tokenTotalSupply: 100,
  });
  assert.equal(result.price, null);
  assert.equal(result.liquidity, 0);
  assert.equal(result.fdv, null);
});

test('priceStats 截取 24h 窗口并计算涨跌 / 高低', () => {
  const now = 1_000_000_000_000;
  const cutoff = now - 24 * 60 * 60 * 1000;
  const history = [
    { t: cutoff - 1, p: 1 },
    { t: cutoff + 1000, p: 2 },
    { t: cutoff + 2000, p: 3 },
    { t: now - 1000, p: 4 },
  ];
  const stats = priceStats(history, 5, cutoff);
  assert.equal(stats.base, 2);
  assert.equal(stats.change24h, 150);
  assert.equal(stats.high24h, 5);
  assert.equal(stats.low24h, 2);
});

test('历史追加、去重与裁剪', () => {
  const now = 1_000_000_000_000;
  const cutoff = now - 1000;
  let history = [
    { t: cutoff - 500, p: 1 },
    { t: cutoff, p: 2 },
  ];
  history = appendHistoryPoint(history, { t: cutoff + 100, p: 3 }, cutoff);
  history = appendHistoryPoint(history, { t: cutoff + 50, p: 4 }, cutoff);
  assert.deepEqual(history, [
    { t: cutoff, p: 2 },
    { t: cutoff + 100, p: 3 },
  ]);
  assert.deepEqual(
    pruneHistory(
      [
        { t: 1, p: 1 },
        { t: 2, p: 2 },
        { t: 3, p: 3 },
      ],
      2,
    ),
    [
      { t: 2, p: 2 },
      { t: 3, p: 3 },
    ],
  );
});

test('downsample 保留最后一个点且不超过上限', () => {
  const points = Array.from({ length: 1000 }, (_, index) => ({ t: index, p: index }));
  const result = downsample(points, 100);
  assert.equal(result.length, 100);
  assert.equal(result[result.length - 1].t, 999);
});
