import { afterEach, describe, expect, it, jest } from '@jest/globals';

jest.mock('../ollama.service', () => ({
  ollamaService: {
    proxyUrl: 'http://localhost:5000/api',
  },
}));

import { ollamaService } from '../ollama.service';
import { extractImageTextTool } from './extract-image-text.tool';
import type { ConversationImageEntry } from '../../utils/conversation-images';

describe('extractImageTextTool', () => {
  const sampleImages: ConversationImageEntry[] = [
    {
      id: 'img_1',
      source: 'upload',
      messageId: 'm1',
      role: 'user',
      fileName: 'receipt.png',
      mimeType: 'image/png',
      imageData: 'data:image/png;base64,iVBORw0KGgo=',
      stagedImageId: 'staged-uuid-1',
    },
    {
      id: 'img_2',
      source: 'generated',
      messageId: 'm2',
      role: 'assistant',
      fileName: 'poster.png',
      imageData: 'data:image/png;base64,iVBORw0KGgo=',
    },
  ];

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('calls the backend OCR route with source_image_id when available and forwards progress', async () => {
    const onProgress = jest.fn();
    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        status: 'success',
        engine: 'rapidocr',
        language: 'multi',
        width: 475,
        height: 471,
        confidence: 99,
        characterCount: 49,
        wordCount: 12,
        lines: [
          { text: 'saw a reel', confidence: 98 },
          { text: 'u liked but', confidence: 99 },
          { text: "didn't send me", confidence: 100 },
          { text: 'are we good', confidence: 97 },
        ],
        text: "saw a reel\nu liked but\ndidn't send me\nare we good",
      }),
    } as Response);

    const result = await extractImageTextTool.execute(
      {},
      {
        conversationImages: sampleImages,
        activeImageId: 'img_1',
        onProgress,
      },
    );

    expect(onProgress).toHaveBeenCalledWith({
      running: true,
      status: 'extracting text',
      imageId: 'img_1',
    });
    expect(fetchSpy).toHaveBeenCalledWith(`${ollamaService.proxyUrl}/tools/extract_image_text`, {
      method: 'POST',
      signal: undefined,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        source_image_id: 'staged-uuid-1',
        language: 'auto',
      }),
    });
    expect(result).toEqual({
      status: 'success',
      engine: 'rapidocr',
      imageId: 'img_1',
      fileName: 'receipt.png',
      language: 'multi',
      confidence: 99,
      characterCount: 49,
      wordCount: 12,
      lines: [
        { text: 'saw a reel', confidence: 98 },
        { text: 'u liked but', confidence: 99 },
        { text: "didn't send me", confidence: 100 },
        { text: 'are we good', confidence: 97 },
      ],
      text: "saw a reel\nu liked but\ndidn't send me\nare we good",
      message: 'Extracted 12 word(s) (49 characters) from img_1 at 99% confidence.',
    });
  });

  it('falls back to image_base64 when staged source_image_id is not found on the server', async () => {
    const fetchSpy = jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce({
        ok: false,
        status: 400,
        json: async () => ({ error: "Source image 'staged-uuid-1' was not found." }),
      } as Response)
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          status: 'success',
          engine: 'rapidocr',
          language: 'multi',
          width: 400,
          height: 200,
          confidence: 95,
          characterCount: 11,
          wordCount: 2,
          lines: [{ text: 'Hello World', confidence: 95 }],
          text: 'Hello World',
        }),
      } as Response);

    const result = await extractImageTextTool.execute(
      { image_id: 'img_1', language: 'ENG+fra' },
      { conversationImages: sampleImages },
    );

    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(JSON.parse(String(fetchSpy.mock.calls[1][1]?.body))).toEqual({
      image_base64: 'data:image/png;base64,iVBORw0KGgo=',
      language: 'eng+fra',
    });
    expect(result.status).toBe('success');
    expect(result.text).toBe('Hello World');
  });

  it('sends image_base64 directly when no stagedImageId is present', async () => {
    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        status: 'success',
        engine: 'rapidocr',
        language: 'multi',
        width: 100,
        height: 100,
        confidence: 0,
        characterCount: 0,
        wordCount: 0,
        lines: [],
        text: '',
      }),
    } as Response);

    const result = await extractImageTextTool.execute({ image_id: 'img_2' }, { conversationImages: sampleImages });

    expect(JSON.parse(String(fetchSpy.mock.calls[0][1]?.body))).toEqual({
      image_base64: 'data:image/png;base64,iVBORw0KGgo=',
      language: 'auto',
    });
    expect(result.status).toBe('success');
    expect(result.message).toBe('No readable text was detected in img_2.');
  });

  it('returns actionable errors when no image exists, image_id is missing, or language is invalid', async () => {
    const fetchSpy = jest.spyOn(globalThis, 'fetch');

    const noImage = await extractImageTextTool.execute({}, { conversationImages: [] });
    expect(noImage.status).toBe('error');

    const missingId = await extractImageTextTool.execute({ image_id: 'img_99' }, { conversationImages: sampleImages });
    expect(missingId.status).toBe('error');
    expect(missingId.message).toContain('img_99');

    const badLang = await extractImageTextTool.execute(
      { language: 'english;rm -rf /' },
      { conversationImages: sampleImages },
    );
    expect(badLang.status).toBe('error');
    expect(badLang.message).toContain('Invalid OCR language code');

    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('throws AbortError immediately when signal is already aborted', async () => {
    const controller = new AbortController();
    controller.abort();
    const fetchSpy = jest.spyOn(globalThis, 'fetch');

    await expect(
      extractImageTextTool.execute({}, { signal: controller.signal, conversationImages: sampleImages }),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
