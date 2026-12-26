---
name: headless-browser-testing
description: >-
  Run fast, reliable headless Chromium (Puppeteer) UI and end-to-end tests against
  LocalMind, including mocked deterministic SSE/tool workflows, Shadow DOM traversal,
  Temporary Chat vs. Regular Chat flows, and screenshot inspection. Use whenever
  verifying LocalMind frontend UI, animations, streaming states, approvals, or
  visual regressions in a real browser.
---

# Headless Browser Testing for LocalMind

Use this runbook to test LocalMind in headless Chromium without wasting turns on startup hangs, Shadow DOM pitfalls, or flaky live-model responses.

## 1. Choose the Right Test Mode

- **Mode A — Built `www/` + Mocked `:5000` API (Default for UI/state/animation tests):**
  - Fast, 100% deterministic, requires no Ollama model or Python backend, and lets you inject exact SSE chunk timings to test mid-stream states, tool approval gates, and race conditions.
  - Build once first: `npx.cmd stencil build` (produces `www/`).
  - Start from [references/harness-template.mjs](./references/harness-template.mjs).
- **Mode B — Full Stack (`npm run start`):**
  - Use only when verifying real Ollama streaming, real Python tool backends (`:5000`), or Piper TTS / faster-whisper STT (`:8000`).
  - Serves UI at `http://localhost:3333`. Note: dev mode logs one harmless CSP error from Stencil's live-reload inline script; production `www/` builds do not.

Put temporary test scripts and screenshots in your conversation scratch directory (never leave scratch scripts or screenshots in the repo root).

## 2. Puppeteer & Server Setup Rules

1. **Reuse repo Puppeteer (do not install globally or separately):**
   ```js
   import { createRequire } from 'node:module';
   const require = createRequire('d:/Projects/LocalMind/package.json');
   const puppeteer = require('puppeteer');
   ```
2. **Check port `5000` before starting a mock API server** (PowerShell):
   ```powershell
   Get-NetTCPConnection -LocalPort 5000 -State Listen -ErrorAction SilentlyContinue
   ```
3. **Bind the mock API server to all local interfaces (`server.listen(5000)` — omit `'127.0.0.1'`):**
   - On Windows, `http://localhost:5000` may resolve to IPv6 `::1` first. Omitting the host binds both IPv4 and IPv6 cleanly.
   - Always include CORS headers (`Access-Control-Allow-Origin: *`, `Access-Control-Allow-Headers: Content-Type, X-LocalMind-Token`, `Access-Control-Allow-Methods: GET, POST, PUT, DELETE, OPTIONS`) and respond `204` to `OPTIONS`.
4. **Serve `www/` on `http://localhost:<ephemeral-port>` and stub `/assets/runtime-config.js`:**
   - Return `window.__LOCALMIND_API_TOKEN__ = "test-token";` for `/assets/runtime-config.js` so `api-auth.ts` attaches `X-LocalMind-Token` without 404s.
5. **Minimum mock API routes required for clean startup:**
   - `GET /api/models` → `{ models: [{ model, name, size, digest, modified_at, details }] }`
   - `POST /api/show` → `{ capabilities: ['tools', 'thinking'], model_info: { 'general.context_length': 32768 } }`
   - `GET /api/secrets` → `{ secrets: {} }`
   - `GET /api/cloud/pricing` and `GET /api/cloud/balance` → `{}`
   - `POST /api/chat` → `Content-Type: text/event-stream` emitting `data: {...}\n\n` chunks ending with `done: true`
6. **Always clean up in `finally`:** Close `browser`, the static server, and the mock API server so port `5000` is never left occupied.

## 3. Critical Startup & State Gotchas

- **Stub `Notification.requestPermission` before `page.goto()`:**
  `localmind-app.initializeLocalMind()` awaits `NotificationService.requestPermission()` before `applyDefaultModel()`. Without stubbing, headless Chromium can hang startup:
  ```js
  await page.evaluateOnNewDocument(() => {
    if ('Notification' in window) {
      Notification.requestPermission = () => Promise.resolve('denied');
    }
  });
  ```
- **Wait for BOTH splash removal AND `.selected-name` before sending prompts:**
  Do **not** wait only for `localmind-composer` or `composer.shadowRoot.textContent.includes(model)` — `<sl-option>` renders before `applyDefaultModel()` finishes. Wait until:
  ```js
  const app = document.querySelector('localmind-app');
  const hasSplash = Boolean(app?.shadowRoot?.querySelector('localmind-splash'));
  const selected =
    app?.shadowRoot?.querySelector('localmind-composer')?.shadowRoot?.querySelector('.selected-name')?.textContent || '';
  return !hasSplash && selected.includes('test-model:latest');
  ```
