import DOMPurify from 'dompurify';
import { getActiveEffectiveTheme, type EffectiveTheme } from './theme.service';
import { escapeHtml } from './markdown.service';

interface MermaidApi {
  initialize: (config: Record<string, unknown>) => void;
  parse: (code: string) => Promise<unknown>;
  render: (id: string, code: string) => Promise<{ svg: string }>;
}

declare global {
  interface Window {
    mermaid?: MermaidApi;
  }
}

let mermaidPromise: Promise<MermaidApi> | undefined;
let initializedTheme: EffectiveTheme | null = null;
let svgHooksRegistered = false;

const DIAGRAM_SVG_DOMPURIFY_CONFIG = {
  USE_PROFILES: { svg: true, svgFilters: true },
  ADD_TAGS: ['style'],
  FORBID_TAGS: [
    'script',
    'iframe',
    'object',
    'embed',
    'foreignObject',
    'link',
    'meta',
    'base',
    'form',
    'input',
    'textarea',
    'button',
    'animate',
    'set',
    'animateTransform',
    'animateMotion',
  ],
  FORBID_ATTR: [
    'onerror',
    'onload',
    'onclick',
    'onmouseover',
    'onmouseout',
    'onmouseenter',
    'onmouseleave',
    'onfocus',
    'onblur',
    'onpointerdown',
    'onpointerup',
    'onanimationstart',
    'onbegin',
    'onend',
    'onrepeat',
  ],
};

const FALLBACK_FORBIDDEN_SVG_TAGS = new Set([
  'script',
  'iframe',
  'object',
  'embed',
  'foreignobject',
  'link',
  'meta',
  'base',
  'form',
  'input',
  'textarea',
  'button',
  'animate',
  'set',
  'animatetransform',
  'animatemotion',
]);

const FALLBACK_ALLOWED_SVG_TAGS = new Set([
  'svg', 'g', 'path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon',
  'text', 'tspan', 'textPath', 'textpath', 'defs', 'marker', 'clipPath', 'clippath',
  'mask', 'pattern', 'linearGradient', 'lineargradient', 'radialGradient', 'radialgradient',
  'stop', 'filter', 'feBlend', 'feblend', 'feColorMatrix', 'fecolormatrix',
  'feComponentTransfer', 'fecomponenttransfer', 'feComposite', 'fecomposite',
  'feDropShadow', 'fedropshadow', 'feFlood', 'feflood', 'feGaussianBlur', 'fegaussianblur',
  'feMerge', 'femerge', 'feMergeNode', 'femergenode', 'feOffset', 'feoffset',
  'symbol', 'use', 'title', 'desc', 'a', 'style', 'switch',
]);

