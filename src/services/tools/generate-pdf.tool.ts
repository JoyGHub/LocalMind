import { marked } from 'marked';
import DOMPurify from 'dompurify';
import type { PdfAttachment } from '../../types/interfaces';
import { formatBytes } from '../../utils/utils';
import { toImageDataUri } from '../../utils/conversation-images';
import { settingsState } from '../settings.service';
import type { ToolDefinition, ToolExecutionContext } from './tool.interface';

const PDF_API_URL = 'http://localhost:5000/api/pdf/generate';

export interface GeneratePdfArgs {
  mode?: 'blank' | 'markdown' | 'html';
  content?: string;
  html?: string;
  css?: string;
  pages?: number;
  filename?: string;
  page_size?: string | { width: string | number; height: string | number };
  orientation?: 'portrait' | 'landscape';
  margins?:
    | string
    | number
    | {
        top?: string | number;
        right?: string | number;
        bottom?: string | number;
        left?: string | number;
      };
  print_background?: boolean;
}

interface BackendPdfResponse {
  status?: string;
  fileName?: string;
  storedFileName?: string;
  url?: string;
  sizeBytes?: number;
  pageCount?: number;
  warnings?: string[];
  error?: string;
}

function enhanceMarkdownHtml(rawHtml: string): string {
  if (typeof DOMParser === 'undefined') return rawHtml;
  const doc = new DOMParser().parseFromString(`<body>${rawHtml}</body>`, 'text/html');
  doc.body.querySelectorAll('blockquote').forEach(bq => {
    const first = bq.querySelector('p');
    if (!first) return;
    const match = first.innerHTML.match(/^\s*\[!(NOTE|TIP|WARNING|IMPORTANT)\]\s*(<br\s*\/?>|\n)?/i);
    if (!match) return;
    const kind = match[1].toLowerCase();
    first.innerHTML = first.innerHTML.slice(match[0].length);
    if (!first.textContent?.trim()) first.remove();

    const box = doc.createElement('div');
    box.className = `lm-callout lm-callout-${kind}`;
    box.innerHTML = `<div class="lm-callout-title">${kind}</div>${bq.innerHTML}`;
    bq.replaceWith(box);
  });
  return doc.body.innerHTML;
}

async function markdownToHtml(markdown: string): Promise<string> {
  const withMarkers = markdown
    .replace(/^\s*<!--\s*pagebreak\s*-->\s*$/gim, '\n<div class="lm-page-break"></div>\n')
    .replace(/^\s*<!--\s*blankpage\s*-->\s*$/gim, '\n<div class="lm-blank-page"></div>\n');
  const parsed = await marked.parse(withMarkers, { gfm: true, breaks: false });
  const sanitized = DOMPurify.sanitize(parsed, {
    ADD_TAGS: ['div'],
    ADD_ATTR: ['class', 'href', 'src', 'alt', 'title', 'target'],
  });
  return enhanceMarkdownHtml(sanitized);
}

function buildConversationImageMap(context?: ToolExecutionContext): Record<string, string> {
  const map: Record<string, string> = {};
  if (Array.isArray(context?.conversationImages)) {
    for (const entry of context.conversationImages) {
      const raw = typeof entry.imageData === 'string' ? entry.imageData.trim() : '';
      const value =
        raw.startsWith('/api/') || raw.startsWith('http://') || raw.startsWith('https://')
          ? raw
          : raw
            ? toImageDataUri(raw, entry.mimeType)
            : '';
      if (entry.id && value) {
        map[entry.id] = value;
      }
      if (entry.fileName && value) {
        map[entry.fileName] = value;
      }
    }
  }
  if (Array.isArray(context?.conversationFiles)) {
    for (const file of context.conversationFiles) {
      if (file.fileUrl) {
        map[file.id] = file.fileUrl;
        if (file.originalName) map[file.originalName] = file.fileUrl;
      }
    }
  }
  return map;
}

