import { afterEach, describe, expect, it, jest } from '@jest/globals';

jest.mock('../settings.service', () => ({
  settingsState: {
    defaultUpscaleScale: 2,
    defaultUpscalerModel: 'realesrgan-x4plus',
    upscalerTileSize: 128,
    upscalerGpuId: 'auto',
    upscalerOutputFormat: 'png',
    autoInstallUpscaler: true,
  },
}));

import { upscalerService } from '../upscaler.service';
import { upscaleImageTool } from './upscale-image.tool';
import type { ConversationImageEntry } from '../../utils/conversation-images';

describe('upscaleImageTool', () => {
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
      stagedImageId: 'staged-uuid-1',
      width: 512,
      height: 384,
    },
    {
      id: 'img_2',
      source: 'generated',
      messageId: 'm2',
      role: 'assistant',
      fileName: 'gen-2.png',
      prompt: 'cyberpunk cat',
      imageData: 'http://localhost:5000/api/image-gen/images/gen-2.png',
      stagedImageId: 'gen-2.png',
      width: 1024,
      height: 1024,
    },
  ];

  it('upscales the active image using user defaults and returns generated-image attachment', async () => {
    const spy = jest.spyOn(upscalerService, 'upscaleImage').mockResolvedValue({
      imageId: 'up-1',
      fileName: 'up-1.png',
      imageUrl: 'http://localhost:5000/api/upscale/images/up-1.png',
      modelName: 'realesrgan-x4plus-anime',
      originalWidth: 1024,
      originalHeight: 1024,
      width: 3072,
      height: 3072,
      scale: 3,
    });

    const result = await upscaleImageTool.execute(
      { scale: 3, style: 'anime' },
      { conversationImages: sampleImages, activeImageId: 'gen-2.png' },
    );

    expect(spy).toHaveBeenCalledWith(
      {
        source_image_id: 'gen-2.png',
        scale: 3,
        style: 'anime',
        default_model_id: 'realesrgan-x4plus',
        tile_size: 128,
        gpu_id: 'auto',
        output_format: 'png',
        auto_install: true,
      },
      undefined,
    );
    expect(result.status).toBe('success');
    expect(result.message).toContain('Upscaled 3x'.replace('U', 'u'));
    expect(result.message).toContain('1024x1024 to 3072x3072');
    expect(result.attachment).toEqual({
      type: 'generated-image',
      url: 'http://localhost:5000/api/upscale/images/up-1.png',
      name: 'up-1.png',
      prompt: 'Upscaled 3x (3072x3072)',
      modelName: 'realesrgan-x4plus-anime',
      width: 3072,
      height: 3072,
    });
  });

  it('falls back to defaultUpscaleScale and latest image when scale is omitted', async () => {
    const spy = jest.spyOn(upscalerService, 'upscaleImage').mockResolvedValue({
      imageId: 'up-2',
      fileName: 'up-2.png',
      imageUrl: 'http://localhost:5000/api/upscale/images/up-2.png',
      modelName: 'realesrgan-x4plus',
      originalWidth: 512,
      originalHeight: 384,
      width: 1024,
      height: 768,
      scale: 2,
    });

    const result = await upscaleImageTool.execute({}, { conversationImages: [sampleImages[0]] });

    expect(spy).toHaveBeenCalledWith(
      expect.objectContaining({
        source_image_id: 'staged-uuid-1',
        scale: 2,
      }),
      undefined,
    );
    expect(result.status).toBe('success');
  });

  it('returns an actionable error when no image exists in conversation', async () => {
    const spy = jest.spyOn(upscalerService, 'upscaleImage');
    const result = await upscaleImageTool.execute({ scale: 2 }, { conversationImages: [] });
    expect(spy).not.toHaveBeenCalled();
    expect(result.status).toBe('error');
  });

  it('forwards AbortSignal and rethrows AbortError when cancelled', async () => {
    const controller = new AbortController();
    controller.abort();
    const spy = jest.spyOn(upscalerService, 'upscaleImage');

    await expect(
      upscaleImageTool.execute({ scale: 2 }, { signal: controller.signal, conversationImages: sampleImages }),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(spy).not.toHaveBeenCalled();
  });
});
