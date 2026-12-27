#!/usr/bin/env node
/**
 * 检查配置中每个代币在 RocketSwap V2 的 DAI / USDT 直连池，
 * 按稳定币侧深度排序，帮助定位流动性迁移后的新主池。
 *
 * 用法：
 *   npm run scan-pools
 *   node scripts/find-pools.mjs --token 0x... --symbol NEW [--decimals 18]
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { RpcClient } from '../server/rpc.js';
import {
  SELECTOR,
  decodeAddressResult,
  decodeUintResult,
  hexToBigInt,
} from '../server/metrics.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const CONFIG_PATH = path.join(ROOT, 'config', 'app.json');
const GET_PAIR = '0xe6a43905';
const ZERO = '0x0000000000000000000000000000000000000000';

function padAddress(address) {
  return address.toLowerCase().replace(/^0x/, '').padStart(64, '0');
}

function formatUnits(raw, decimals) {
  return Number(raw) / 10 ** decimals;
}

function compact(value) {
  if (!Number.isFinite(value)) return '—';
  return new Intl.NumberFormat('en-US', {
    notation: 'compact',
    maximumFractionDigits: 2,
  }).format(value);
}

function readArgs(argv) {
  const result = {};
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--token') result.token = argv[++index];
    else if (arg === '--symbol') result.symbol = argv[++index];
    else if (arg === '--decimals') result.decimals = Number(argv[++index]);
  }
  return result;
}

async function main() {
  const config = JSON.parse(await fs.readFile(CONFIG_PATH, 'utf8'));
  const args = readArgs(process.argv.slice(2));
  if (!config.dex?.factory) {
    throw new Error('config/app.json 缺少 dex.factory');
  }
  const rpc = new RpcClient(config.chain.rpcUrls);
  let tokens;

  if (args.token) {
    if (!/^0x[0-9a-fA-F]{40}$/.test(args.token)) {
      throw new Error('--token 地址格式无效');
    }
    let decimals = args.decimals;
    if (!Number.isFinite(decimals)) {
      const raw = await rpc.call(args.token, SELECTOR.decimals);
      decimals = Number(decodeUintResult(raw));
    }
    tokens = [
      {
        id: args.symbol || 'TOKEN',
        symbol: args.symbol || 'TOKEN',
        address: args.token,
        decimals,
        pool: { address: '', quote: '' },
      },
    ];
  } else {
    tokens = config.tokens;
  }

  const quotes = Object.entries(config.quotes);
  const pairCalls = [];
  for (const token of tokens) {
    for (const [quoteKey, quote] of quotes) {
      pairCalls.push({
        method: 'eth_call',
        params: [
          {
            to: config.dex.factory,
            data: GET_PAIR + padAddress(token.address) + padAddress(quote.address),
          },
          'latest',
        ],
      });
    }
  }
  const pairResults = await rpc.batch(pairCalls);
  const candidates = [];
  let cursor = 0;
  for (const token of tokens) {
    for (const [quoteKey, quote] of quotes) {
      const pair = decodeAddressResult(pairResults[cursor]);
      cursor += 1;
      if (!pair || pair === ZERO) continue;
      candidates.push({ token, quoteKey, quote, pair });
    }
  }
  if (!candidates.length) {
    console.log('未找到任何 DAI / USDT 直连池。');
    return;
  }

  const stateCalls = [];
  for (const candidate of candidates) {
    stateCalls.push(
      {
        method: 'eth_call',
        params: [{ to: candidate.pair, data: SELECTOR.token0 }, 'latest'],
      },
      {
        method: 'eth_call',
        params: [{ to: candidate.pair, data: SELECTOR.getReserves }, 'latest'],
      },
    );
  }
  const stateResults = await rpc.batch(stateCalls);
  let stateCursor = 0;
  for (const candidate of candidates) {
    const token0 = decodeAddressResult(stateResults[stateCursor]);
    const reservesHex = stateResults[stateCursor + 1];
    stateCursor += 2;
    const body = reservesHex.slice(2);
    const reserve0 = hexToBigInt('0x' + body.slice(0, 64));
    const reserve1 = hexToBigInt('0x' + body.slice(64, 128));
    const tokenIs0 = token0 === candidate.token.address.toLowerCase();
    const tokenRaw = tokenIs0 ? reserve0 : reserve1;
    const quoteRaw = tokenIs0 ? reserve1 : reserve0;
    const tokenReserve = formatUnits(tokenRaw, candidate.token.decimals);
    const quoteReserve = formatUnits(quoteRaw, candidate.quote.decimals);
    candidate.tokenReserve = tokenReserve;
    candidate.quoteReserve = quoteReserve;
    candidate.price = tokenReserve > 0 ? quoteReserve / tokenReserve : null;
    candidate.liquidity = quoteReserve * 2;
    candidate.isCurrent =
      String(candidate.token.pool?.address || '').toLowerCase() ===
      candidate.pair.toLowerCase();
  }

  for (const token of tokens) {
    console.log(`\n=== ${token.symbol} · ${token.address} ===`);
    const list = candidates
      .filter((candidate) => candidate.token.id === token.id)
      .sort((a, b) => b.liquidity - a.liquidity);
    if (!list.length) {
      console.log('  无 DAI / USDT 直连池');
      continue;
    }
    for (const item of list) {
      console.log(
        [
          item.isCurrent ? '★ 当前主池' : '  候选池  ',
          item.pair,
          item.quoteKey.padEnd(4),
          '流动性≈$' + compact(item.liquidity),
          '价格≈$' + (item.price === null ? '—' : item.price.toPrecision(8)),
          `储备 ${compact(item.tokenReserve)} / ${compact(item.quoteReserve)}`,
        ].join('  '),
      );
    }
  }
}

main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
