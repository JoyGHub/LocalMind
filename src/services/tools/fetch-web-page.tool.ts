import { ollamaService } from '../ollama.service';
import { UNTRUSTED_DATA_NOTE } from '../../utils/untrusted-data';
import { ToolDefinition, ToolExecutionContext } from './tool.interface';

export type FetchWebPageFormat = 'markdown' | 'text';

export interface FetchWebPageResult {
  url: string;
  final_url: string;
  status_code: number | null;
  content_type: string | null;
  title: string | null;
  description: string | null;
  format: FetchWebPageFormat;
  content: string;
  length: number;
  total_length: number;
  start_index: number;
  truncated: boolean;
  next_start_index: number | null;
  success: boolean;
  error: string | null;
  note?: string;
  running?: boolean;
}

const DEFAULT_MAX_LENGTH = 12_000;
const MIN_MAX_LENGTH = 500;
const MAX_MAX_LENGTH = 50_000;

const normalizeFormat = (value: unknown): FetchWebPageFormat => (value === 'text' ? 'text' : 'markdown');

const normalizeMaxLength = (value: unknown): number => {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return DEFAULT_MAX_LENGTH;
  }
  return Math.max(MIN_MAX_LENGTH, Math.min(MAX_MAX_LENGTH, Math.trunc(value)));
};

const normalizeStartIndex = (value: unknown): number => {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return 0;
  }
  return Math.max(0, Math.trunc(value));
};

const createErrorResult = (url: string, format: FetchWebPageFormat, startIndex: number, error: string): FetchWebPageResult => ({
  url,
  final_url: url,
  status_code: null,
  content_type: null,
  title: null,
  description: null,
  format,
  content: '',
  length: 0,
  total_length: 0,
  start_index: startIndex,
  truncated: false,
  next_start_index: null,
  success: false,
  error,
  running: false,
});

const validateHttpUrl = (rawUrl: unknown): { url: string; error: string | null } => {
  const url = typeof rawUrl === 'string' ? rawUrl.trim() : '';
  if (!url) {
    return { url: '', error: 'A non-empty URL is required.' };
  }

  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return { url, error: 'Invalid URL. Provide a full http:// or https:// URL.' };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { url, error: 'Only http:// and https:// URLs are supported.' };
  }

  return { url, error: null };
};

const fetchWebPage = async (args: Record<string, unknown>, context?: ToolExecutionContext): Promise<FetchWebPageResult> => {
  const format = normalizeFormat(args.format);
  const maxLength = normalizeMaxLength(args.max_length);
  const startIndex = normalizeStartIndex(args.start_index);
  const validation = validateHttpUrl(args.url);

  if (validation.error !== null) {
    const invalidResult = createErrorResult(validation.url, format, startIndex, validation.error);
    context?.onProgress?.(invalidResult);
    return invalidResult;
  }

  context?.onProgress?.({
    ...createErrorResult(validation.url, format, startIndex, ''),
    error: null,
    running: true,
  });

  const response = await fetch(`${ollamaService.proxyUrl}/tools/fetch_web_page`, {
    method: 'POST',
    signal: context?.signal,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      url: validation.url,
      format,
      max_length: maxLength,
      start_index: startIndex,
    }),
  });

  if (!response.ok) {
    const errBody = await response.json().catch(() => ({}));
    throw new Error(errBody.error || `Failed to fetch web page: ${response.statusText}`);
  }

  const data = (await response.json()) as FetchWebPageResult;
  const completed: FetchWebPageResult = {
    ...data,
    note: UNTRUSTED_DATA_NOTE,
    running: false,
  };
  context?.onProgress?.(completed);
  return completed;
};

export const fetchWebPageTool: ToolDefinition = {
  name: 'fetch_web_page',
  description:
    'Fetch a web page by URL and extract its readable content as clean Markdown or plain text, along with page title and metadata. Use this after search_web or when the user provides a URL to read. If a site returns HTTP 403 or 429 (blocked or rate-limited), do not retry the same URL—try a different source URL instead.',
  parameters: {
    type: 'object',
    properties: {
      url: {
        type: 'string',
        description: 'The full http:// or https:// URL of the web page to fetch.',
      },
      format: {
        type: 'string',
        enum: ['markdown', 'text'],
        description: 'Output format for the extracted page content (defaults to "markdown").',
      },
      max_length: {
        type: 'integer',
        description: 'Maximum number of characters of extracted content to return (defaults to 12000; range 500 to 50000).',
      },
      start_index: {
        type: 'integer',
        description: 'Zero-based character offset to start reading from when paginating truncated pages (defaults to 0).',
      },
    },
    required: ['url'],
  },
  execute: async (args, context) => fetchWebPage(args ?? {}, context),
};
