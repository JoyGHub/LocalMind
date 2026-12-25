import { marked, Renderer } from 'marked';
import katex from 'katex';
import hljs from 'highlight.js';
import DOMPurify from 'dompurify';

const SAFE_LANG_REGEX = /^[a-z0-9_+-]+$/i;
const ALLOWED_LINK_SCHEMES = new Set(['http:', 'https:', 'mailto:']);
const SAFE_DATA_IMAGE_PREFIXES = [
  'data:image/png;base64,',
  'data:image/jpeg;base64,',
  'data:image/jpg;base64,',
  'data:image/webp;base64,',
  'data:image/gif;base64,',
];

const DOMPURIFY_CONFIG = {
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
  ADD_TAGS: ['localmind-code-download', 'sl-copy-button'],
  ADD_ATTR: ['code', 'extension', 'value', 'target', 'rel', 'aria-hidden'],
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
  'code', 'extension', 'value',
]);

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

function sanitizeFallbackHtml(rawHtml: string): string {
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

      if (!FALLBACK_ALLOWED_TAGS.has(tag)) {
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

  private static registerDomPurifyHooks() {
    if (this.hooksRegistered || typeof DOMPurify?.addHook !== 'function') {
      return;
    }

    DOMPurify.addHook('afterSanitizeAttributes', node => {
      sanitizeNodeAttributes(node);
    });

    this.hooksRegistered = true;
  }

  static initialize() {
    if (this.initialized) {
      return;
    }

    this.registerDomPurifyHooks();

    const renderer = new Renderer();

    const mathExtension = {
      name: 'math',
      level: 'inline',
      start(src: string) {
        return src.indexOf('$');
      },
      tokenizer(src: string) {
        const match = src.match(/^\$+([^$]+)\$+/);

        if (!match) {
          return;
        }

        return {
          type: 'math',
          raw: match[0],
          text: match[1].trim(),
          display: match[0].startsWith('$$'),
        };
      },
      renderer(token: any) {
        try {
          return katex.renderToString(token.text, {
            displayMode: token.display,
            throwOnError: false,
            trust: false,
          });
        } catch {
          return escapeHtml(String(token?.raw ?? ''));
        }
      },
    };

    marked.use({
      extensions: [mathExtension],
    });

    renderer.code = ({ text, lang }) => {
      const rawLang = typeof lang === 'string' ? lang.trim().split(/\s+/)[0] || '' : '';
      const safeLang = SAFE_LANG_REGEX.test(rawLang) ? rawLang : '';
      let highlighted = escapeHtml(text);

      try {
        const validLanguage = safeLang && hljs.getLanguage(safeLang);
        highlighted = validLanguage ? hljs.highlight(text, { language: safeLang }).value : hljs.highlightAuto(text).value;
      } catch {
        highlighted = escapeHtml(text);
      }

      const encodedText = encodeURIComponent(text);
      const fileExt = safeLang || 'txt';
      const escapedCopyValue = escapeHtml(text);
      const languageClass = safeLang ? `hljs ${safeLang}` : 'hljs';

      return `
        <div class="code-block-container">
          <div class="code-header">
            <span class="language-tag">${escapeHtml(safeLang)}</span>
            <div style="display: flex; gap: 4px;">
              <localmind-code-download code="${encodedText}" extension="${fileExt}"></localmind-code-download>
              <sl-copy-button value="${escapedCopyValue}"></sl-copy-button>
            </div>
          </div>
          <pre class="code-block"><code class="${languageClass}">${highlighted}</code></pre>
        </div>`;
    };

    marked.setOptions({
      renderer,
    });

    this.initialized = true;
  }

  static render(markdown: string): string {
    this.initialize();
    const rawHtml = marked.parse(String(markdown ?? '')).toString();
    if (DOMPurify.isSupported) {
      return DOMPurify.sanitize(rawHtml, DOMPURIFY_CONFIG);
    }
    return sanitizeFallbackHtml(rawHtml);
  }
}
