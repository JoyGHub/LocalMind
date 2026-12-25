import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { FileCleanupService } from './file-cleanup.service';
import type { Message } from '../types/interfaces';

describe('FileCleanupService', () => {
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

  it('batches staged file deletions and respects excludeMessages', async () => {
    const fetchMock = jest.fn(async () => new Response(JSON.stringify({ deletedCount: 1 }), { status: 200 })) as jest.MockedFunction<typeof fetch>;
    globalThis.fetch = fetchMock;

    const service = new FileCleanupService();
    const removed: Message[] = [
      {
        id: 'm1',
        role: 'user',
        content: 'files',
        timestamp: 1,
        stagedFiles: [
          {
            fileId: 'f1',
            fileName: 'f1.pdf',
            originalName: 'old.pdf',
            fileUrl: 'http://localhost:5000/api/files/f1.pdf',
            extension: 'pdf',
            mimeType: 'application/pdf',
            category: 'document',
            sizeBytes: 100,
          },
          {
            fileId: 'shared',
            fileName: 'shared.csv',
            originalName: 'shared.csv',
            fileUrl: 'http://localhost:5000/api/files/shared.csv',
            extension: 'csv',
            mimeType: 'text/csv',
            category: 'text',
            sizeBytes: 50,
          },
        ],
      },
    ];
    const kept: Message[] = [
      {
        id: 'm2',
        role: 'user',
        content: 'keep',
        timestamp: 2,
        stagedFiles: [
          {
            fileId: 'shared',
            fileName: 'shared.csv',
            originalName: 'shared.csv',
            fileUrl: '/api/files/shared.csv',
            extension: 'csv',
            mimeType: 'text/csv',
            category: 'text',
            sizeBytes: 50,
          },
        ],
      },
    ];

    await service.deleteFilesForMessages(removed, { excludeMessages: kept, keepalive: true });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toBe('http://localhost:5000/api/files/delete');
    expect(init?.keepalive).toBe(true);
    expect(JSON.parse(String(init?.body))).toEqual({ files: ['/api/files/f1.pdf'] });
  });

  it('queues failed deletions when backend is offline and flushes them later', async () => {
    const fetchMock = jest
      .fn<typeof fetch>()
      .mockRejectedValueOnce(new Error('Network error'))
      .mockResolvedValueOnce(new Response(JSON.stringify({ deletedCount: 1 }), { status: 200 }));
    globalThis.fetch = fetchMock;

    const service = new FileCleanupService();
    await service.deleteFileRefs(['http://localhost:5000/api/files/offline-1.pdf']);

    expect(JSON.parse(memoryStorage.localmind_pending_file_deletions)).toEqual(['/api/files/offline-1.pdf']);

    await service.flushPendingDeletions();

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(memoryStorage.localmind_pending_file_deletions).toBeUndefined();
  });
});
