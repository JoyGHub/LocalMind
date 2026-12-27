import { marked, Renderer } from 'marked';
import katex from 'katex';
import hljs from 'highlight.js';
import DOMPurify from 'dompurify';
import { collectPrecedingCodeContext, parseCodeFenceInfo, resolveCodeFileName } from '../utils/code-filename';
import { formatCodeBlockLinesHtml } from '../utils/code-lines';

const ALLOWED_LINK_SCHEMES = new Set(['http:', 'https:', 'mailto:']);
const SAFE_DATA_IMAGE_PREFIXES = [
  'data:image/png;base64,',
  'data:image/jpeg;base64,',
  'data:image/jpg;base64,',
  'data:image/webp;base64,',
  'data:image/gif;base64,',
];

export interface MarkdownRenderOptions {
  /**
   * Render code blocks as lightweight, non-interactive `<pre><code>` blocks
   * without copy/download chrome (used inside thinking/work-summary traces).
   */
  plainCodeBlocks?: boolean;
}

const BASE_DOMPURIFY_CONFIG = {
  USE_PROFILES: { html: true, mathMl: true },
  FORBID_TAGS: [
    'script',
    'iframe',
    'object',
    'embed',
    'form',
    'input',
    'textarea',
    'button',
    'style',
    'base',
    'meta',
    'link',
    'svg',
    'foreignObject',
  ],
};

const DOMPURIFY_CONFIG = {
  ...BASE_DOMPURIFY_CONFIG,
  ADD_TAGS: ['localmind-code-download', 'sl-copy-button'],
  ADD_ATTR: ['code', 'extension', 'filename', 'value', 'hoist', 'target', 'rel', 'aria-hidden', 'data-katex-placeholder'],
};

const DOMPURIFY_PLAIN_CONFIG = {
  ...BASE_DOMPURIFY_CONFIG,
  ADD_ATTR: ['target', 'rel', 'aria-hidden', 'data-katex-placeholder'],
};

