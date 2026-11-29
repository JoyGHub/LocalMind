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
import { getSystemInfoTool, SystemInfoResult } from './system-info.tool';

const createSseStream = (chunks: string[]): ReadableStream<Uint8Array> => {
  const encoder = new TextEncoder();
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(chunk));
      }
      controller.close();
    },
  });
};

describe('getSystemInfoTool', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    jest.restoreAllMocks();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it('registers get_system_info in AVAILABLE_TOOLS, toolRegistry, and Ollama schema', () => {
    expect(getSystemInfoTool.name).toBe('get_system_info');
    expect(getSystemInfoTool.parameters.type).toBe('object');
    expect(getSystemInfoTool.parameters.properties.categories.type).toBe('array');
    expect(getSystemInfoTool.parameters.properties.include_software_versions.type).toBe('boolean');
    expect(AVAILABLE_TOOLS.some(tool => tool.name === 'get_system_info')).toBe(true);
    expect(toolRegistry.get('get_system_info')).toBe(getSystemInfoTool);
    expect(getOllamaToolsSchema().some(entry => entry.function.name === 'get_system_info')).toBe(true);
  });

  it('streams started, output, and complete SSE events and reports progress', async () => {
    const finalResult: SystemInfoResult = {
      categories: ['cpu', 'memory'],
      info: {
        collected_at: '2026-11-29T11:30:00Z',
        cpu: {
          model: 'Test CPU',
          architecture: 'AMD64',
          physical_cores: 8,
          logical_cores: 16,
          max_clock_mhz: 3800,
          current_load_percent: 12.5,
        },
        gpus: [],
        memory: {
          ram_total_mb: 32768,
          ram_available_mb: 16384,
          ram_used_percent: 50,
          swap_total_mb: 4096,
          swap_free_mb: 4096,
        },
        storage: [],
        displays: [],
        graphics_apis: {
          directx_version: null,
          directx_feature_level: null,
          vulkan_version: null,
          opengl_version: null,
          metal_support: null,
        },
        software: {
          os_name: 'Windows',
          os_version: '10.0.22631',
          os_build: '11',
          hostname: 'test-host',
          uptime_seconds: 1200,
          runtimes: {},
          gpu_sdks: {},
          installed_packages_count: null,
        },
      },
      summary_text: 'Collected system info (cpu, memory) in 42ms.',
      success: true,
      error: null,
      duration_ms: 42,
    };

    const fetchMock = jest.fn(async () => {
      return {
        ok: true,
        status: 200,
        statusText: 'OK',
        body: createSseStream([
          'data: {"type":"started"}\n\n',
          'data: {"type":"output","text":"Collecting system info...\\n"}\n\n',
          `data: ${JSON.stringify({ type: 'complete', result: finalResult })}\n\n`,
        ]),
      } as unknown as Response;
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const progressUpdates: SystemInfoResult[] = [];
    const result = await getSystemInfoTool.execute(
      { categories: ['cpu', 'memory', 'invalid_cat'], include_software_versions: false },
      {
        onProgress: progress => progressUpdates.push(progress as SystemInfoResult),
      },
    );

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('http://localhost:5000/api/tools/get_system_info');
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body as string)).toEqual({
      categories: ['cpu', 'memory'],
      include_software_versions: false,
    });

    expect(progressUpdates).toHaveLength(3);
    expect(progressUpdates[0].running).toBe(true);
    expect(progressUpdates[1].summary_text).toBe('Collecting system info...\n');
    expect(progressUpdates[2].running).toBe(false);
    expect(result.success).toBe(true);
    expect(result.running).toBe(false);
    expect(result.info?.cpu.model).toBe('Test CPU');
  });

  it('throws on non-OK HTTP responses', async () => {
    globalThis.fetch = jest.fn(async () => {
      return {
        ok: false,
        status: 403,
        statusText: 'Forbidden',
        json: async () => ({ error: 'Forbidden' }),
      } as unknown as Response;
    }) as unknown as typeof fetch;

    await expect(getSystemInfoTool.execute({})).rejects.toThrow('Forbidden');
  });

  it('throws when response body is missing', async () => {
    globalThis.fetch = jest.fn(async () => {
      return {
        ok: true,
        status: 200,
        statusText: 'OK',
        body: null,
      } as unknown as Response;
    }) as unknown as typeof fetch;

    await expect(getSystemInfoTool.execute({})).rejects.toThrow('System info response did not include a stream.');
  });

  it('throws when stream ends without a complete event or contains invalid event', async () => {
    globalThis.fetch = jest.fn(async () => {
      return {
        ok: true,
        status: 200,
        body: createSseStream(['data: {"type":"started"}\n\n']),
      } as unknown as Response;
    }) as unknown as typeof fetch;

    await expect(getSystemInfoTool.execute({})).rejects.toThrow('System info stream ended without a final result.');

    globalThis.fetch = jest.fn(async () => {
      return {
        ok: true,
        status: 200,
        body: createSseStream(['data: {"type":"unknown"}\n\n']),
      } as unknown as Response;
    }) as unknown as typeof fetch;

    await expect(getSystemInfoTool.execute({})).rejects.toThrow('System info stream returned an invalid event.');
  });

  it('propagates abort signal to fetch', async () => {
    const controller = new AbortController();
    const abortError = new DOMException('Aborted', 'AbortError');
    globalThis.fetch = jest.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      expect(init?.signal).toBe(controller.signal);
      throw abortError;
    }) as unknown as typeof fetch;

    await expect(getSystemInfoTool.execute({}, { signal: controller.signal })).rejects.toThrow('Aborted');
  });
});
