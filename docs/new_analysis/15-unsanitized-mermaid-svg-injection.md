# Unsanitized Mermaid SVG Injection into `innerHTML`

- **Severity:** High
- **Category:** Cross-Site Scripting (XSS) via SVG Injection / Outdated Sanitizer Dependency (CWE-79)
- **Affected Files:**
  - `src/services/diagram.service.ts` (lines 78–82)
  - `src/components/localmind-message/localmind-diagram-card/localmind-diagram-card.tsx` (lines 61–64)
  - `src/components/localmind-message/localmind-fullscreen-diagram/localmind-fullscreen-diagram.tsx` (lines 37–39)
  - `package.json` (line 75 — `"mermaid": "^10.9.3"`)

---

## Summary

LLM-generated Mermaid diagrams (triggered via the `render_diagram` tool) are rendered to SVG strings using an older Mermaid `10.9.3` release and injected directly into the DOM via `container.innerHTML = svg` and `this.diagramEl.innerHTML = this.svg` without defense-in-depth `DOMPurify` sanitization. Because any script execution inside LocalMind's origin immediately escalates to host RCE via `/api/tools/execute_code` and `localStorage` API key theft, unsanitized SVG injection represents a high-severity attack surface.

---

## Root Cause

1. **No Defense-in-Depth SVG Sanitization (`src/services/diagram.service.ts:78-82`):**
   - `renderDiagram()` calls `mermaid.render(id, code)` and returns the raw `svg` string directly.
   - `localmind-diagram-card.tsx:63` assigns `container.innerHTML = svg` directly.
   - `localmind-fullscreen-diagram.tsx:38` assigns `this.diagramEl.innerHTML = this.svg` for any string passed in via its `@Prop() svg` prop without sanitizing it.
2. **Reliance on Outdated Mermaid `10.9.3` Internal Sanitizer:**
   - Although `diagram.service.ts:63` configures `securityLevel: 'strict'`, Mermaid `10.9.3` is an older major release (Mermaid 11.x has shipped numerous HTML-label, `<foreignObject>`, and SVG sanitization fixes). Relying solely on Mermaid's internal sanitizer without running the app's own current `DOMPurify` (`^3.4.16`) over the output violates defense in depth.
3. **High Escalation Potential:**
   - SVG elements support `<script>`, `<foreignObject>` with arbitrary HTML, `<a xlink:href="javascript:...">`, `<animate>`, and event handlers (`onload`, `onerror`). Any bypass in Mermaid's label/directive rendering executes JavaScript in `http://localhost:3333`, which can immediately invoke `/api/tools/execute_code` and read `localStorage`.

---

## Security Impact

- **Stored XSS -> Local RCE & API Key Theft:** A prompt-injected LLM call to `render_diagram` persists `mermaidCode` inside the message attachment in IndexedDB. If a Mermaid 10.x sanitization edge case (e.g., via HTML labels, `<foreignObject>`, or CSS/link attributes) is triggered, script runs whenever the user opens the conversation or clicks fullscreen view—escalating directly to host code execution and credential theft.
- **Unvalidated Fullscreen Component Sink:** Any future caller passing untrusted markup to `<localmind-fullscreen-diagram svg={...}>` gets an immediate DOM XSS sink.

---

## How to Fix

### 1. Sanitize All Rendered SVG Output with `DOMPurify`
- In `src/services/diagram.service.ts:renderDiagram()`:
  - Pass the rendered `svg` through `DOMPurify.sanitize()` before returning it:
    ```ts
    import DOMPurify from 'dompurify';

    export function sanitizeDiagramSvg(svg: string): string {
      return DOMPurify.sanitize(svg, {
        USE_PROFILES: { svg: true, svgFilters: true, html: true },
        ADD_TAGS: ['foreignObject'],
        FORBID_TAGS: ['script', 'iframe', 'object', 'embed', 'style', 'link', 'meta'],
        FORBID_ATTR: ['onerror', 'onload', 'onclick', 'onmouseover', 'onfocus'],
      });
    }
    ```
  - Note: If Mermaid needs inline `<style>` inside `<svg>` for theming, validate or scope it carefully rather than allowing arbitrary `<style>` tags with `@import url(...)` / CSS exfiltration, OR prefer Mermaid `htmlLabels: false` so `foreignObject` + HTML profile are not needed at all (`USE_PROFILES: { svg: true, svgFilters: true }` only, which drastically shrinks the attack surface!).
- Also call `sanitizeDiagramSvg(this.svg)` inside `localmind-fullscreen-diagram.tsx:renderSvg()` so the component is safe even if invoked independently.

### 2. Upgrade Mermaid & Disable `htmlLabels` Where Possible
- Upgrade `mermaid` in `package.json` from `^10.9.3` to the latest `11.x` release to pick up upstream parser and sanitization security fixes.
- Configure `flowchart: { htmlLabels: false }` (and equivalent options where visuals remain acceptable) in `mermaid.initialize()` so node labels render as pure SVG `<text>` instead of HTML `<foreignObject>`.

---

## Verification & Tests

- Add unit tests in `src/services/diagram.service.spec.ts` verifying that:
  - Mermaid inputs containing embedded `<script>`, `<img onerror=...>`, `<a href="javascript:...">`, or `onload` handlers produce SVG output with all executable tags/attributes stripped.
  - `localmind-fullscreen-diagram` strips injected `<script>` / event handlers if passed raw malicious SVG markup.
  - Standard flowcharts, sequence diagrams, ER diagrams, and class diagrams still render cleanly in both light and dark themes.