- **Do NOT open `LocalMindDB` with raw `indexedDB.open()` while the page is loaded:**
  Dexie holds an open connection and raw `indexedDB.open()` calls frequently hang with Puppeteer `ProtocolError: Promise was collected`. Rely on defaults (`codeExecutionEnabled: true`, `codeExecutionSandboxMode: 'wasm'`, `saveMemories: true`, `readMemories: true`) or toggle settings through the Settings UI.
- **Test `execute_code` with `language: 'javascript'` in default WASM mode:**
  JavaScript runs locally in a Web Worker in ~10 ms with zero network downloads. Python in WASM downloads Pyodide on first run.
- **Key multi-turn `/api/chat` mocks on the latest user message, not prior tool history:**
  Remember that earlier turns remain in `parsed.messages` across follow-up prompts in the same conversation.

## 4. Shadow DOM & Interaction Recipes

Almost all `localmind-*` components use Shadow DOM. Traverse `.shadowRoot` explicitly.

- **Send a prompt through the real composer** (do **not** dispatch `promptEvent` directly on `localmind-app`; `@Listen('promptEvent')` expects it bubbling from `localmind-composer`):
  ```js
  await page.evaluate((text) => {
    const composer = document.querySelector('localmind-app').shadowRoot.querySelector('localmind-composer');
    const ta = composer.shadowRoot.querySelector('textarea');
    ta.focus();
    ta.value = text;
    ta.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
  }, promptText);
  await new Promise(r => setTimeout(r, 120)); // wait for Stencil async render
  await page.evaluate(() => {
    const composer = document.querySelector('localmind-app').shadowRoot.querySelector('localmind-composer');
    const btn = composer.shadowRoot.querySelector('.send-button');
    (btn?.shadowRoot?.querySelector('button') || btn)?.click();
  });
  ```
- **Never use `querySelector('localmind-message')` to grab an assistant message:**
  The first `localmind-message` is always the **user** bubble. Filter explicitly:
  ```js
  const assistantMessages = Array.from(
    document.querySelector('localmind-app').shadowRoot.querySelectorAll('localmind-message'),
  ).filter(m => m.shadowRoot?.querySelector('.assistant-message'));
  ```
- **Common Shadow DOM selectors:**
  - Temporary chat toggle: `app.shadowRoot.querySelector('.temp-chat-toggle')` (`aria-pressed="true"` when active)
  - Pending placeholder: `app.shadowRoot.querySelectorAll('.agent-status-placeholder')`
  - Work summary: `msg.shadowRoot.querySelector('localmind-work-summary').shadowRoot`
    - Expand/collapse header: `.work-header` | chevron: `.work-header > .chevron`
    - Status ticker: `localmind-agent-status` → `.shadowRoot.querySelector('.layer.current')` / `.layer.exit`
    - Steps: `.step` → `.step-row, .step-text-row`
  - Interactive cards (rendered inside `.interactive-call-item` outside summary):
    - `localmind-question-card` → `.question-option`, `.decide-option`, `.custom-answer`
    - `localmind-code-execution` → `.approve-btn`, `.deny-btn`, `.approval-warning`
    - `localmind-tool-approval-card` → `.approve-btn`, `.deny-btn`, `.approval-warning`, `.approval-title`
  - Final answer content: `msg.shadowRoot.querySelectorAll('.assistant-response-content')`

## 5. Verification Checklist

1. **Test animations & timing accurately:**
   - To verify **mid-stream** guards (cards hidden while streaming, future unstarted tools hidden), emit SSE chunks with 400–700 ms spacing and poll Shadow DOM every 60–100 ms.
   - To capture **settled** screenshots, wait ~260 ms after state changes so the ticker swipe (`130ms` exit / `180ms` enter with `70ms` delay) and grid collapse (`220ms`) finish.
2. **Check network & console errors smartly:**
   - Monitor `page.on('requestfailed')` and assert **zero** failed `/assets/shoelace/icons/*.svg` requests.
   - If `:8000` (TTS/Whisper FastAPI) is not running, a single startup fetch error to `http://localhost:8000/api/transcribe/status` is expected and harmless.
3. **Inspect screenshots visually:**
   - Always capture PNG screenshots of key states (paused cards, expanded steps, final settled bubble, Temporary Chat vs. Regular Chat) and view them with `read_file` to catch layout, clipping, alignment, or icon glitches that DOM text assertions miss.