export function escapeHtml(value: string): string {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function isAllowedHref(rawHref: string): { allowed: boolean; external: boolean } {
  const trimmed = rawHref.trim();
  if (!trimmed) return { allowed: false, external: false };
  if (trimmed.startsWith('#')) return { allowed: true, external: false };

  // Reject control characters or whitespace tricks before protocol parsing
  const normalized = trimmed.replace(/[\u0000-\u001F\u007F]+/g, '');
  try {
    const parsed = new URL(normalized, 'https://localmind.invalid');
    if (parsed.origin === 'https://localmind.invalid' && !normalized.includes(':')) {
      // Relative path
      return { allowed: true, external: false };
    }
    if (!ALLOWED_LINK_SCHEMES.has(parsed.protocol.toLowerCase())) {
      return { allowed: false, external: false };
    }
    const isExternal = parsed.protocol.toLowerCase() === 'http:' || parsed.protocol.toLowerCase() === 'https:';
    return { allowed: true, external: isExternal };
  } catch {
    return { allowed: false, external: false };
  }
}

function isAllowedImageSrc(rawSrc: string): boolean {
  const trimmed = rawSrc.trim();
  if (!trimmed) return false;
  const lower = trimmed.toLowerCase();
  if (SAFE_DATA_IMAGE_PREFIXES.some(prefix => lower.startsWith(prefix))) {
    return true;
  }
  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) {
    return true;
  }
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

const FALLBACK_FORBIDDEN_WITH_CONTENT = new Set([
  'script',
  'style',
  'iframe',
  'object',
  'embed',
  'svg',
  'foreignobject',
  'noscript',
  'template',
  'title',
  'textarea',
]);

const FALLBACK_ALLOWED_TAGS = new Set([
  'a', 'abbr', 'b', 'blockquote', 'br', 'caption', 'code', 'col', 'colgroup',
  'dd', 'del', 'details', 'dfn', 'div', 'dl', 'dt', 'em', 'figcaption', 'figure',
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'hr', 'i', 'img', 'ins', 'kbd', 'li',
  'mark', 'ol', 'p', 'pre', 'q', 'rp', 'rt', 'ruby', 's', 'samp', 'section',
  'small', 'span', 'strong', 'sub', 'summary', 'sup', 'table', 'tbody', 'td',
  'tfoot', 'th', 'thead', 'time', 'tr', 'u', 'ul', 'var', 'wbr',
  // MathML tags emitted by KaTeX
  'math', 'semantics', 'mrow', 'mi', 'mn', 'mo', 'ms', 'mspace', 'mtext',
  'msup', 'msub', 'msubsup', 'mfrac', 'msqrt', 'mroot', 'mover', 'munder',
  'munderover', 'mtable', 'mtr', 'mtd', 'annotation', 'mpadded', 'mphantom',
  'menclose', 'mstyle', 'merror',
  // App custom elements
  'localmind-code-download', 'sl-copy-button',
]);

const FALLBACK_ALLOWED_ATTRS = new Set([
  'href', 'src', 'alt', 'title', 'class', 'id', 'target', 'rel', 'style',
  'aria-hidden', 'aria-label', 'role', 'colspan', 'rowspan', 'align', 'open',
  'start', 'type', 'width', 'height', 'encoding', 'xmlns', 'mathvariant',
  'stretchy', 'fence', 'separator', 'lspace', 'rspace', 'accent', 'displaystyle',
  'scriptlevel', 'columnalign', 'rowspacing', 'columnspacing',
  // Custom element attributes
  'code', 'extension', 'filename', 'value', 'hoist', 'data-katex-placeholder',
]);

const FALLBACK_INTERACTIVE_CODE_TAGS = new Set(['localmind-code-download', 'sl-copy-button']);

function sanitizeNodeAttributes(node: Element): void {
  const tagName = node.tagName ? node.tagName.toLowerCase() : '';

  if (tagName === 'a') {
    const href = node.getAttribute('href');
    if (href !== null) {
      const check = isAllowedHref(href);
      if (!check.allowed) {
        node.removeAttribute('href');
        node.removeAttribute('target');
        node.removeAttribute('rel');
      } else if (check.external) {
        node.setAttribute('target', '_blank');
        node.setAttribute('rel', 'noopener noreferrer');
      }
    }
  }

  if (tagName === 'img') {
    const src = node.getAttribute('src');
    if (src !== null && !isAllowedImageSrc(src)) {
      node.removeAttribute('src');
    }
  }
}

function sanitizeFallbackHtml(rawHtml: string, plainCodeBlocks = false): string {
  if (typeof document === 'undefined') {
    return escapeHtml(rawHtml);
  }
  const container = document.createElement('div');
  container.innerHTML = rawHtml;

  const walk = (parent: Node) => {
    const children = Array.from(parent.childNodes);
    for (const child of children) {
      if (child.nodeType === 8) {
        // Strip HTML comments
        parent.removeChild(child);
        continue;
      }
      if (child.nodeType !== 1) continue;

      const el = child as Element;
      const tag = el.tagName.toLowerCase();

      if (FALLBACK_FORBIDDEN_WITH_CONTENT.has(tag)) {
        parent.removeChild(el);
        continue;
      }

      walk(el);

      if (!FALLBACK_ALLOWED_TAGS.has(tag) || (plainCodeBlocks && FALLBACK_INTERACTIVE_CODE_TAGS.has(tag))) {
        while (el.firstChild) {
          parent.insertBefore(el.firstChild, el);
        }
        parent.removeChild(el);
        continue;
      }

      for (const attr of Array.from(el.attributes)) {
        const name = attr.name.toLowerCase();
        if (name.startsWith('on') || !FALLBACK_ALLOWED_ATTRS.has(name)) {
          el.removeAttribute(attr.name);
        } else if (name === 'style' && /expression\s*\(|url\s*\(|@import|javascript:/i.test(attr.value)) {
          el.removeAttribute(attr.name);
        }
      }

      sanitizeNodeAttributes(el);
    }
  };

  walk(container);
  return container.innerHTML;
}

export class MarkdownService {
  static initialized = false;
  private static hooksRegistered = false;
  private static renderSeq = 0;
  private static activeMathBlocks: Map<string, string> | null = null;
  private static activeMathNonce = '';
  private static activePlainCodeBlocks = false;
  private static activeCodeContextMap: WeakMap<object, string> | null = null;

  private static registerDomPurifyHooks() {
    if (this.hooksRegistered || typeof DOMPurify?.addHook !== 'function') {
      return;
    }

    DOMPurify.addHook('afterSanitizeAttributes', node => {
      sanitizeNodeAttributes(node);
    });

    this.hooksRegistered = true;
  }

  private static renderMathToken(token: { text?: string; raw?: string; display?: boolean }, isBlock: boolean): string {
    try {
      const katexHtml = katex.renderToString(String(token?.text ?? ''), {
        displayMode: Boolean(token?.display),
        throwOnError: false,
        trust: false,
        strict: false,
      });

      if (this.activeMathBlocks) {
        const key = `${this.activeMathNonce}-${this.activeMathBlocks.size}`;
        this.activeMathBlocks.set(key, katexHtml);
        return isBlock ? `<div data-katex-placeholder="${key}"></div>\n` : `<span data-katex-placeholder="${key}"></span>`;
      }

      return katexHtml;
    } catch {
      return escapeHtml(String(token?.raw ?? ''));
    }
  }

  static initialize() {
    if (this.initialized) {
      return;
    }

    this.registerDomPurifyHooks();

    const renderer = new Renderer();

    const blockMathExtension = {
      name: 'blockMath',
      level: 'block' as const,
      start(src: string) {
        const match = src.match(/(?:^|\n)[ \t]*(?:\$\$|\\\[)/);
        if (!match || match.index === undefined) {
          return undefined;
        }
        return match.index + (match[0].startsWith('\n') ? 1 : 0);
      },
      tokenizer(src: string) {
        const dollarMatch = src.match(/^[ \t]*\$\$([\s\S]+?)\$\$[ \t]*(?:\n+|$)/);
        if (dollarMatch && dollarMatch[1].trim()) {
          return {
            type: 'blockMath',
            raw: dollarMatch[0],
            text: dollarMatch[1].trim(),
            display: true,
          };
        }

        const bracketMatch = src.match(/^[ \t]*\\\[([\s\S]+?)\\\][ \t]*(?:\n+|$)/);
        if (bracketMatch && bracketMatch[1].trim()) {
          return {
            type: 'blockMath',
            raw: bracketMatch[0],
            text: bracketMatch[1].trim(),
            display: true,
          };
        }

        return undefined;
      },
      renderer(token: any) {
        return MarkdownService.renderMathToken(token, true);
      },
    };

    const inlineMathExtension = {
      name: 'inlineMath',
      level: 'inline' as const,
      start(src: string) {
        const match = src.match(/\$|\\\(|\\\[/);
        return match?.index;
      },
      tokenizer(src: string) {
        const doubleDollar = src.match(/^\$\$([\s\S]+?)\$\$/);
        if (doubleDollar && doubleDollar[1].trim()) {
          return {
            type: 'inlineMath',
            raw: doubleDollar[0],
            text: doubleDollar[1].trim(),
            display: true,
          };
        }

        const bracket = src.match(/^\\\[([\s\S]+?)\\\]/);
        if (bracket && bracket[1].trim()) {
          return {
            type: 'inlineMath',
            raw: bracket[0],
            text: bracket[1].trim(),
            display: true,
          };
        }

        const paren = src.match(/^\\\(([\s\S]+?)\\\)/);
        if (paren && paren[1].trim()) {
          return {
            type: 'inlineMath',
            raw: paren[0],
            text: paren[1].trim(),
            display: false,
          };
        }

        // Guard against currency values like "$5 and $10" or "$5-$10"
        const singleDollar = src.match(/^\$(?!\$)(?!\s)((?:\\.|[^$\\\n])+?)(?<!\s)\$(?!\d)/);
        if (singleDollar && singleDollar[1].trim()) {
          return {
            type: 'inlineMath',
            raw: singleDollar[0],
            text: singleDollar[1].trim(),
            display: false,
          };
        }

        return undefined;
      },
      renderer(token: any) {
        return MarkdownService.renderMathToken(token, false);
      },
    };

    marked.use({
      extensions: [blockMathExtension, inlineMathExtension],
    });

    renderer.code = token => {
      const { text, lang } = token;
      const parsedFence = parseCodeFenceInfo(lang);
      const safeLang = parsedFence.lang;

      if (MarkdownService.activePlainCodeBlocks) {
        return `<pre class="code-block-plain"><code>${escapeHtml(text)}</code></pre>`;
      }

      const trimmedEnd = text.replace(/\r?\n$/, '');
      let highlighted = escapeHtml(trimmedEnd);

      try {
        const validLanguage = safeLang && hljs.getLanguage(safeLang);
        highlighted = validLanguage ? hljs.highlight(trimmedEnd, { language: safeLang }).value : hljs.highlightAuto(trimmedEnd).value;
      } catch {
        highlighted = escapeHtml(trimmedEnd);
      }

      const { html: codeInnerHtml, lineCount, hasLineNumbers } = formatCodeBlockLinesHtml(highlighted, trimmedEnd);
      const precedingContext = MarkdownService.activeCodeContextMap?.get(token);
      const resolvedFile = resolveCodeFileName({
        rawLang: lang,
        lang: safeLang,
        code: text,
        precedingContext,
      });

      const encodedText = encodeURIComponent(text);
      const fileExt = safeLang || 'txt';
      const escapedCopyValue = escapeHtml(text);
      const escapedFileName = escapeHtml(resolvedFile.fileName);
      const languageClass = safeLang ? `hljs ${safeLang}` : 'hljs';
      const displayLang = safeLang || 'text';
      const lineLabel = lineCount === 1 ? '1 line' : `${lineCount} lines`;
      const preClass = hasLineNumbers ? 'code-block has-line-numbers' : 'code-block';

      return `
        <div class="code-block-container">
          <div class="code-header">
            <div class="code-header-meta">
              <span class="language-tag">${escapeHtml(displayLang)}</span>
              ${resolvedFile.isExplicit ? `<span class="code-filename" title="${escapedFileName}">${escapedFileName}</span>` : ''}
              ${lineCount > 0 ? `<span class="code-line-count">${lineLabel}</span>` : ''}
            </div>
            <div class="code-header-actions">
              <sl-copy-button value="${escapedCopyValue}" hoist></sl-copy-button>
              <localmind-code-download code="${encodedText}" extension="${fileExt}" filename="${escapedFileName}"></localmind-code-download>
            </div>
          </div>
          <pre class="${preClass}"><code class="${languageClass}">${codeInnerHtml}</code></pre>
        </div>`;
    };

    marked.setOptions({
      renderer,
    });

    this.initialized = true;
  }

  static render(markdown: string, options?: MarkdownRenderOptions): string {
    this.initialize();
    const plainCodeBlocks = Boolean(options?.plainCodeBlocks);
    const mathBlocks = new Map<string, string>();
    const nonce = `lm-katex-${++this.renderSeq}-${Math.random().toString(36).slice(2, 10)}`;
    this.activeMathBlocks = mathBlocks;
    this.activeMathNonce = nonce;
    this.activePlainCodeBlocks = plainCodeBlocks;

    let rawHtml: string;
    try {
      const tokens = marked.lexer(String(markdown ?? ''));
      this.activeCodeContextMap = plainCodeBlocks ? null : collectPrecedingCodeContext(tokens);
      rawHtml = marked.parser(tokens);
    } finally {
      this.activeMathBlocks = null;
      this.activeMathNonce = '';
      this.activePlainCodeBlocks = false;
      this.activeCodeContextMap = null;
    }

    const purifyConfig = plainCodeBlocks ? DOMPURIFY_PLAIN_CONFIG : DOMPURIFY_CONFIG;
    const sanitized = DOMPurify.isSupported
      ? DOMPurify.sanitize(rawHtml, purifyConfig)
      : sanitizeFallbackHtml(rawHtml, plainCodeBlocks);
    if (mathBlocks.size === 0) {
      return sanitized;
    }

    return sanitized.replace(
      /<(div|span)\s+data-katex-placeholder="([^"]+)"><\/\1>/g,
      (fullMatch, _tag, key: string) => mathBlocks.get(key) ?? fullMatch,
    );
  }
}
