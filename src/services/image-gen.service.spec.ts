import { afterEach, describe, expect, it, jest } from '@jest/globals';

jest.mock('./settings.service', () => ({
  settingsState: {
    defaultImageModel: 'sd-turbo',
    unloadLlmBeforeImageGen: false,
  },
}));

import { imageGenService } from './image-gen.service';

describe('ImageGenService.generateImage cancellation', () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  it('rejects immediately with AbortError without fetching when signal is already aborted', async () => {
    const fetchMock = jest.fn() as jest.MockedFunction<typeof fetch>;
    globalThis.fetch = fetchMock;

    const controller = new AbortController();
    controller.abort();

    await expect(imageGenService.generateImage({ prompt: 'a mountain' }, controller.signal)).rejects.toMatchObject({
      name: 'AbortError',
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('aborts the /generate fetch and posts /generate/cancel with the same request_id when cancelled mid-flight', async () => {
    let generateSignal: AbortSignal | undefined;
    let generateBody: Record<string, any> | undefined;

    const fetchMock = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/api/image-gen/generate')) {
        generateSignal = init?.signal ?? undefined;
        generateBody = JSON.parse(String(init?.body || '{}'));
        return await new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener(
            'abort',
            () => {
              const abortError = new Error('The user aborted a request.');
              abortError.name = 'AbortError';
              reject(abortError);
            },
            { once: true },
          );
        });
      }
      if (url.endsWith('/api/image-gen/generate/cancel')) {
        return new Response(JSON.stringify({ cancelled: true }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      throw new Error(`Unexpected fetch URL: ${url}`);
    }) as jest.MockedFunction<typeof fetch>;

    globalThis.fetch = fetchMock;

    const controller = new AbortController();
    const pending = imageGenService.generateImage({ prompt: 'a sunset' }, controller.signal);

    await Promise.resolve();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(generateSignal).toBe(controller.signal);
    expect(typeof generateBody?.request_id).toBe('string');
    expect(generateBody?.request_id.length).toBeGreaterThan(0);

    controller.abort();

    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const [cancelUrl, cancelInit] = fetchMock.mock.calls[1];
    expect(String(cancelUrl)).toBe('http://localhost:5000/api/image-gen/generate/cancel');
    expect(cancelInit?.method).toBe('POST');
    expect(cancelInit?.keepalive).toBe(true);
    expect(JSON.parse(String(cancelInit?.body || '{}'))).toEqual({
      request_id: generateBody?.request_id,
    });
  });
});
