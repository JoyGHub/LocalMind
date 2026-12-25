import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';

jest.mock('../ollama.service', () => ({
  ollamaService: {
    proxyUrl: 'http://localhost:5000/api',
  },
}));

jest.mock('../settings.service', () => ({
  settingsState: {
    serpapiEnabled: true,
    serpapiApiKey: 'test-serpapi-key',
    serpapiLensType: 'all',
    serpapiLanguage: 'en',
    serpapiCountry: 'us',
    serpapiSafeSearch: 'active',
    serpapiMaxResults: 8,
    serpapiNoCache: false,
  },
}));

import { ollamaService } from '../ollama.service';
import { settingsState } from '../settings.service';
import { reverseImageSearchTool } from './reverse-image-search.tool';
import type { ConversationImageEntry } from '../../utils/conversation-images';

describe('reverseImageSearchTool', () => {
  const sampleImages: ConversationImageEntry[] = [
    {
      id: 'img_1',
      source: 'upload',
      messageId: 'm1',
      role: 'user',
      fileName: 'mystery.png',
      mimeType: 'image/png',
      imageData: 'data:image/png;base64,iVBORw0KGgo=',
      stagedImageId: 'staged-uuid-1',
    },
    {
      id: 'img_2',
      source: 'generated',
      messageId: 'm2',
      role: 'assistant',
      fileName: 'render.png',
      imageData: 'data:image/png;base64,iVBORw0KGgo=',
    },
  ];

  const sampleSuccessBody = {
    status: 'success',
    provider: 'serpapi',
    engine: 'google_lens',
    searchType: 'all',
    width: 640,
    height: 480,
    uploadedBytes: 120000,
    wasResized: false,
    knowledgeGraph: [{ title: 'Sample Entity' }],
    exactMatches: [{ position: 1, title: 'Exact Page', url: 'https://example.com/exact' }],
    visualMatches: [{ position: 1, title: 'Visual Page', url: 'https://example.com/visual' }],
    relatedContent: [],
    relatedSearches: [],
    totalMatches: 2,
  };

  beforeEach(() => {
    settingsState.serpapiEnabled = true;
    settingsState.serpapiApiKey = 'test-serpapi-key';
    settingsState.serpapiLensType = 'all';
    settingsState.serpapiLanguage = 'en';
    settingsState.serpapiCountry = 'us';
    settingsState.serpapiSafeSearch = 'active';
    settingsState.serpapiMaxResults = 8;
    settingsState.serpapiNoCache = false;
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('calls backend with source_image_id and settings defaults', async () => {
    const onProgress = jest.fn();
    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => sampleSuccessBody,
    } as Response);

    const result = await reverseImageSearchTool.execute(
      { search_type: 'visual_matches', max_results: 5 },
      {
        conversationImages: sampleImages,
        activeImageId: 'img_1',
        onProgress,
      },
    );

    expect(onProgress).toHaveBeenCalledWith({
      running: true,
      status: 'searching image',
      imageId: 'img_1',
    });
    expect(fetchSpy).toHaveBeenCalledWith(`${ollamaService.proxyUrl}/tools/reverse_image_search`, {
      method: 'POST',
      signal: undefined,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        source_image_id: 'staged-uuid-1',
        api_key: 'test-serpapi-key',
        search_type: 'visual_matches',
        max_results: 5,
        language: 'en',
        country: 'us',
        safe: 'active',
        no_cache: false,
      }),
    });
    expect(result.status).toBe('success');
    expect(result.imageId).toBe('img_1');
    expect(result.fileName).toBe('mystery.png');
    expect(result.message).toContain('Sample Entity');
  });

  it('falls back to image_base64 when staged source_image_id is missing on backend', async () => {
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
        json: async () => sampleSuccessBody,
      } as Response);

    const result = await reverseImageSearchTool.execute({ image_id: 'img_1' }, { conversationImages: sampleImages });

    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(JSON.parse(String(fetchSpy.mock.calls[1][1]?.body))).toMatchObject({
      image_base64: 'data:image/png;base64,iVBORw0KGgo=',
      api_key: 'test-serpapi-key',
    });
    expect(result.status).toBe('success');
  });

  it('returns actionable errors when disabled, missing key, missing image, or invalid args', async () => {
    const fetchSpy = jest.spyOn(globalThis, 'fetch');

    settingsState.serpapiEnabled = false;
    const disabled = await reverseImageSearchTool.execute({}, { conversationImages: sampleImages });
    expect(disabled.status).toBe('error');
    expect(disabled.message).toContain('disabled');

    settingsState.serpapiEnabled = true;
    settingsState.serpapiApiKey = '';
    const missingKey = await reverseImageSearchTool.execute({}, { conversationImages: sampleImages });
    expect(missingKey.status).toBe('error');
    expect(missingKey.message).toContain('API key');

    settingsState.serpapiApiKey = 'test-serpapi-key';
    const noImage = await reverseImageSearchTool.execute({}, { conversationImages: [] });
    expect(noImage.status).toBe('error');

    const badType = await reverseImageSearchTool.execute(
      { search_type: 'bogus' as any },
      { conversationImages: sampleImages },
    );
    expect(badType.status).toBe('error');

    const badMax = await reverseImageSearchTool.execute({ max_results: 50 }, { conversationImages: sampleImages });
    expect(badMax.status).toBe('error');

    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('throws AbortError immediately when signal is aborted', async () => {
    const controller = new AbortController();
    controller.abort();
    const fetchSpy = jest.spyOn(globalThis, 'fetch');

    await expect(
      reverseImageSearchTool.execute({}, { signal: controller.signal, conversationImages: sampleImages }),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
