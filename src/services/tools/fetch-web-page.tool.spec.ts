import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';

jest.mock('nanoid', () => ({
  nanoid: () => 'test-id',
}));

jest.mock('marked', () => ({
  marked: jest.fn(),
}));

jest.mock('dompurify', () => ({
  __esModule: true,
  default: { sanitize: (html: string) => html },
}));

jest.mock('html2pdf.js', () => ({
  __esModule: true,
  default: jest.fn(),
}));

jest.mock('../ollama.service', () => ({
  ollamaService: {
    proxyUrl: 'http://localhost:5000/api',
  },
}));

jest.mock('../settings.service', () => ({
  settingsState: {
    saveMemories: true,
    readMemories: true,
    imageGenEnabled: true,
    upscalerEnabled: true,
  },
}));

import { AVAILABLE_TOOLS, getOllamaToolsSchema, toolRegistry } from './index';
import { fetchWebPageTool, FetchWebPageResult } from './fetch-web-page.tool';

describe('fetchWebPageTool', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    jest.restoreAllMocks();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it('registers fetch_web_page in AVAILABLE_TOOLS, toolRegistry, and Ollama schema', () => {
    expect(fetchWebPageTool.name).toBe('fetch_web_page');
    expect(fetchWebPageTool.parameters.type).toBe('object');
    expect(fetchWebPageTool.parameters.required).toEqual(['url']);
    expect(fetchWebPageTool.parameters.properties.url.type).toBe('string');
    expect(fetchWebPageTool.parameters.properties.format.enum).toEqual(['markdown', 'text']);
    expect(fetchWebPageTool.parameters.properties.max_length.type).toBe('integer');
    expect(fetchWebPageTool.parameters.properties.start_index.type).toBe('integer');
    expect(AVAILABLE_TOOLS.some(tool => tool.name === 'fetch_web_page')).toBe(true);
    expect(toolRegistry.get('fetch_web_page')).toBe(fetchWebPageTool);
    expect(getOllamaToolsSchema().some(entry => entry.function.name === 'fetch_web_page')).toBe(true);
  });

  it('fetches a web page via backend proxy, normalizes options, and reports progress', async () => {
    const backendResult: FetchWebPageResult = {
      url: 'https://example.com/article',
      final_url: 'https://example.com/article',
      status_code: 200,
      content_type: 'text/html',
      title: 'Example Article',
      description: 'An example article',
      format: 'text',
      content: 'Example body text',
      length: 17,
      total_length: 17,
      start_index: 100,
      truncated: false,
      next_start_index: null,
      success: true,
      error: null,
    };

    const fetchMock = jest.fn(async () => {
      return {
        ok: true,
        status: 200,
        statusText: 'OK',
        json: async () => backendResult,
      } as unknown as Response;
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const progressUpdates: FetchWebPageResult[] = [];
    const result = await fetchWebPageTool.execute(
      {
        url: '  https://example.com/article  ',
        format: 'text',
        max_length: 999999,
        start_index: 100,
      },
      {
        onProgress: progress => progressUpdates.push(progress as FetchWebPageResult),
      },
    );

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('http://localhost:5000/api/tools/fetch_web_page');
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body as string)).toEqual({
      url: 'https://example.com/article',
      format: 'text',
      max_length: 50000,
      start_index: 100,
    });

    expect(progressUpdates).toHaveLength(2);
    expect(progressUpdates[0].running).toBe(true);
    expect(progressUpdates[1].running).toBe(false);
    expect(result).toEqual({
      ...backendResult,
      note: expect.stringMatching(/untrusted/i),
      running: false,
    });
  });

  it('uses default options when optional parameters are invalid or omitted', async () => {
    const fetchMock = jest.fn(async () => {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          url: 'https://example.com',
          final_url: 'https://example.com',
          status_code: 200,
          content_type: 'text/html',
          title: 'Example',
          description: null,
          format: 'markdown',
          content: '# Example',
          length: 9,
          total_length: 9,
          start_index: 0,
          truncated: false,
          next_start_index: null,
          success: true,
          error: null,
        }),
      } as unknown as Response;
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await fetchWebPageTool.execute({
      url: 'https://example.com',
      format: 'html',
      max_length: 10,
      start_index: -25,
    });

    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(JSON.parse(init.body as string)).toEqual({
      url: 'https://example.com',
      format: 'markdown',
      max_length: 500,
      start_index: 0,
    });
  });

  it('returns structured error without calling fetch for missing or non-HTTP URLs', async () => {
    const fetchMock = jest.fn();
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const emptyResult = await fetchWebPageTool.execute({ url: '   ' });
    expect(emptyResult.success).toBe(false);
    expect(emptyResult.error).toBe('A non-empty URL is required.');

    const invalidResult = await fetchWebPageTool.execute({ url: 'not-a-url' });
    expect(invalidResult.success).toBe(false);
    expect(invalidResult.error).toBe('Invalid URL. Provide a full http:// or https:// URL.');

    const fileSchemeResult = await fetchWebPageTool.execute({ url: 'file:///C:/Windows/win.ini' });
    expect(fileSchemeResult.success).toBe(false);
    expect(fileSchemeResult.error).toBe('Only http:// and https:// URLs are supported.');

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('returns backend target-page error payloads cleanly to the model', async () => {
    globalThis.fetch = jest.fn(async () => {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          url: 'https://example.com/missing',
          final_url: 'https://example.com/missing',
          status_code: 404,
          content_type: 'text/html',
          title: null,
          description: null,
          format: 'markdown',
          content: '',
          length: 0,
          total_length: 0,
          start_index: 0,
          truncated: false,
          next_start_index: null,
          success: false,
          error: 'HTTP error 404 while fetching page.',
        }),
      } as unknown as Response;
    }) as unknown as typeof fetch;

    const result = await fetchWebPageTool.execute({ url: 'https://example.com/missing' });
    expect(result.success).toBe(false);
    expect(result.status_code).toBe(404);
    expect(result.error).toBe('HTTP error 404 while fetching page.');
  });

  it('throws on non-OK HTTP proxy responses', async () => {
    globalThis.fetch = jest.fn(async () => {
      return {
        ok: false,
        status: 403,
        statusText: 'Forbidden',
        json: async () => ({ error: 'Web page fetching is available only to the local application.' }),
      } as unknown as Response;
    }) as unknown as typeof fetch;

    await expect(fetchWebPageTool.execute({ url: 'https://example.com' })).rejects.toThrow(
      'Web page fetching is available only to the local application.',
    );
  });

  it('propagates abort signal to fetch', async () => {
    const controller = new AbortController();
    const abortError = new DOMException('Aborted', 'AbortError');
    globalThis.fetch = jest.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      expect(init?.signal).toBe(controller.signal);
      throw abortError;
    }) as unknown as typeof fetch;

    await expect(fetchWebPageTool.execute({ url: 'https://example.com' }, { signal: controller.signal })).rejects.toThrow('Aborted');
  });
});
