#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { promises as fs } from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const PUBLIC_DIR = path.join(ROOT, 'public');
const DIST_DIR = path.join(ROOT, 'dist');
const PAGES_BASE_PATH = normalizeBase(process.env.PAGES_BASE_PATH || '/anubis-live/');
const REPO_URL = /^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/?$/.test(
  process.env.PAGES_REPO_URL || '',
)
  ? process.env.PAGES_REPO_URL
  : 'https://github.com/caoge990/anubis-live';
const BUILD_TIMEOUT_MS = Number(process.env.PAGES_BUILD_TIMEOUT_MS || 12 * 60 * 1000);

function normalizeBase(value) {
  let result = String(value || '/');
  if (!result.startsWith('/')) result = '/' + result;
  if (!result.endsWith('/')) result += '/';
  return result;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function escapeHtml(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

function formatBeijing(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '未知时间';
  const local = new Date(date.getTime() + 8 * 60 * 60 * 1000);
  const p = (number) => String(number).padStart(2, '0');
  return (
    `${local.getUTCFullYear()}-${p(local.getUTCMonth() + 1)}-${p(local.getUTCDate())} ` +
    `${p(local.getUTCHours())}:${p(local.getUTCMinutes())} 北京时间`
  );
}

async function fetchJson(url, timeoutMs = 30000) {
  const response = await fetch(url, {
    headers: { accept: 'application/json', 'cache-control': 'no-cache' },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status} ${url}`);
  return response.json();
}

async function getFreePort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

async function looksLikeAnubis(origin) {
  try {
    const health = await fetchJson(origin + '/api/health', 2500);
    return Boolean(
      health &&
        health.ok &&
        health.ready &&
        health.rankings &&
        health.rankings.ready,
    );
  } catch {
    return false;
  }
}

async function startTemporaryServer() {
  const port = Number(process.env.PAGES_PORT) || (await getFreePort());
  const origin = `http://127.0.0.1:${port}`;
  console.log(`[pages] starting temporary Anubis Live server on ${origin}`);
  const child = spawn(process.execPath, ['server/index.js'], {
    cwd: ROOT,
    env: { ...process.env, HOST: '127.0.0.1', PORT: String(port) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const tail = [];
  const wire = (stream, tag) => {
    stream.setEncoding('utf8');
    let buffer = '';
    stream.on('data', (chunk) => {
      buffer += chunk;
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() || '';
      for (const line of lines) {
        if (!line.trim()) continue;
        tail.push(`[${tag}] ${line}`);
        if (tail.length > 30) tail.shift();
        if (process.env.PAGES_BUILD_VERBOSE === '1') console.log(`[${tag}] ${line}`);
      }
    });
    stream.on('end', () => {
      if (buffer.trim()) tail.push(`[${tag}] ${buffer}`);
    });
  };
  wire(child.stdout, 'server');
  wire(child.stderr, 'server:err');
  child.tail = tail;
  return { child, origin };
}

async function stopTemporaryServer(child) {
  if (!child || child.exitCode !== null) return;
  try {
    child.kill('SIGTERM');
    await Promise.race([once(child, 'exit'), sleep(15000)]);
    if (child.exitCode === null) child.kill('SIGKILL');
  } catch {
    try {
      child.kill('SIGKILL');
    } catch {
      /* ignore */
    }
  }
}

async function waitForReady(origin, child) {
  const started = Date.now();
  let lastLine = '';
  while (Date.now() - started < BUILD_TIMEOUT_MS) {
    if (child && child.exitCode !== null) {
      throw new Error(
        `temporary server exited early (code ${child.exitCode})\n${(child.tail || []).join('\n')}`,
      );
    }
    try {
      const health = await fetchJson(origin + '/api/health', 8000);
      const line =
        `status=${health.status} ready=${health.ready} warming=${health.warming} ` +
        `hasData=${health.hasData} rankingsReady=${health.rankings?.ready} ` +
        `progress=${health.progress?.percent ?? '?'}%`;
      if (line !== lastLine) {
        console.log('[pages] ' + line);
        lastLine = line;
      }
      if (health.ok && health.ready && health.rankings && health.rankings.ready) {
        return health;
      }
    } catch (error) {
      if (Date.now() - started > 20000 && (Date.now() - started) % 15000 < 2000) {
        console.log(`[pages] waiting for local snapshot server: ${error.message}`);
      }
    }
    await sleep(2000);
  }
  throw new Error(
    `timed out after ${Math.round(BUILD_TIMEOUT_MS / 1000)}s waiting for snapshot server\n` +
      (child && child.tail ? child.tail.join('\n') : ''),
  );
}

function rewriteHtml(source, role, banner) {
  let html = source;
  const htmlOpening =
    role === 'desktop'
      ? /<html lang="zh-CN" data-theme="tech">/
      : /<html lang="zh-CN" data-theme="tech">/;
  if (!htmlOpening.test(html)) throw new Error(`Unexpected <html> opening for ${role}`);
  html = html.replace(htmlOpening, `<html lang="zh-CN" data-theme="tech" data-static-page="${role}">`);

  // GitHub Pages project sites live under /<repo>/. Convert root-relative
  // asset and navigation URLs to the project base before adding our own tags.
  html = html.replace(/\b(href|src)="\/(?!\/)([^"]*)"/g, (match, attribute, rest) => {
    if (attribute === 'href' && rest === 'mobile') {
      return `href="${PAGES_BASE_PATH}mobile/"`;
    }
    return `${attribute}="${PAGES_BASE_PATH}${rest}"`;
  });

  html = html.replace(
    '</title>',
    `</title>\n    <link rel="stylesheet" href="${PAGES_BASE_PATH}static-mode.css" />\n` +
      `    <script src="${PAGES_BASE_PATH}static-config.js"></script>\n` +
      `    <script src="${PAGES_BASE_PATH}static-shim.js"></script>`,
  );

  const replacements =
    role === 'desktop'
      ? [
          ['<body>', `<body>\n    ${banner}`],
          ['<title>Anubis Live · 链上实时脉搏</title>', '<title>Anubis Live · 链上脉搏 · 静态快照</title>'],
          ['<p class="eyebrow">REAL-TIME ON-CHAIN INTELLIGENCE</p>', '<p class="eyebrow">ON-CHAIN INTELLIGENCE · SNAPSHOT</p>'],
          ['<h1>Anubis 链上实时脉搏</h1>', '<h1>Anubis 链上脉搏</h1>'],
          ['<p class="page-sub">主网运行数据与 RocketSwap 主池，重点展示 AiLGNS 与 LGNS 的实时价格、成交额和流动性。</p>', '<p class="page-sub">主网数据快照与 RocketSwap 主池，展示 AiLGNS 与 LGNS 的最新快照价格、成交额和流动性。</p>'],
          ['<span class="chip chip-quiet">本地服务 · 自动刷新</span>', '<span class="chip chip-quiet">GitHub Pages · 静态快照</span>'],
          ['<span>Anubis Live · 本地只读实时监控</span>', '<span>Anubis Live · GitHub Pages 静态快照</span>'],
        ]
      : [
          ['<body class="m-app">', `<body class="m-app">\n    ${banner}`],
          ['<title>Anubis Live · 手机版</title>', '<title>Anubis Live · 手机版 · 静态快照</title>'],
          ['<p class="m-eyebrow">REAL-TIME ON-CHAIN MONITOR</p>', '<p class="m-eyebrow">ON-CHAIN MONITOR · SNAPSHOT</p>'],
          ['<p>主网实时数据 · RocketSwap 核心主池 · 手机版</p>', '<p>主网数据快照 · RocketSwap 核心主池 · 手机版</p>'],
          ['<span>Anubis Live · 手机版</span>', '<span>Anubis Live · 手机版 · 静态快照</span>'],
        ];
  for (const [from, to] of replacements) {
    if (!html.includes(from)) {
      console.warn(`[pages] optional source copy not found (${role}): ${from.slice(0, 70)}`);
      continue;
    }
    html = html.replace(from, to);
  }
  return html;
}

async function buildSite(snapshot, rankings) {
  const generatedAt = new Date().toISOString();
  const snapshotTime = snapshot.serverTime || generatedAt;
  const banner =
    '<div class="static-banner" role="note">' +
    '<strong>GitHub Pages 静态快照</strong>' +
    `<span class="static-banner-time">数据时间：${escapeHtml(formatBeijing(snapshotTime))}</span>` +
    '<span class="static-banner-note">由 GitHub Actions 定时刷新 · 非实时服务端</span>' +
    `<a href="${escapeHtml(REPO_URL)}" target="_blank" rel="noopener noreferrer">源码仓库 <span aria-hidden="true">↗</span></a>` +
    '</div>';

  await fs.rm(DIST_DIR, { recursive: true, force: true });
  await fs.cp(PUBLIC_DIR, DIST_DIR, { recursive: true });
  await fs.mkdir(path.join(DIST_DIR, 'api'), { recursive: true });
  await fs.mkdir(path.join(DIST_DIR, 'mobile'), { recursive: true });

  const indexSource = await fs.readFile(path.join(PUBLIC_DIR, 'index.html'), 'utf8');
  const mobileSource = await fs.readFile(path.join(PUBLIC_DIR, 'mobile.html'), 'utf8');
  await fs.writeFile(path.join(DIST_DIR, 'index.html'), rewriteHtml(indexSource, 'desktop', banner), 'utf8');
  await fs.writeFile(path.join(DIST_DIR, 'mobile', 'index.html'), rewriteHtml(mobileSource, 'mobile', banner), 'utf8');
  await fs.rm(path.join(DIST_DIR, 'mobile.html'), { force: true });

  await fs.writeFile(path.join(DIST_DIR, 'api', 'snapshot.json'), JSON.stringify(snapshot), 'utf8');
  await fs.writeFile(path.join(DIST_DIR, 'api', 'rankings.json'), JSON.stringify(rankings), 'utf8');

  const staticConfig = {
    mode: 'github-pages',
    base: PAGES_BASE_PATH,
    generatedAt,
    snapshotTime,
    rankingGeneratedAt: rankings.generatedAt || null,
  };
  await fs.writeFile(
    path.join(DIST_DIR, 'static-config.js'),
    'window.ANUBIS_STATIC = ' + JSON.stringify(staticConfig) + ';\n',
    'utf8',
  );
  await fs.writeFile(path.join(DIST_DIR, '.nojekyll'), '', 'utf8');
  await fs.writeFile(
    path.join(DIST_DIR, 'deploy-info.json'),
    JSON.stringify(
      {
        ...staticConfig,
        snapshotStatus: snapshot.status,
        snapshotReady: snapshot.ready,
        snapshotSource: snapshot.hasData,
        tokens: Array.isArray(snapshot.tokens) ? snapshot.tokens.length : null,
        rankingMetrics: rankings.order || null,
        tvlRank: rankings.metrics?.tvl?.anubis?.rank ?? null,
      },
      null,
      2,
    ) + '\n',
    'utf8',
  );
  return { generatedAt, snapshotTime, banner };
}

let temporary = null;
try {
  let origin = process.env.PAGES_SOURCE_URL || '';
  if (!origin) {
    if (process.env.PAGES_BUILD_TEMP_SERVER === '1') {
      temporary = await startTemporaryServer();
      origin = temporary.origin;
    } else {
      origin = 'http://127.0.0.1:8787';
      if (await looksLikeAnubis(origin)) {
        console.log(`[pages] using the already-running local server at ${origin}`);
      } else {
        temporary = await startTemporaryServer();
        origin = temporary.origin;
      }
    }
  }

  console.log(`[pages] waiting for data from ${origin}`);
  await waitForReady(origin, temporary && temporary.child);
  const snapshot = await fetchJson(origin + '/api/snapshot', 60000);
  const rankings = await fetchJson(origin + '/api/rankings', 30000);
  if (!snapshot || snapshot.hasData !== true) throw new Error('snapshot has no data');
  if (!rankings || rankings.ready !== true) throw new Error('rankings are not ready');

  if (temporary) await stopTemporaryServer(temporary.child);
  temporary = null;

  const result = await buildSite(snapshot, rankings);
  console.log(`[pages] built ${DIST_DIR}`);
  console.log(
    `[pages] snapshot=${result.snapshotTime} tokens=${snapshot.tokens?.length ?? '?'} ` +
      `tvlRank=${rankings.metrics?.tvl?.anubis?.rank ?? '?'} base=${PAGES_BASE_PATH}`,
  );
} catch (error) {
  console.error('[pages] build failed:', error.message);
  if (temporary && temporary.child?.tail?.length) {
    console.error(temporary.child.tail.join('\n'));
  }
  process.exitCode = 1;
} finally {
  if (temporary) await stopTemporaryServer(temporary.child);
}
