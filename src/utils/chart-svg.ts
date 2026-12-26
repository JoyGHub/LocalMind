import type { EffectiveTheme } from '../services/theme.service';

export function sanitizeExportFileName(title: string, extension: string, fallback = 'chart'): string {
  const slug = String(title || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  return `${slug || fallback}.${extension.replace(/^\./, '')}`;
}

export function downloadTextFile(content: string, fileName: string, mimeType: string): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * Clones a rendered SVG element, resolves CSS custom properties (`var(--lm-*)`) to concrete
 * color strings so the exported SVG/PNG renders identically in external viewers, and injects
 * a matching theme background rectangle.
 */
export function buildStandaloneSvgString(
  svgEl: SVGSVGElement,
  theme: EffectiveTheme,
  options?: { title?: string; backgroundColor?: string },
): string {
  const clone = svgEl.cloneNode(true) as SVGSVGElement;
  const viewBoxAttr = clone.getAttribute('viewBox');
  let width = svgEl.clientWidth || 720;
  let height = svgEl.clientHeight || 420;
  if (viewBoxAttr) {
    const parts = viewBoxAttr.split(/[\s,]+/).map(Number);
    if (parts.length === 4 && parts[2] > 0 && parts[3] > 0) {
      width = parts[2];
      height = parts[3];
    }
  }

  clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  clone.setAttribute('width', String(width));
  clone.setAttribute('height', String(height));
  clone.setAttribute('viewBox', `0 0 ${width} ${height}`);

  const computedRoot =
    typeof window !== 'undefined' && typeof window.getComputedStyle === 'function'
      ? window.getComputedStyle(document.documentElement)
      : null;

  const fallbackTokens: Record<string, string> =
    theme === 'dark'
      ? {
          '--lm-settings-card-bg': '#22211f',
          '--lm-settings-nested-bg': '#2a2826',
          '--lm-settings-divider': '#2c2b29',
          '--lm-settings-card-border': '#2e2d2b',
          '--lm-text-primary': '#d4d0ca',
          '--lm-text-secondary': '#a6a19b',
          '--lm-text-muted': '#948f89',
          '--lm-accent-primary': '#6e58b5',
          '--lm-accent-text': '#b2a1e8',
          '--lm-status-success': '#6bc28b',
          '--lm-status-danger': '#de7a7a',
          '--lm-status-warning': '#d9ae68',
          '--lm-status-info': '#7eaad4',
        }
      : {
          '--lm-settings-card-bg': '#ffffff',
          '--lm-settings-nested-bg': '#f6f6f8',
          '--lm-settings-divider': '#ececee',
          '--lm-settings-card-border': '#e6e6e9',
          '--lm-text-primary': '#1a1a1a',
          '--lm-text-secondary': '#4a4a4a',
          '--lm-text-muted': '#6b6b6b',
          '--lm-accent-primary': '#633cff',
          '--lm-accent-text': '#6d28d9',
          '--lm-status-success': '#22c55e',
          '--lm-status-danger': '#ef4444',
          '--lm-status-warning': '#d97706',
          '--lm-status-info': '#2563eb',
        };

  const resolveVarString = (raw: string): string =>
    raw.replace(/var\(\s*(--[a-zA-Z0-9_-]+)(?:\s*,\s*([^)]+))?\)/g, (_m, varName: string, fallback?: string) => {
      const fromDoc = computedRoot?.getPropertyValue(varName)?.trim();
      if (fromDoc) return fromDoc;
      if (fallbackTokens[varName]) return fallbackTokens[varName];
      return fallback?.trim() || '#888888';
    });

  const bgColor =
    options?.backgroundColor ||
    resolveVarString('var(--lm-settings-card-bg)') ||
    (theme === 'dark' ? '#22211f' : '#ffffff');

  // Insert solid background rect as first child
  const bgRect = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
  bgRect.setAttribute('x', '0');
  bgRect.setAttribute('y', '0');
  bgRect.setAttribute('width', String(width));
  bgRect.setAttribute('height', String(height));
  bgRect.setAttribute('fill', bgColor);
  bgRect.setAttribute('rx', '10');
  clone.insertBefore(bgRect, clone.firstChild);

  if (options?.title) {
    const titleEl = document.createElementNS('http://www.w3.org/2000/svg', 'title');
    titleEl.textContent = options.title;
    clone.insertBefore(titleEl, clone.firstChild);
  }

  // Inline resolved CSS vars across attributes & styles
  const allElements = [clone, ...Array.from(clone.querySelectorAll('*'))];
  for (const el of allElements) {
    for (const attr of Array.from(el.attributes)) {
      if (attr.value.includes('var(')) {
        el.setAttribute(attr.name, resolveVarString(attr.value));
      }
    }
    if (el.tagName.toLowerCase() === 'text' && !el.getAttribute('font-family')) {
      el.setAttribute('font-family', 'system-ui, -apple-system, BlinkMacSystemFont, sans-serif');
    }
  }

  return new XMLSerializer().serializeToString(clone);
}

export function exportSvgElementAsSvg(svgEl: SVGSVGElement, title: string, theme: EffectiveTheme): void {
  const svgString = buildStandaloneSvgString(svgEl, theme, { title });
  downloadTextFile(svgString, sanitizeExportFileName(title, 'svg'), 'image/svg+xml;charset=utf-8');
}

export async function exportSvgElementAsPng(
  svgEl: SVGSVGElement,
  title: string,
  theme: EffectiveTheme,
  scale = 2,
): Promise<void> {
  const svgString = buildStandaloneSvgString(svgEl, theme, { title });
  const viewBoxAttr = svgEl.getAttribute('viewBox');
  let width = svgEl.clientWidth || 720;
  let height = svgEl.clientHeight || 420;
  if (viewBoxAttr) {
    const parts = viewBoxAttr.split(/[\s,]+/).map(Number);
    if (parts.length === 4 && parts[2] > 0 && parts[3] > 0) {
      width = parts[2];
      height = parts[3];
    }
  }

  const blob = new Blob([svgString], { type: 'image/svg+xml;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = () => reject(new Error('Failed to rasterize SVG image'));
      image.src = url;
    });
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(width * scale);
    canvas.height = Math.round(height * scale);
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D context unavailable');
    ctx.scale(scale, scale);
    ctx.drawImage(img, 0, 0, width, height);

    const pngUrl = canvas.toDataURL('image/png');
    const link = document.createElement('a');
    link.href = pngUrl;
    link.download = sanitizeExportFileName(title, 'png');
    document.body.appendChild(link);
    link.click();
    link.remove();
  } finally {
    URL.revokeObjectURL(url);
  }
}

export function exportCanvasElementAsPng(canvasEl: HTMLCanvasElement, title: string): void {
  const pngUrl = canvasEl.toDataURL('image/png');
  const link = document.createElement('a');
  link.href = pngUrl;
  link.download = sanitizeExportFileName(title, 'png', 'math-plot');
  document.body.appendChild(link);
  link.click();
  link.remove();
}
