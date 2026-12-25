import { afterEach, describe, expect, it, jest } from '@jest/globals';

jest.mock('../ollama.service', () => ({
  ollamaService: {
    proxyUrl: 'http://localhost:5000/api',
  },
}));

import { inspectFileTool } from './inspect-file.tool';

describe('inspectFileTool', () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  const sampleFile = {
    id: 'file_1',
    messageId: 'u1',
    role: 'user' as const,
    fileId: 'aaa111',
    fileName: 'aaa111.pdf',
    originalName: 'report.pdf',
    fileUrl: 'http://localhost:5000/api/files/aaa111.pdf',
    extension: 'pdf',
    mimeType: 'application/pdf',
    category: 'document' as const,
    sizeBytes: 1024,
  };

  const sampleImage = {
    id: 'img_1',
    source: 'upload' as const,
    messageId: 'u1',
    role: 'user' as const,
    fileName: 'photo.jpg',
    stagedImageId: 'staged-img-1',
    imageData: 'data:image/jpeg;base64,/9j/4AAQ',
  };

  it('inspects the default latest staged file and reports progress', async () => {
    const fetchMock = jest.fn(async () =>
      new Response(
        JSON.stringify({
          status: 'success',
          kind: 'pdf',
          extension: 'pdf',
          sizeBytes: 1024,
          summary: 'PDF with 5 page(s).',
          details: { pageCount: 5 },
        }),
        { status: 200 },
      ),
    ) as jest.MockedFunction<typeof fetch>;
    globalThis.fetch = fetchMock;
    const onProgress = jest.fn();

    const result = await inspectFileTool.execute(
      {},
      { conversationFiles: [sampleFile], activeFileId: 'aaa111', onProgress },
    );

    expect(onProgress).toHaveBeenCalledWith({ running: true, status: 'inspecting file', fileId: 'file_1' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toEqual({
      file_id: 'aaa111.pdf',
      original_name: 'report.pdf',
    });
    expect(result).toMatchObject({
      status: 'success',
      id: 'file_1',
      originalName: 'report.pdf',
      details: { pageCount: 5 },
    });
  });

  it('resolves img_1 and falls back to image_base64 when the staged image is missing on disk', async () => {
    const fetchMock = jest
      .fn<typeof fetch>()
      .mockResolvedValueOnce({
        ok: false,
        status: 400,
        json: async () => ({ error: 'Source image not found' }),
      } as Response)
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          status: 'success',
          kind: 'image',
          extension: 'jpg',
          sizeBytes: 512,
          summary: 'JPEG image.',
          details: { width: 100, height: 80 },
        }),
      } as Response);
    globalThis.fetch = fetchMock;

    const result = await inspectFileTool.execute(
      { file_id: 'img_1' },
      { conversationFiles: [sampleFile], conversationImages: [sampleImage] },
    );

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toEqual({
      source_image_id: 'staged-img-1',
      original_name: 'photo.jpg',
    });
    expect(JSON.parse(String(fetchMock.mock.calls[1][1]?.body))).toEqual({
      image_base64: 'data:image/jpeg;base64,/9j/4AAQ',
      original_name: 'photo.jpg',
    });
    expect(result).toMatchObject({ status: 'success', id: 'img_1', details: { width: 100, height: 80 } });
  });

  it('returns an error payload when the requested file is missing and rethrows AbortError', async () => {
    const missing = await inspectFileTool.execute(
      { file_id: 'nope.pdf' },
      { conversationFiles: [sampleFile], conversationImages: [] },
    );
    expect(missing).toEqual({
      status: 'error',
      message: 'File or image "nope.pdf" was not found in this conversation.',
    });

    const controller = new AbortController();
    controller.abort();
    await expect(
      inspectFileTool.execute({}, { conversationFiles: [sampleFile], signal: controller.signal }),
    ).rejects.toThrow('The operation was aborted.');
  });
});