function sanitizeInlineCss(rawCss: string): string {
  // Strip @import, CSS expressions, javascript: URLs, and any external url(...) references,
  // preserving only safe local fragment references such as url(#arrowhead).
  return String(rawCss || '')
    .replace(/@import\b[^;]*;?/gi, '')
    .replace(/expression\s*\([^)]*\)/gi, '')
    .replace(/javascript\s*:/gi, '')
    .replace(/vbscript\s*:/gi, '')
    .replace(/url\(\s*(['"]?)([^)'"]+)\1\s*\)/gi, (match, _quote, target) => {
      const trimmed = String(target || '').trim();
      return trimmed.startsWith('#') ? match : 'none';
    });
}

function isSafeSvgHref(rawHref: string, tagName: string): boolean {
  const trimmed = rawHref.trim().replace(/[\u0000-\u001F\u007F]+/g, '');
  if (!trimmed) return false;
  if (trimmed.startsWith('#')) return true;
  if (tagName !== 'a') {
    // <use>, <image>, etc. may only reference local fragments (#id)
    return false;
  }
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function sanitizeSvgElementAttributes(el: Element): void {
  const tag = el.tagName ? el.tagName.toLowerCase() : '';
  if (tag === 'style') {
    el.textContent = sanitizeInlineCss(el.textContent || '');
  }

  for (const attr of Array.from(el.attributes)) {
    const name = attr.name.toLowerCase();
    if (name.startsWith('on')) {
      el.removeAttribute(attr.name);
      continue;
    }
    if (name === 'style') {
      const cleanedStyle = sanitizeInlineCss(attr.value);
      el.setAttribute(attr.name, cleanedStyle);
      continue;
    }
    if (name === 'href' || name === 'xlink:href') {
      if (!isSafeSvgHref(attr.value, tag)) {
        el.removeAttribute(attr.name);
      } else if (tag === 'a' && !attr.value.trim().startsWith('#')) {
        el.setAttribute('target', '_blank');
        el.setAttribute('rel', 'noopener noreferrer');
      }
    }
  }
}

function sanitizeDiagramSvgFallback(rawSvg: string): string {
  if (typeof document === 'undefined') {
    return escapeHtml(rawSvg);
  }
  const container = document.createElement('div');
  container.innerHTML = rawSvg;

  const walk = (parent: Node) => {
    for (const child of Array.from(parent.childNodes)) {
      if (child.nodeType === 8) {
        parent.removeChild(child);
        continue;
      }
      if (child.nodeType !== 1) continue;

      const el = child as Element;
      const tag = el.tagName.toLowerCase();
      if (FALLBACK_FORBIDDEN_SVG_TAGS.has(tag) || !FALLBACK_ALLOWED_SVG_TAGS.has(tag)) {
        parent.removeChild(el);
        continue;
      }
      sanitizeSvgElementAttributes(el);
      walk(el);
    }
  };

  walk(container);
  return container.innerHTML;
}

function ensureSvgDomPurifyHook(): void {
  if (svgHooksRegistered || typeof DOMPurify?.addHook !== 'function') {
    return;
  }
  DOMPurify.addHook('uponSanitizeElement', (node, data) => {
    if (data.tagName === 'style' && node && typeof node.textContent === 'string') {
      node.textContent = sanitizeInlineCss(node.textContent);
    }
  });
  DOMPurify.addHook('afterSanitizeAttributes', node => {
    if (!node || typeof (node as Element).tagName !== 'string') return;
    const el = node as Element;
    const tag = el.tagName.toLowerCase();
    if (tag === 'svg' || el.namespaceURI === 'http://www.w3.org/2000/svg' || FALLBACK_ALLOWED_SVG_TAGS.has(tag)) {
      sanitizeSvgElementAttributes(el);
    }
  });
  svgHooksRegistered = true;
}

export function sanitizeDiagramSvg(svg: string): string {
  const raw = String(svg ?? '');
  if (!raw.trim()) return '';
  if (DOMPurify.isSupported) {
    ensureSvgDomPurifyHook();
    return DOMPurify.sanitize(raw, DIAGRAM_SVG_DOMPURIFY_CONFIG);
  }
  return sanitizeDiagramSvgFallback(raw);
}

function getMermaidThemeVariables(theme: EffectiveTheme) {
  if (theme === 'dark') {
    return {
      darkMode: true,
      background: '#252423',
      primaryColor: '#2d2b2a',
      primaryTextColor: '#d4d0ca',
      primaryBorderColor: '#b2a1e8',
      lineColor: '#9f8cd8',
      secondaryColor: '#252423',
      secondaryTextColor: '#d4d0ca',
      secondaryBorderColor: '#4c4946',
      tertiaryColor: '#1e1d1c',
      tertiaryTextColor: '#d4d0ca',
      tertiaryBorderColor: '#3a3836',
      textColor: '#d4d0ca',
      nodeTextColor: '#d4d0ca',
      mainBkg: '#2d2b2a',
      nodeBorder: '#b2a1e8',
      clusterBkg: '#1e1d1c',
      clusterBorder: '#3a3836',
      edgeLabelBackground: '#252423',
      titleColor: '#d4d0ca',
      actorBkg: '#2d2b2a',
      actorBorder: '#b2a1e8',
      actorTextColor: '#d4d0ca',
      actorLineColor: '#4c4946',
      signalColor: '#a6a19b',
      signalTextColor: '#d4d0ca',
      labelBoxBkgColor: '#252423',
      labelBoxBorderColor: '#3a3836',
      labelTextColor: '#d4d0ca',
      noteBkgColor: '#2d2b2a',
      noteBorderColor: '#4c4946',
      noteTextColor: '#d4d0ca',
    };
  }

  return {
    darkMode: false,
    background: '#ffffff',
    primaryColor: '#f0f4fa',
    primaryTextColor: '#414141',
    primaryBorderColor: '#8c61ff',
    lineColor: '#7850dc',
    secondaryColor: '#f1ecff',
    tertiaryColor: '#ffffff',
  };
}

function loadMermaidAsset(): Promise<MermaidApi> {
  if (typeof window !== 'undefined' && window.mermaid) {
    return Promise.resolve(window.mermaid);
  }
  if (typeof document === 'undefined') {
    return Promise.reject(new Error('Mermaid rendering requires a browser DOM environment.'));
  }

  return new Promise<MermaidApi>((resolve, reject) => {
    const scriptUrl = new URL('assets/mermaid.min.js', document.baseURI || window.location.href).toString();
    const existing = document.querySelector<HTMLScriptElement>('script[data-localmind-mermaid="true"]');
    if (existing) {
      if (window.mermaid) {
        resolve(window.mermaid);
        return;
      }
      existing.addEventListener('load', () => {
        if (window.mermaid) resolve(window.mermaid);
        else reject(new Error('Mermaid script loaded without initializing window.mermaid.'));
      });
      existing.addEventListener('error', () => reject(new Error('Failed to load Mermaid script.')));
      return;
    }

    const script = document.createElement('script');
    script.src = scriptUrl;
    script.async = true;
    script.dataset.localmindMermaid = 'true';
    script.onload = () => {
      if (window.mermaid) {
        resolve(window.mermaid);
      } else {
        reject(new Error('Mermaid script loaded without initializing window.mermaid.'));
      }
    };
    script.onerror = () => {
      script.remove();
      mermaidPromise = undefined;
      reject(new Error('Failed to load Mermaid diagram runtime.'));
    };
    document.head.appendChild(script);
  });
}

async function getMermaid(): Promise<MermaidApi> {
  const effectiveTheme = getActiveEffectiveTheme();
  mermaidPromise ??= loadMermaidAsset();
  const mermaid = await mermaidPromise;

  if (initializedTheme !== effectiveTheme) {
    mermaid.initialize({
      startOnLoad: false,
      securityLevel: 'strict',
      htmlLabels: false,
      flowchart: {
        htmlLabels: false,
      },
      theme: 'base',
      themeVariables: getMermaidThemeVariables(effectiveTheme),
    });
    initializedTheme = effectiveTheme;
  }

  return mermaid;
}

export async function validateDiagram(code: string): Promise<void> {
  const mermaid = await getMermaid();
  await mermaid.parse(code);
}

export async function renderDiagram(code: string, id: string): Promise<string> {
  const mermaid = await getMermaid();
  const { svg } = await mermaid.render(id, code);
  return sanitizeDiagramSvg(svg);
}
