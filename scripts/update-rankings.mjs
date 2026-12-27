#!/usr/bin/env node
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { RankingService } from '../server/rankings.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const cacheFile = process.env.ANUBIS_LIVE_RANKINGS_CACHE
  ? path.resolve(process.env.ANUBIS_LIVE_RANKINGS_CACHE)
  : path.join(root, 'data', 'rankings.json');

const positiveInt = (value, fallback, max = 10) => {
  const number = Number(value);
  return Number.isInteger(number) && number > 0 ? Math.min(number, max) : fallback;
};
const service = new RankingService({
  cacheFile,
  logger: console,
  concurrency: positiveInt(process.env.ANUBIS_LIVE_RANKINGS_CONCURRENCY, 6, 8),
  timeoutMs: positiveInt(process.env.ANUBIS_LIVE_RANKINGS_TIMEOUT_MS, 25000, 120000),
  attempts: positiveInt(process.env.ANUBIS_LIVE_RANKINGS_ATTEMPTS, 5, 10),
  retryBaseMs: positiveInt(process.env.ANUBIS_LIVE_RANKINGS_RETRY_BASE_MS, 800, 10000),
});
try {
  const data = await service.refresh();
  console.log(`[rankings] saved ${cacheFile}`);
  for (const key of data.order) {
    const metric = data.metrics[key];
    console.log(
      `  ${metric.title}: Anubis #${metric.anubis.rank} / ${metric.rankedCount} (${metric.anubis.value})`,
    );
  }
} catch (error) {
  console.error(`[rankings] update failed: ${error.message}`);
  if (Array.isArray(error.failures)) {
    for (const failure of error.failures.slice(0, 12)) {
      console.error(`[rankings]   ${failure.name}: ${failure.error}`);
    }
    if (error.failures.length > 12) {
      console.error(`[rankings]   ... and ${error.failures.length - 12} more`);
    }
  }
  process.exitCode = 1;
}
