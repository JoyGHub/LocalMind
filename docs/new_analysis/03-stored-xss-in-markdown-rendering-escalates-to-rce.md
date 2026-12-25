# Stored XSS via Unsanitized Markdown & Code Block Rendering (Escalates to Host RCE)

- **Severity:** Critical
- **Category:** Stored Cross-Site Scripting (XSS) -> Local Remote Code Execution (CWE-79)
- **Affected Files:**
  - `src/services/markdown.service.ts` (lines 36–45, 51–74, 82–85)
  - `src/components/localmind-message/localmind-message.tsx` (line 143)
  - `src/components/localmind-message/localmind-compaction-divider/localmind-compaction-divider.tsx` (line 87)

---

## Summary

Assistant responses and conversation compaction summaries are rendered from Markdown into raw HTML via `MarkdownService.render()` and injected directly into the DOM using `innerHTML` with **no HTML sanitization** (even though `dompurify` is already installed in `package.json`). Because JavaScript executing inside LocalMind's frontend origin (`http://localhost:3333`) passes local-origin checks on the Flask backend, any XSS immediately escalates to **arbitrary local Python/JavaScript host code execution** and **complete API key & chat history theft**.

---

## Root Cause

1. **No Output Sanitization (`src/services/markdown.service.ts:82-85`):**
   - `MarkdownService.render()` returns `marked.parse(markdown).toString()` directly without calling `DOMPurify.sanitize()`.
   - `marked` v18 passes inline raw HTML elements, event handler attributes, `<iframe>` elements, and dangerous URL schemes (`javascript:`, `data:`) straight through to the rendered HTML string.
2. **Unsafe Interpolation in Custom Code Renderer (`src/services/markdown.service.ts:51-74`):**
   - The `lang` token (`language` and `fileExt`) is interpolated unescaped into `<span class="language-tag">${language}</span>`, `extension="${fileExt}"`, and `<code class="hljs ${language}">`, allowing attribute/tag breakout via crafted fenced code block info strings.
   - `text.replace(/"/g, '&quot;')` (line 69) fails to escape `&`, `<`, `>`, and `'`, allowing attribute/markup corruption inside `<sl-copy-button>`.
   - If `hljs.highlight()` or `hljs.highlightAuto()` throws an exception, `highlighted` falls back to raw unescaped `text` inside `<code>${highlighted}</code>`.
3. **Unescaped Fallback in Math Extension (`src/services/markdown.service.ts:36-45`):**
   - When `katex.renderToString()` throws, the `catch` block returns raw unescaped `token.raw` directly into the HTML stream.
4. **Stored Persistence Across Two Render Sinks:**
   - Rendered HTML is assigned to `innerHTML` in both `localmind-message.tsx:143` and `localmind-compaction-divider.tsx:87`. Because messages and compaction summaries are persisted in IndexedDB (`LocalMindDB`), malicious payloads persist and re-execute every time the conversation is viewed.

---

## Security Impact

- **Direct Escalation to Host RCE:** Script running in `http://localhost:3333` automatically satisfies `_is_local_request_origin()` on `http://localhost:5000/api/tools/execute_code` and `POST /api/tools/install_code_module`, enabling silent execution of arbitrary Python/Node code on the user's machine.
- **Complete Credential Theft:** Script in the LocalMind origin can read `localStorage.getItem('localmind_user_settings')` and steal every stored plaintext API key (`ollamaCloudApiKey`, `serpapiApiKey`, `webSearchApiKeys` for Tavily/Brave/Serper/SearXNG).
- **Private Data Exfiltration:** Script has full read/write access to IndexedDB (`LocalMindDB`: all conversations, saved memories, project sources) and local backend file/image endpoints.
- **Triggerable via Untrusted Content:** Indirect prompt injection from a fetched web page, search result, or uploaded file can cause the LLM to emit malicious HTML/Markdown in its reply.

---

## How to Fix

### 1. Escape All Interpolated Strings in `MarkdownService` (`src/services/markdown.service.ts`)
- Add a dedicated `escapeHtml(value: string)` helper that escapes `&`, `<`, `>`, `"`, and `'`.
- In `renderer.code`:
  - Restrict `language` / `fileExt` for class names and file extensions to safe characters (e.g., `/^[a-z0-9_+-]+$/i`), and always HTML-escape display values.
  - Escape `text` with `escapeHtml(text)` for `<sl-copy-button value="...">` and for the `highlighted` fallback when `hljs` throws.
- In `mathExtension.renderer`:
  - Return `escapeHtml(token.raw)` in the `catch` block.
  - Configure KaTeX with `trust: false` (explicitly disallowing `\url`, `\href`, `\htmlClass`, `\htmlStyle`, etc.).

### 2. Sanitize Final HTML Output with `DOMPurify`
- Sanitize the full output of `MarkdownService.render()` with `DOMPurify.sanitize(rawHtml, config)`:
  - Explicitly forbid dangerous elements: `FORBID_TAGS: ['script', 'iframe', 'object', 'embed', 'form', 'input', 'textarea', 'button', 'style', 'base', 'meta', 'link']`.
  - Allow only the specific custom web components needed by the app (`ADD_TAGS: ['localmind-code-download', 'sl-copy-button']`, `ADD_ATTR: ['code', 'extension', 'value', 'target', 'rel']`) plus standard KaTeX/MathML markup (`USE_PROFILES: { html: true, mathMl: true }`).
  - Register a `DOMPurify.addHook('afterSanitizeAttributes', ...)` hook that:
    - Validates every `<a href>` against an explicit scheme allowlist (`http:`, `https:`, `mailto:`) and removes any `href` with disallowed schemes (`javascript:`, `vbscript:`, `data:`).
    - Forces `target="_blank"` and `rel="noopener noreferrer"` on all external links.
    - Restricts `<img>` `src` attributes (or blocks external tracking images if desired in local-first mode).

### 3. Add a Strict Content Security Policy (Defense in Depth)
- Add a restrictive CSP `<meta>` tag or dev/prod server header (removing the inline theme script in `src/index.html` into an external local script file so `'unsafe-inline'` is not needed for scripts).

---

## Verification & Tests

- Create `src/services/markdown.service.spec.ts` testing that:
  - Raw HTML tags with event handlers, inline `<script>`, `<svg>`, and `<iframe>` markup are completely stripped.
  - Links using `javascript:` or `data:` schemes have their `href` removed, while valid `https://` links receive `target="_blank" rel="noopener noreferrer"`.
  - Crafted fenced code block language identifiers cannot break out of attributes or inject tags.
  - Math fallback errors and `hljs` exceptions escape raw text safely.
  - Legitimate Markdown, syntax highlighting, KaTeX equations, `<sl-copy-button>`, and `<localmind-code-download>` continue to render properly.
