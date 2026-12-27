import { afterEach, describe, expect, it, jest } from '@jest/globals';

jest.mock('./settings.service', () => ({
  settingsState: {
    ollamaCloudApiKey: '',
  },
}));

import { ollamaService } from './ollama.service';

describe('OllamaService catalog methods', () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  it('fetches the disk-backed catalog via GET /api/models/catalog', async () => {
    const payload = {
      models: [],
      source: 'bundled' as const,
      updatedAt: '2026-12-01T00:00:00Z',
      count: 0,
    };

    const fetchMock = jest.fn(async () => new Response(JSON.stringify(payload), { status: 200 }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const result = await ollamaService.getModelCatalog();

    expect(fetchMock).toHaveBeenCalledWith('http://localhost:5000/api/models/catalog');
    expect(result).toEqual(payload);
  });

  it('refreshes the catalog and surfaces backend error messages cleanly', async () => {
    const fetchMock = jest
      .fn()
      .mockImplementationOnce(async () => ({
        ok: false,
        status: 429,
        statusText: 'Too Many Requests',
        json: async () => ({ error: 'Catalog refresh is on cooldown. Please wait 12.0s.', retryAfter: 12 }),
      }))
      .mockImplementationOnce(async () => ({
        ok: false,
        status: 502,
        statusText: 'Bad Gateway',
        json: async () => ({ error: 'Failed to fetch Ollama catalog' }),
      }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await expect(ollamaService.refreshModelCatalog()).rejects.toThrow(
      'Catalog refresh is on cooldown. Please wait 12.0s.',
    );
    await expect(ollamaService.refreshModelCatalog()).rejects.toThrow('Failed to fetch Ollama catalog');
  });

  it('encodes each slug segment separately for namespaced catalog tag lookups', async () => {
    const payload = {
      slug: 'owner/model name',
      tags: [],
      source: 'live' as const,
    };

    const fetchMock = jest.fn(async () => new Response(JSON.stringify(payload), { status: 200 }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const result = await ollamaService.getCatalogModelTags('owner/model name');

    expect(fetchMock).toHaveBeenCalledWith('http://localhost:5000/api/models/catalog/owner/model%20name/tags');
    expect(result).toEqual(payload);
  });

  it('omits empty assistant messages without content, tool_calls, or images from chat requests', async () => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.close();
      },
    });
    const fetchMock = jest.fn(async (_url: unknown, _init?: RequestInit) => ({ ok: true, status: 200, statusText: 'OK', body: stream }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await ollamaService.chat(
      'qwen3:8b',
      [
        { id: 'u1', role: 'user', content: 'Hello', timestamp: 1 },
        { id: 'a1', role: 'assistant', content: '', thinking: 'Thought only', timestamp: 2 },
        {
          id: 'a2',
          role: 'assistant',
          content: '',
          tool_calls: [{ function: { name: 'ask_user', arguments: { question: 'Pick?', options: ['A', 'B'] } } }],
          timestamp: 3,
        },
        { id: 't1', role: 'tool', name: 'ask_user', content: '{"answer":"A"}', timestamp: 4 },
      ],
      false,
    );

    const requestBody = JSON.parse((fetchMock.mock.calls[0][1] as RequestInit).body as string);
    expect(requestBody.messages).toEqual([
      { role: 'user', content: 'Hello' },
      {
        role: 'assistant',
        content: '',
        tool_calls: [{ function: { name: 'ask_user', arguments: { question: 'Pick?', options: ['A', 'B'] } } }],
      },
      { role: 'tool', name: 'ask_user', content: '{"answer":"A"}' },
    ]);
  });
});
