import { afterEach, describe, expect, it, jest } from '@jest/globals';

jest.mock('../../services/settings.service', () => ({
  settingsState: { ollamaCloudApiKey: '' },
}));

import { installOllamaModel } from './ollama-models.api';

describe('installOllamaModel', () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it('parses newline-delimited updates split across stream chunks', async () => {
    const chunks = [
      '{"status":"pulling model","completed":25,"total":100}\n{"sta',
      'tus":"success"}\n',
    ];
    const reader = {
      read: async () => {
        const chunk = chunks.shift();
        return chunk
          ? { done: false, value: new TextEncoder().encode(chunk) }
          : { done: true, value: undefined };
      },
      releaseLock: () => undefined,
    };
    globalThis.fetch = async () =>
      ({
        ok: true,
        body: { getReader: () => reader },
      }) as unknown as Response;
    const updates: Array<{ status: string; progress: number }> = [];

    await installOllamaModel('llama3.1', update => updates.push(update));

    expect(updates).toEqual([
      { status: 'pulling model', progress: 25 },
      { status: 'success', progress: 100 },
    ]);
  });

  it('rejects a stream that ends before Ollama reports success', async () => {
    const reader = {
      read: async () => ({ done: true, value: undefined }),
      releaseLock: () => undefined,
    };
    globalThis.fetch = async () =>
      ({
        ok: true,
        body: { getReader: () => reader },
      }) as unknown as Response;

    await expect(installOllamaModel('llama3.1', () => undefined)).rejects.toThrow(
      'The model download ended before Ollama reported success.',
    );
  });

  it('parses SSE data-prefixed updates from POST /api/models/pull', async () => {
    const chunks = [
      'data: {"status":"pulling manifest","completed":0,"total":0}\n\n',
      'data: {"status":"pulling layer","completed":50,"total":100}\n\ndata: {"status":"success"}\n\n',
    ];
    let capturedUrl = '';
    let capturedBody = '';
    const reader = {
      read: async () => {
        const chunk = chunks.shift();
        return chunk
          ? { done: false, value: new TextEncoder().encode(chunk) }
          : { done: true, value: undefined };
      },
      releaseLock: () => undefined,
    };
    globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      capturedUrl = String(input);
      capturedBody = String(init?.body || '');
      return {
        ok: true,
        body: { getReader: () => reader },
      } as unknown as Response;
    };
    const updates: Array<{ status: string; progress: number }> = [];

    await installOllamaModel('qwen3.5:4b', update => updates.push(update));

    expect(capturedUrl).toBe('http://localhost:5000/api/models/pull');
    expect(JSON.parse(capturedBody)).toEqual({ model: 'qwen3.5:4b' });
    expect(updates).toEqual([
      { status: 'pulling manifest', progress: 0 },
      { status: 'pulling layer', progress: 50 },
      { status: 'success', progress: 100 },
    ]);
  });

  it('rejects valid JSON that is not a progress object', async () => {
    const chunks = ['null\n'];
    const reader = {
      read: async () => {
        const chunk = chunks.shift();
        return chunk
          ? { done: false, value: new TextEncoder().encode(chunk) }
          : { done: true, value: undefined };
      },
      releaseLock: () => undefined,
    };
    globalThis.fetch = async () =>
      ({
        ok: true,
        body: { getReader: () => reader },
      }) as unknown as Response;

    await expect(installOllamaModel('llama3.1', () => undefined)).rejects.toThrow(
      'Ollama returned an invalid installation progress response.',
    );
  });
});
