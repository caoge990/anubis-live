import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const source = readFileSync(
  new URL('../public/format.js', import.meta.url),
  'utf8',
);
const context = vm.createContext({});
vm.runInContext(source, context);
const F = context.AnubisFormat;

test('代币价格：按数量级固定小数位并带千分位', () => {
  assert.equal(F.formatPrice(923.663), '$923.66');
  assert.equal(F.formatPrice(81328.9), '$81,328.90');
  assert.equal(F.formatPrice(26.541), '$26.54');
  assert.equal(F.formatPrice(0.126848), '$0.1268');
  assert.equal(F.formatPrice(0.21918), '$0.2192');
  assert.equal(F.formatPrice(null), '—');
});

test('美元金额：正式全量格式与统一两位小数', () => {
  assert.equal(F.formatUsd(4716686.65), '$4,716,686.65');
  assert.equal(F.formatUsd(193967211762.7), '$193,967,211,762.70');
  assert.equal(F.formatUsd(0), '$0.00');
  assert.equal(F.formatUsdReference(1), '$1.0000');
  assert.equal(F.formatUsdReference(0.9991), '$0.9991');
});

test('紧凑金额：固定两位小数并正确进位', () => {
  assert.equal(F.formatUsdCompact(1014065.25), '$1.01M');
  assert.equal(F.formatUsdCompact(193967211762.7), '$193.97B');
  assert.equal(F.formatUsdCompact(999999.99), '$1.00M');
  assert.equal(F.formatUsdCompact(999.99), '$999.99');
});

test('计数与数量：整数千分位、固定小数位', () => {
  assert.equal(F.formatInteger(270076715), '270,076,715');
  assert.equal(F.formatInteger(0), '0');
  assert.equal(F.formatDecimal(209997814.18, 2), '209,997,814.18');
  assert.equal(F.formatDecimal(0, 2), '0.00');
  assert.equal(F.formatCompactNumber(1370000), '1.37M');
  assert.equal(F.formatCompactNumber(999), '999');
  assert.equal(F.formatCompactNumber(0), '0');
});

test('百分比：两位小数，负号使用正式减号', () => {
  assert.equal(F.formatPercent(3.3695, 2), '3.37%');
  assert.equal(F.formatSignedPercent(0.1701, 2), '+0.17%');
  assert.equal(F.formatSignedPercent(-2.2, 2), '−2.20%');
  assert.equal(F.formatSignedPercent(0, 2), '0.00%');
});

test('时间与手续费格式', () => {
  assert.equal(F.formatDuration(1000), '1.00 s');
  assert.equal(F.formatDuration(850), '850 ms');
  assert.equal(F.formatDaiAmount(0.0002), '$0.000200');
  assert.equal(F.formatDaiAmount(0), '$0.00');
  assert.equal(F.formatDaiAmount(12.345), '$12.35');
});

test('价格坐标轴标签', () => {
  assert.equal(F.formatPriceAxis(81318.1), '$81,318');
  assert.equal(F.formatPriceAxis(923.66), '$923.66');
  assert.equal(F.formatPriceAxis(0.1268), '$0.1268');
});
