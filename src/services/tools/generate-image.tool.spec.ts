import { afterEach, describe, expect, it, jest } from '@jest/globals';

jest.mock('../settings.service', () => ({
  settingsState: {
    imageGenProvider: 'local_sdcpp',
    imageGenCloudModels: {
      openrouter: 'google/gemini-3.1-flash-image',
      openai: 'gpt-image-2.6-flare',
      gemini: 'gemini-3.1-flash-image',
    },
    defaultImageModel: 'sd-turbo',
    unloadLlmBeforeImageGen: false,
  },
}));

import { imageGenService } from '../image-gen.service';
import { settingsState } from '../settings.service';
import { generateImageTool } from './generate-image.tool';
import type { ConversationImageEntry } from '../../utils/conversation-images';

describe('generateImageTool', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  const sampleImages: ConversationImageEntry[] = [
    {
      id: 'img_1',
      source: 'upload',
      messageId: 'm1',
      role: 'user',
      fileName: 'photo.png',
      mimeType: 'image/png',
      imageData: 'data:image/png;base64,iVBORw0KGgo=',
    },
    {
      id: 'img_2',
      source: 'generated',
      messageId: 'm2',
      role: 'assistant',
      fileName: 'gen.png',
      prompt: 'red car',
      imageData: 'http://localhost:5000/api/image-gen/images/gen.png',
    },
  ];

  it('resolves input_image and reference_images from conversation context and preserves aspect ratio when omitted', async () => {
    const spy = jest.spyOn(imageGenService, 'generateImage').mockResolvedValue({
      imageId: 'out-1',
      fileName: 'out-1.png',
      imageUrl: 'http://localhost:5000/api/image-gen/images/out-1.png',
      prompt: 'watercolor photo',
      modelId: 'sd-turbo',
      modelName: 'SD Turbo',
      width: 704,
      height: 384,
      steps: 8,
      seed: 42,
      mode: 'img2img',
      strength: 0.5,
    });

    const result = await generateImageTool.execute(
      {
        prompt: 'watercolor photo',
        input_image: 'img_1',
        reference_images: ['img_2'],
        strength: 0.5,
      },
      { ollamaModelName: 'gemma4', conversationImages: sampleImages },
    );

    expect(spy).toHaveBeenCalledWith({
      prompt: 'watercolor photo',
      negative_prompt: undefined,
      model_id: 'sd-turbo',
      input_image: 'data:image/png;base64,iVBORw0KGgo=',
      reference_images: ['http://localhost:5000/api/image-gen/images/gen.png'],
      strength: 0.5,
      ollama_model: 'gemma4',
    });
    expect(result.status).toBe('success');
    expect(result.attachment).toMatchObject({
      type: 'generated-image',
      mode: 'img2img',
      strength: 0.5,
    });
  });

  it('returns an actionable error when input_image ID does not exist', async () => {
    const spy = jest.spyOn(imageGenService, 'generateImage');

    const result = await generateImageTool.execute(
      { prompt: 'edit it', input_image: 'img_99' },
      { conversationImages: sampleImages },
    );

    expect(spy).not.toHaveBeenCalled();
    expect(result.status).toBe('error');
    expect(result.message).toContain('img_1 (photo.png)');
  });

  it('validates strength range before invoking the backend', async () => {
    const spy = jest.spyOn(imageGenService, 'generateImage');

    const result = await generateImageTool.execute(
      { prompt: 'edit it', input_image: 'img_1', strength: 1.5 },
      { conversationImages: sampleImages },
    );

    expect(spy).not.toHaveBeenCalled();
    expect(result.status).toBe('error');
    expect(result.message).toContain('strength');
  });

  it('forwards AbortSignal to imageGenService and rethrows AbortError on cancellation', async () => {
    const controller = new AbortController();
    const spy = jest.spyOn(imageGenService, 'generateImage').mockImplementation(async (_req, signal) => {
      return await new Promise((_resolve, reject) => {
        signal?.addEventListener(
          'abort',
          () => {
            const abortError = new Error('The operation was aborted.');
            abortError.name = 'AbortError';
            reject(abortError);
          },
          { once: true },
        );
      });
    });

    const pending = generateImageTool.execute(
      { prompt: 'cyberpunk city' },
      { signal: controller.signal, ollamaModelName: 'gemma4', conversationImages: [] },
    );

    expect(spy).toHaveBeenCalledWith(
      expect.objectContaining({ prompt: 'cyberpunk city', ollama_model: 'gemma4' }),
      controller.signal,
    );

    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('throws AbortError immediately without calling backend when signal is pre-aborted', async () => {
    const controller = new AbortController();
    controller.abort();
    const spy = jest.spyOn(imageGenService, 'generateImage');

    await expect(
      generateImageTool.execute({ prompt: 'cyberpunk city' }, { signal: controller.signal }),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(spy).not.toHaveBeenCalled();
  });

  it('forwards cloud provider, aspect_ratio, and optional costUsd on attachment', async () => {
    const prevProvider = settingsState.imageGenProvider;
    settingsState.imageGenProvider = 'openrouter';
    try {
      const spy = jest.spyOn(imageGenService, 'generateImage').mockResolvedValue({
        imageId: 'cloud-1',
        fileName: 'cloud-1.png',
        imageUrl: 'http://localhost:5000/api/image-gen/images/cloud-1.png',
        prompt: 'a snowy cabin',
        modelId: 'google/gemini-3.1-flash-image',
        modelName: 'google/gemini-3.1-flash-image',
        provider: 'openrouter',
        width: 1024,
        height: 576,
        mode: 'txt2img',
        costUsd: 0.039,
      });

      const result = await generateImageTool.execute(
        { prompt: 'a snowy cabin', aspect_ratio: '16:9' },
        { conversationImages: [] },
      );

      expect(spy).toHaveBeenCalledWith(
        expect.objectContaining({
          provider: 'openrouter',
          model_id: 'google/gemini-3.1-flash-image',
          aspect_ratio: '16:9',
        }),
      );
      expect(result.attachment).toMatchObject({
        type: 'generated-image',
        provider: 'openrouter',
        costUsd: 0.039,
      });
    } finally {
      settingsState.imageGenProvider = prevProvider;
    }
  });
});
