// Reference Puppeteer harness template for testing LocalMind (built www/ + mocked :5000 API).
// Copy to a scratch directory and customize the /api/chat stream and assertions for your scenario.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire('d:/Projects/LocalMind/package.json');
const puppeteer = require('puppeteer');

const WWW_DIR = 'd:/Projects/LocalMind/www';
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.json': 'application/json',
  '.woff2': 'font/woff2',
};

function startStaticServer() {
  return new Promise(resolve => {
    const server = http.createServer((req, res) => {
      const urlPath = (req.url || '/').split('?')[0];
      if (urlPath === '/assets/runtime-config.js') {
        res.writeHead(200, { 'Content-Type': 'application/javascript' });
        res.end('window.__LOCALMIND_API_TOKEN__ = "test-token";');
        return;
      }
      const rel = urlPath === '/' ? 'index.html' : urlPath.replace(/^\/+/, '');
      const fullPath = path.join(WWW_DIR, rel);
      if (fs.existsSync(fullPath) && fs.statSync(fullPath).isFile()) {
        const ext = path.extname(fullPath).toLowerCase();
        res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
        fs.createReadStream(fullPath).pipe(res);
      } else {
        res.writeHead(404);
        res.end('Not found');
      }
    });
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({ server, url: `http://localhost:${port}` });
    });
  });
}

function startMockApiServer(handleChat) {
  return new Promise(resolve => {
    const server = http.createServer((req, res) => {
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-LocalMind-Token');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
      if (req.method === 'OPTIONS') {
        res.writeHead(204);
        res.end();
        return;
      }

      const urlPath = (req.url || '').split('?')[0];
      let body = '';
      req.on('data', chunk => (body += chunk));
      req.on('end', () => {
        if (urlPath === '/api/models') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              models: [
                {
                  model: 'test-model:latest',
                  name: 'test-model:latest',
                  size: 4_000_000_000,
                  digest: 'sha256:test',
                  modified_at: new Date().toISOString(),
                  details: { parameter_size: '8B' },
                },
              ],
            }),
          );
          return;
        }
        if (urlPath === '/api/show') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              capabilities: ['tools', 'thinking'],
              model_info: { 'general.context_length': 32768 },
            }),
          );
          return;
        }
        if (urlPath === '/api/secrets') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ secrets: {} }));
          return;
        }
        if (urlPath === '/api/cloud/pricing' || urlPath === '/api/cloud/balance') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({}));
          return;
        }
        if (urlPath === '/api/chat') {
          const parsed = JSON.parse(body || '{}');
          res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
          handleChat(parsed, res);
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end('{}');
      });
    });
    // Omit host so both IPv4 127.0.0.1 and IPv6 ::1 localhost requests work on Windows.
    server.listen(5000, () => resolve({ server }));
  });
}

async function waitFor(fn, timeoutMs = 15000, intervalMs = 80) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const val = await fn();
    if (val) return val;
    await new Promise(r => setTimeout(r, intervalMs));
  }
  throw new Error('waitFor timed out');
}

async function waitForAppReady(page, modelName = 'test-model:latest') {
  await waitFor(
    () =>
      page.evaluate(expectedModel => {
        const app = document.querySelector('localmind-app');
        const hasSplash = Boolean(app?.shadowRoot?.querySelector('localmind-splash'));
        const selected =
          app?.shadowRoot?.querySelector('localmind-composer')?.shadowRoot?.querySelector('.selected-name')
            ?.textContent || '';
        return !hasSplash && selected.includes(expectedModel);
      }, modelName),
    15000,
  );
}

async function sendPrompt(page, text) {
  await page.evaluate(promptText => {
    const composer = document.querySelector('localmind-app').shadowRoot.querySelector('localmind-composer');
    const ta = composer.shadowRoot.querySelector('textarea');
    ta.focus();
    ta.value = promptText;
    ta.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
  }, text);
  await new Promise(r => setTimeout(r, 120));
  await page.evaluate(() => {
    const composer = document.querySelector('localmind-app').shadowRoot.querySelector('localmind-composer');
    const btn = composer.shadowRoot.querySelector('.send-button');
    (btn?.shadowRoot?.querySelector('button') || btn)?.click();
  });
}

async function main() {
  const staticSrv = await startStaticServer();
  const apiSrv = await startMockApiServer((_parsed, res) => {
    res.write(
      `data: ${JSON.stringify({
        model: 'test-model:latest',
        message: { role: 'assistant', content: 'Hello from mocked LocalMind!' },
        done: true,
      })}\n\n`,
    );
    res.end();
  });

  const browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox'] });
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 1280, height: 900 });
    await page.evaluateOnNewDocument(() => {
      if ('Notification' in window) {
        Notification.requestPermission = () => Promise.resolve('denied');
      }
    });

    const failedIcons = [];
    page.on('requestfailed', req => {
      if (req.url().includes('/icons/')) failedIcons.push(req.url());
    });

    await page.goto(staticSrv.url, { waitUntil: 'networkidle0' });
    await waitForAppReady(page);
    await sendPrompt(page, 'Hello!');

    const answer = await waitFor(() =>
      page.evaluate(() => {
        const msgs = Array.from(document.querySelector('localmind-app').shadowRoot.querySelectorAll('localmind-message'));
        const assistant = msgs.find(m => m.shadowRoot?.querySelector('.assistant-message'));
        const text = assistant?.shadowRoot?.querySelector('.assistant-response-content')?.textContent?.trim();
        return text || null;
      }),
    );

    console.log('Verified assistant answer:', answer);
    if (failedIcons.length > 0) {
      throw new Error(`Icon requests failed: ${failedIcons.join(', ')}`);
    }
  } finally {
    await browser.close();
    staticSrv.server.close();
    apiSrv.server.close();
  }
}

await main();
