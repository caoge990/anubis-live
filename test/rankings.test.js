import test from 'node:test';
import assert from 'node:assert/strict';
import { buildMetric, rankEntries } from '../server/rankings.js';

test('rankEntries：只保留正数、去重取最大并稳定排序', () => {
  const ranked = rankEntries([
    { name: 'Ethereum', value: 100 },
    { name: 'Anubis', value: 60 },
    { name: 'Base', value: 80 },
    { name: 'Tie B', value: 20 },
    { name: 'Tie A', value: 20 },
    { name: 'Ethereum', value: 90 },
    { name: 'Zero', value: 0 },
    { name: 'Bad', value: null },
  ]);
  assert.deepEqual(
    ranked.map((entry) => [entry.rank, entry.name, entry.value]),
    [
      [1, 'Ethereum', 100],
      [2, 'Base', 80],
      [3, 'Anubis', 60],
      [4, 'Tie A', 20],
      [5, 'Tie B', 20],
    ],
  );
});

test('buildMetric：返回 Anubis 排名、Top N 与收录数量', () => {
  const generatedAt = '2026-12-27T09:00:00.000Z';
  const entries = [
    { name: 'Ethereum', value: 100 },
    { name: 'Base', value: 80 },
    { name: 'Solana', value: 70 },
    { name: 'Anubis', value: 60 },
    { name: 'Bob', value: 40 },
  ];
  const metric = buildMetric('tvl', entries, 8, generatedAt, 3);
  assert.equal(metric.key, 'tvl');
  assert.equal(metric.unit, 'usd');
  assert.equal(metric.generatedAt, generatedAt);
  assert.equal(metric.rankedCount, 5);
  assert.equal(metric.trackedCount, 8);
  assert.deepEqual(metric.anubis, {
    rank: 4,
    value: 60,
    percentile: 80,
    tiedCount: 1,
    previous: { rank: 3, name: 'Solana', value: 70 },
    next: { rank: 5, name: 'Bob', value: 40 },
    top10: null,
  });
  assert.deepEqual(metric.top, [
    { rank: 1, name: 'Ethereum', value: 100 },
    { rank: 2, name: 'Base', value: 80 },
    { rank: 3, name: 'Solana', value: 70 },
  ]);
});

test('buildMetric：缺少 Anubis 时明确报错', () => {
  assert.throws(() => buildMetric('tvl', [{ name: 'Ethereum', value: 100 }], 1, new Date().toISOString()), /no Anubis/);
});

test('buildMetric：返回百分位、相邻名次与 Top 10 门槛', () => {
  const entries = [
    { name: 'Ethereum', value: 120 },
    { name: 'Base', value: 110 },
    { name: 'Solana', value: 100 },
    { name: 'Tron', value: 90 },
    { name: 'BSC', value: 80 },
    { name: 'Arbitrum', value: 70 },
    { name: 'Polygon', value: 60 },
    { name: 'Avalanche', value: 50 },
    { name: 'Sui', value: 40 },
    { name: 'Injective', value: 30 },
    { name: 'Arc', value: 25 },
    { name: 'Anubis', value: 20 },
    { name: 'Bitcoin', value: 15 },
    { name: 'Tie', value: 15 },
  ];
  const metric = buildMetric('dex24h', entries, 14, '2026-12-27T10:00:00.000Z', 20);
  assert.equal(metric.rankedCount, 14);
  assert.equal(metric.anubis.rank, 12);
  assert.equal(metric.anubis.percentile, 85.7);
  assert.equal(metric.anubis.tiedCount, 1);
  assert.deepEqual(metric.anubis.previous, { rank: 11, name: 'Arc', value: 25 });
  assert.deepEqual(metric.anubis.next, { rank: 13, name: 'Bitcoin', value: 15 });
  assert.deepEqual(metric.anubis.top10, { rank: 10, name: 'Injective', value: 30 });
  assert.equal(metric.top.length, 14);
});
