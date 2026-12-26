import { afterEach, describe, expect, it, jest } from '@jest/globals';
import { compressImageTool } from './compress-image.tool';
import { extractServerImagePathsFromMessages, type ConversationImageEntry } from '../../utils/conversation-images';
import type { Message } from '../../types/interfaces';

describe('compress_image tool', () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  it('prefers inline data URI for uploaded images and returns compression attachment metadata', async () => {
    const entries: ConversationImageEntry[] = [
      {
        id: 'img_1',
        source: 'upload',
        messageId: 'm1',
        role: 'user',
        fileName: 'vacation.jpg',
        imageData: 'data:image/jpeg;base64,/9j/4AAQ',
        stagedImageId: 'staged-uuid.png',
        width: 2400,
        height: 1600,
      },
    ];

    const fetchMock = jest.fn(async (_url: any, init: any) => {
      const payload = JSON.parse(String(init?.body || '{}'));
      expect(payload.image_base64).toBe('data:image/jpeg;base64,/9j/4AAQ');
      expect(payload.source_image_id).toBeUndefined();
      expect(payload.format).toBe('webp');
      expect(payload.quality).toBe(75);
      expect(payload.max_width).toBe(1200);
      expect(payload.strip_metadata).toBe(true);

      return {
        ok: true,
        status: 200,
        json: async () => ({
          status: 'success',
          imageId: 'compressed_abc123',
          fileName: 'compressed_abc123.webp',
          imageUrl: '/api/upscale/images/compressed_abc123.webp',
          format: 'webp',
          originalFormat: 'jpeg',
          originalBytes: 1_500_000,
          compressedBytes: 150_000,
          savedBytes: 1_350_000,
          savedPercent: 90.0,
          originalWidth: 2400,
          originalHeight: 1600,
          width: 1200,
          height: 800,
          quality: 75,
          metadataStripped: true,
          targetSizeKb: null,
          targetMet: null,
        }),
      } as any;
    });
    globalThis.fetch = fetchMock as any;

    const result = await compressImageTool.execute(
      { image_id: 'img_1', format: 'webp', quality: 75, max_width: 1200 },
      { conversationImages: entries, activeImageId: 'staged-uuid.png' },
    );

    expect(result.status).toBe('success');
    expect(result.savedPercent).toBe(90.0);
    expect(result.attachment).toMatchObject({
      type: 'generated-image',
      url: 'http://localhost:5000/api/upscale/images/compressed_abc123.webp',
      name: 'vacation-compressed.webp',
      width: 1200,
      height: 800,
      compression: {
        format: 'webp',
        originalFormat: 'jpeg',
        originalBytes: 1_500_000,
        compressedBytes: 150_000,
        savedBytes: 1_350_000,
        savedPercent: 90.0,
        metadataStripped: true,
      },
    });

    // Verify compressed image URL is automatically discovered for server cleanup
    const msg: Message = {
      id: 'a1',
      role: 'assistant',
      content: 'Compressed!',
      timestamp: Date.now(),
      attachments: [result.attachment],
    };
    expect(extractServerImagePathsFromMessages([msg])).toEqual(['/api/upscale/images/compressed_abc123.webp']);
  });

  it('uses source_image_id for generated images and normalizes jpg format', async () => {
    const entries: ConversationImageEntry[] = [
      {
        id: 'img_1',
        source: 'generated',
        messageId: 'm1',
        role: 'assistant',
        fileName: 'gen_1.png',
        imageData: 'http://localhost:5000/api/image-gen/images/gen_1.png',
        stagedImageId: 'gen_1.png',
      },
    ];

    globalThis.fetch = jest.fn(async (_url: any, init: any) => {
      const payload = JSON.parse(String(init?.body || '{}'));
      expect(payload.source_image_id).toBe('gen_1.png');
      expect(payload.format).toBe('jpeg');
      expect(payload.target_size_kb).toBe(200);
      return {
        ok: true,
        status: 200,
        json: async () => ({
          status: 'success',
          imageId: 'compressed_xyz',
          fileName: 'compressed_xyz.jpg',
          imageUrl: '/api/upscale/images/compressed_xyz.jpg',
          format: 'jpeg',
          originalFormat: 'png',
          originalBytes: 900_000,
          compressedBytes: 185_000,
          savedBytes: 715_000,
          savedPercent: 79.4,
          originalWidth: 1024,
          originalHeight: 1024,
          width: 1024,
          height: 1024,
          quality: 74,
          metadataStripped: true,
          targetSizeKb: 200,
          targetMet: true,
        }),
      } as any;
    }) as any;

    const result = await compressImageTool.execute(
      { format: 'jpg', target_size_kb: 200 },
      { conversationImages: entries },
    );

    expect(result.status).toBe('success');
    expect(result.attachment?.name).toBe('gen_1-compressed.jpg');
    expect(result.attachment?.compression?.targetMet).toBe(true);
  });

  it('returns clear errors when no image exists or format is invalid', async () => {
    const noImage = await compressImageTool.execute({}, { conversationImages: [] });
    expect(noImage.status).toBe('error');
    expect(noImage.message).toMatch(/no uploaded or generated image/i);

    const badFormat = await compressImageTool.execute(
      { format: 'tiff' as any },
      {
        conversationImages: [
          {
            id: 'img_1',
            source: 'upload',
            messageId: 'm1',
            role: 'user',
            imageData: 'data:image/png;base64,iVBOR',
          },
        ],
      },
    );
    expect(badFormat.status).toBe('error');
    expect(badFormat.message).toMatch(/format must be one of/i);
  });
});