export const generatePdfTool: ToolDefinition = {
  name: 'generate_pdf',
  description:
    'Generate any native vector PDF document (selectable text, clickable links, crisp graphics) with zero forced templates or minimum length. ' +
    'Supports anything: empty/blank PDFs (1+ pages), a single word or sentence, multi-paragraph letters/notes, tables, images, multi-column layouts, invoices, resumes, flyers, or multi-page reports. ' +
    'Choose mode: "blank" (empty pages using "pages"), "markdown" (pass Markdown or plain text in "content"), or "html" (pass custom HTML body markup in "html" for full layout freedom). ' +
    'Default styling is completely bare/unstyled with no presets—supply custom CSS via "css" whenever you want specific typography, colors, spacing, or visual design. ' +
    'Built-in structural helpers: <div class="lm-page-break"></div> (or <!-- pagebreak --> in Markdown), <div class="lm-blank-page"></div> (or <!-- blankpage --> in Markdown), <div class="lm-columns">...</div> for multi-column layouts, and > [!NOTE|TIP|WARNING|IMPORTANT] callouts in Markdown. ' +
    'Images: reference uploaded or generated conversation images directly by ID (e.g. ![alt](img_1) or <img src="img_1">) or public https:// image URLs.',
  parameters: {
    type: 'object',
    properties: {
      mode: {
        type: 'string',
        enum: ['blank', 'markdown', 'html'],
        description:
          'Authoring mode. "blank" creates empty pages; "markdown" renders Markdown/plain text from "content"; "html" renders custom HTML from "html". Auto-inferred if omitted.',
      },
      content: {
        type: 'string',
        description:
          'Markdown or plain text content when mode is "markdown". Can be as short as a single word or as long as a multi-page document.',
      },
      html: {
        type: 'string',
        description: 'Custom HTML body markup when mode is "html" (scripts and iframes are stripped).',
      },
      css: {
        type: 'string',
        description: 'Optional CSS rules to style the PDF. Omit for bare default browser print styling.',
      },
      pages: {
        type: 'number',
        description: 'Number of empty pages to create when mode is "blank" (1–100, default 1).',
      },
      filename: {
        type: 'string',
        description: 'Optional filename for the generated PDF (e.g. "invoice.pdf" or "notes").',
      },
      page_size: {
        type: 'string',
        description:
          'Page size preset ("A4", "Letter", "Legal", "A3", "A5", "Tabloid") or custom object { "width": "100mm", "height": "150mm" }. Default "A4".',
      },
      orientation: {
        type: 'string',
        enum: ['portrait', 'landscape'],
        description: 'Page orientation. Default "portrait".',
      },
      margins: {
        type: 'string',
        description:
          'Page margins as a uniform length (e.g. "16mm", "1in", "0mm" for full-bleed) or object { "top", "right", "bottom", "left" }.',
      },
      print_background: {
        type: 'boolean',
        description: 'Whether to print CSS background colors and graphics. Default true.',
      },
    },
    required: [],
  },

  execute: async (args: GeneratePdfArgs = {}, context?: ToolExecutionContext) => {
    try {
      const explicitMode = typeof args.mode === 'string' ? args.mode.trim().toLowerCase() : '';
      const hasHtml = typeof args.html === 'string' && args.html.length > 0;
      const hasContent = typeof args.content === 'string' && args.content.length > 0;

      let resolvedMode: 'blank' | 'markdown' | 'html';
      if (explicitMode === 'blank' || explicitMode === 'markdown' || explicitMode === 'html') {
        resolvedMode = explicitMode;
      } else if (hasHtml) {
        resolvedMode = 'html';
      } else if (hasContent) {
        resolvedMode = 'markdown';
      } else {
        resolvedMode = 'blank';
      }

      let renderedHtml = '';
      if (resolvedMode === 'markdown') {
        const md = typeof args.content === 'string' ? args.content : '';
        renderedHtml = md ? await markdownToHtml(md) : '';
      } else if (resolvedMode === 'html') {
        renderedHtml = typeof args.html === 'string' ? args.html : '';
      }

      const imageMap = buildConversationImageMap(context);
      const browserPath = settingsState.pdfBrowserPath?.trim() || undefined;

      context?.onProgress?.({ stage: 'rendering', filename: args.filename || 'document.pdf' });

      const response = await fetch(PDF_API_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode: resolvedMode,
          html: renderedHtml,
          css: typeof args.css === 'string' ? args.css : '',
          pages: typeof args.pages === 'number' ? args.pages : 1,
          filename: typeof args.filename === 'string' ? args.filename : undefined,
          page_size: args.page_size ?? 'A4',
          orientation: args.orientation ?? 'portrait',
          margins: args.margins,
          print_background: args.print_background !== false,
          image_map: imageMap,
          browser_path: browserPath,
        }),
        signal: context?.signal,
      });

      const data: BackendPdfResponse = await response.json().catch(() => ({}));
      if (!response.ok || data.error || !data.url) {
        return { error: data.error || `PDF generation failed (HTTP ${response.status}).` };
      }

      const fileName = data.fileName || 'document.pdf';
      const sizeBytes = typeof data.sizeBytes === 'number' ? data.sizeBytes : 0;
      const pageCount = typeof data.pageCount === 'number' ? data.pageCount : 1;
      const sizeLabel = sizeBytes > 0 ? formatBytes(sizeBytes) : undefined;
      const warnings = Array.isArray(data.warnings) ? data.warnings : [];

      const attachment: PdfAttachment = {
        type: 'pdf',
        name: fileName,
        url: data.url,
        size: sizeLabel,
        sizeBytes,
        pageCount,
        storedFileName: data.storedFileName,
      };

      const pageWord = pageCount === 1 ? 'page' : 'pages';
      return {
        status: 'success',
        message: `Generated ${fileName} (${pageCount} ${pageWord}${sizeLabel ? `, ${sizeLabel}` : ''}). The PDF card will be displayed above your reply in the chat UI.`,
        fileName,
        pageCount,
        sizeBytes,
        ...(warnings.length > 0 ? { warnings } : {}),
        attachment,
      };
    } catch (error: any) {
      if (error?.name === 'AbortError') {
        return { error: 'PDF generation was cancelled.' };
      }
      return { error: `Failed to generate PDF: ${error?.message || String(error)}` };
    }
  },
};
