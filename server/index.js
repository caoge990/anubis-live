import { createServer } from 'node:http';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Collector } from './collector.js';
import { RankingService } from './rankings.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const PUBLIC_DIR = path.join(ROOT, 'public');
const CONFIG_PATH = process.env.ANUBIS_LIVE_CONFIG
  ? path.resolve(process.env.ANUBIS_LIVE_CONFIG)
  : path.join(ROOT, 'config', 'app.json');
const CACHE_PATH = process.env.ANUBIS_LIVE_CACHE
  ? path.resolve(process.env.ANUBIS_LIVE_CACHE)
  : path.join(ROOT, 'data', 'cache.json');
const RANKINGS_CACHE_PATH = process.env.ANUBIS_LIVE_RANKINGS_CACHE
  ? path.resolve(process.env.ANUBIS_LIVE_RANKINGS_CACHE)
  : path.join(ROOT, 'data', 'rankings.json');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

const STATIC_FILES = {
  '/': 'index.html',
  '/index.html': 'index.html',
  '/app.js': 'app.js',
  '/styles.css': 'styles.css',
  '/format.js': 'format.js',
  '/theme-init.js': 'theme-init.js',
  '/theme.js': 'theme.js',
  '/theme-light.css': 'theme-light.css',
  '/theme-tech.css': 'theme-tech.css',
  '/rankings-ui.js': 'rankings-ui.js',
  '/rankings.css': 'rankings.css',
  '/mobile': 'mobile.html',
  '/mobile/': 'mobile.html',
  '/mobile.html': 'mobile.html',
  '/mobile.css': 'mobile.css',
  '/mobile.js': 'mobile.js',
  '/favicon.svg': 'favicon.svg',
};

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
  'Content-Security-Policy':
    "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; font-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
};

function json(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store, max-age=0',
    'Content-Length': Buffer.byteLength(body),
    ...SECURITY_HEADERS,
  });
  res.end(body);
}

