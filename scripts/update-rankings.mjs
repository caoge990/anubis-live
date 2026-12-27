#!/usr/bin/env node
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { RankingService } from '../server/rankings.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const cacheFile = process.env.ANUBIS_LIVE_RANKINGS_CACHE
  ? path.resolve(process.env.ANUBIS_LIVE_RANKINGS_CACHE)
  : path.join(root, 'data', 'rankings.json');

const service = new RankingService({ cacheFile, logger: console });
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
  process.exitCode = 1;
}
