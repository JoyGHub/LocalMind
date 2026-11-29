import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { ImageCleanupService } from './image-cleanup.service';
import { Message } from '../types/interfaces';

describe('ImageCleanupService', () => {
  const originalFetch = globalThis.fetch;
  const originalLocalStorageDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  let memoryStorage: Record<string, string>;

  beforeEach(() => {
    memoryStorage = {};
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: {
        getItem: (key: string) => (key in memoryStorage ? memoryStorage[key] : null),
        setItem: (key: string, value: string) => {
          memoryStorage[key] = value;
        },
        removeItem: (key: string) => {
          delete memoryStorage[key];
        },
      },
    });
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    if (originalLocalStorageDescriptor) {
      Object.defineProperty(globalThis, 'localStorage', originalLocalStorageDescriptor);
    }
    jest.restoreAllMocks();
  });

  it('batches image-gen and upscaler deletions and respects excludeMessages', async () => {
    const fetchMock = jest.fn(async () => new Response(JSON.stringify({ deletedCount: 1 }), { status: 200 })) as jest.MockedFunction<typeof fetch>;
    globalThis.fetch = fetchMock;

    const service = new ImageCleanupService();
    const removed: Message[] = [
      {
        id: 'm1',
        role: 'user',
        content: 'hi',
        timestamp: 1,
        stagedImages: [{ imageId: 'u1', fileName: 'u1.png', imageUrl: 'http://localhost:5000/api/upscale/uploads/u1.png', width: 100, height: 100 }],
      },
      {
        id: 'm2',
        role: 'assistant',
        content: 'done',
        timestamp: 2,
        attachment: { type: 'generated-image', name: 'g1.png', url: 'http://localhost:5000/api/image-gen/images/g1.png' },
      },
      {
        id: 'm3',
        role: 'assistant',
        content: 'shared',
        timestamp: 3,
        attachment: { type: 'generated-image', name: 'shared.png', url: 'http://localhost:5000/api/upscale/images/shared.png' },
      },
    ];
    const kept: Message[] = [
      {
        id: 'm4',
        role: 'assistant',
        content: 'still kept',
        timestamp: 4,
        attachment: { type: 'generated-image', name: 'shared.png', url: 'http://localhost:5000/api/upscale/images/shared.png' },
      },
    ];

    await service.deleteImagesForMessages(removed, { excludeMessages: kept, keepalive: true });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    const [genUrl, genInit] = fetchMock.mock.calls[0];
    expect(String(genUrl)).toBe('http://localhost:5000/api/image-gen/images/delete');
    expect(genInit?.keepalive).toBe(true);
    expect(JSON.parse(String(genInit?.body))).toEqual({ images: ['/api/image-gen/images/g1.png'] });

    const [upUrl, upInit] = fetchMock.mock.calls[1];
    expect(String(upUrl)).toBe('http://localhost:5000/api/upscale/files/delete');
    expect(upInit?.keepalive).toBe(true);
    expect(JSON.parse(String(upInit?.body))).toEqual({
      images: [],
      uploads: ['/api/upscale/uploads/u1.png'],
    });
  });

  it('queues failed deletions when backend is offline and flushes them later', async () => {
    const fetchMock = jest
      .fn<typeof fetch>()
      .mockRejectedValueOnce(new Error('Network error'))
      .mockResolvedValueOnce(new Response(JSON.stringify({ deletedCount: 1 }), { status: 200 }));
    globalThis.fetch = fetchMock;

    const service = new ImageCleanupService();
    await service.deleteImageRefs(['http://localhost:5000/api/image-gen/images/offline-1.png']);

    expect(JSON.parse(memoryStorage.localmind_pending_image_deletions)).toEqual(['/api/image-gen/images/offline-1.png']);

    await service.flushPendingDeletions();

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(memoryStorage.localmind_pending_image_deletions).toBeUndefined();
  });
});