async function main() {
  let config;
  try {
    config = JSON.parse(await fs.readFile(CONFIG_PATH, 'utf8'));
  } catch (error) {
    console.error(`无法读取配置 ${CONFIG_PATH}: ${error.message}`);
    process.exit(1);
  }

  const host = process.env.HOST || config.server?.host || '127.0.0.1';
  const port = Number(process.env.PORT || config.server?.port || 8787);
  const collector = new Collector({
    config,
    cacheFile: CACHE_PATH,
    logger: console,
  });
  const rankingService = new RankingService({
    cacheFile: RANKINGS_CACHE_PATH,
    logger: console,
  });

  const clients = new Set();
  function sseWrite(res, event, data) {
    if (res.writableEnded) return;
    try {
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    } catch {
      clients.delete(res);
    }
  }
  function broadcast(event, data) {
    for (const client of clients) sseWrite(client, event, data);
  }

  collector.on('snapshot', (snapshot) => broadcast('snapshot', snapshot));
  collector.on('live', (live) => broadcast('live', live));
  collector.on('progress', (progress) => broadcast('progress', progress));

  function handleSse(req, res) {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
      ...SECURITY_HEADERS,
    });
    res.write('retry: 3000\n\n');
    clients.add(res);
    sseWrite(res, 'snapshot', collector.getSnapshot());
    req.on('close', () => {
      clients.delete(res);
      res.end();
    });
    res.on('error', () => {
      clients.delete(res);
    });
  }

  async function serveStatic(pathname, res, method) {
    let file = null;
    if (pathname === '/favicon.ico') {
      res.writeHead(204);
      res.end();
      return;
    }
    if (Object.prototype.hasOwnProperty.call(STATIC_FILES, pathname)) {
      file = STATIC_FILES[pathname];
    }
    if (!file) {
      res.writeHead(404, {
        'Content-Type': 'text/plain; charset=utf-8',
        ...SECURITY_HEADERS,
      });
      res.end('404 Not Found');
      return;
    }
    try {
      const body = await fs.readFile(path.join(PUBLIC_DIR, file));
      res.writeHead(200, {
        'Content-Type': MIME[path.extname(file)] || 'application/octet-stream',
        'Cache-Control': 'no-cache',
        'Content-Length': body.length,
        ...SECURITY_HEADERS,
      });
      if (method === 'HEAD') res.end();
      else res.end(body);
    } catch (error) {
      res.writeHead(404, {
        'Content-Type': 'text/plain; charset=utf-8',
        ...SECURITY_HEADERS,
      });
      res.end('404 Not Found');
    }
  }

  const server = createServer(async (req, res) => {
    const method = req.method || 'GET';
    let url;
    try {
      url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    } catch {
      res.writeHead(400);
      res.end('Bad Request');
      return;
    }
    let pathname;
    try {
      pathname = decodeURIComponent(url.pathname);
    } catch {
      res.writeHead(400);
      res.end("Bad Request");
      return;
    }

    if (method !== 'GET' && method !== 'HEAD') {
      json(res, 405, { error: 'Method Not Allowed' });
      return;
    }
    if (pathname === '/api/stream') {
      handleSse(req, res);
      return;
    }
    if (pathname === '/api/snapshot') {
      json(res, 200, collector.getSnapshot());
      return;
    }
    if (pathname === '/api/live') {
      json(res, 200, collector.getLive());
      return;
    }
    if (pathname === '/api/rankings') {
      json(res, 200, rankingService.getPayload());
      return;
    }
    if (pathname === '/api/health') {
      json(res, 200, {
        ok: true,
        uptimeSeconds: Math.round(process.uptime()),
        status: collector._status?.() || 'unknown',
        ready: collector.ready,
        warming: collector.warming,
        hasData: collector.hasData,
        progress: collector.progress,
        health: collector.health,
        clients: clients.size,
        rankings: rankingService.getHealth(),
        serverTime: new Date().toISOString(),
      });
      return;
    }
    if (pathname.startsWith('/api/')) {
      json(res, 404, { error: 'Not Found' });
      return;
    }
    if (
      pathname === '/' &&
      !url.searchParams.has('desktop') &&
      /Mobi|Android|iPhone|iPad|iPod/i.test(String(req.headers['user-agent'] || ''))
    ) {
      const mobileQuery = new URLSearchParams(url.searchParams);
      mobileQuery.delete('desktop');
      const query = mobileQuery.toString();
      res.writeHead(302, {
        Location: '/mobile' + (query ? `?${query}` : ''),
        'Cache-Control': 'no-store',
        'Content-Length': 0,
        ...SECURITY_HEADERS,
      });
      res.end();
      return;
    }
    await serveStatic(pathname, res, method);
  });

  server.on('error', (error) => {
    if (error.code === 'EADDRINUSE') {
      console.error(
        `端口 ${port} 已被占用。请关闭占用该端口的程序，或使用环境变量 PORT 指定其他端口，例如：`,
      );
      console.error(`  set PORT=8788 && node server\\index.js`);
    } else {
      console.error(error);
    }
    process.exit(1);
  });

  const heartbeat = setInterval(() => {
    for (const client of clients) {
      if (client.writableEnded) {
        clients.delete(client);
        continue;
      }
      try {
        client.write(': ping\n\n');
      } catch {
        clients.delete(client);
      }
    }
  }, 15000);
  heartbeat.unref?.();

  let shuttingDown = false;
  async function shutdown(signal) {
    if (shuttingDown) return;
    shuttingDown = true;
    clearInterval(heartbeat);
    console.log(`\n收到 ${signal}，正在保存缓存并退出…`);
    for (const client of clients) {
      try {
        client.end();
      } catch {
        /* ignore */
      }
    }
    clients.clear();
    rankingService.stop();
    server.close();
    try {
      await collector.stop();
    } catch (error) {
      console.error(error);
    }
    process.exit(0);
  }
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('unhandledRejection', (error) => {
    console.error('[unhandledRejection]', error);
  });
  process.on('uncaughtException', (error) => {
    console.error('[uncaughtException]', error);
  });

  server.listen(port, host, () => {
    const displayHost = host === '0.0.0.0' ? '127.0.0.1' : host;
    console.log(`\nAnubis Live 已启动：http://${displayHost}:${port}`);
    console.log(`手机版入口：http://${displayHost}:${port}/mobile`);
    if (host === '0.0.0.0') {
      const addresses = Object.values(os.networkInterfaces())
        .flat()
        .filter((item) => item && item.family === 'IPv4' && !item.internal)
        .map((item) => item.address);
      console.log('已监听所有网卡，局域网/手机可访问：');
      for (const address of addresses) {
        console.log(`  http://${address}:${port}/mobile`);
      }
    }
    console.log(`配置：${CONFIG_PATH}`);
    console.log('正在同步链上数据，首次启动约需 1–3 分钟回填 24h 主池历史（已有缓存时更快）…\n');
    collector.start().catch((error) => {
      console.error('[start]', error);
    });
    rankingService.start();
  });
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
