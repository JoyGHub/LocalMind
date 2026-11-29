import { Message } from '../types/interfaces';
import { extractServerImagePathsFromMessages, normalizeLocalServerImagePath } from '../utils/conversation-images';

const PENDING_DELETIONS_STORAGE_KEY = 'localmind_pending_image_deletions';

interface DeleteOptions {
  keepalive?: boolean;
  excludeMessages?: Message[];
}

export class ImageCleanupService {
  readonly baseUrl = 'http://localhost:5000';
  private flushPromise: Promise<void> | null = null;

  private readPendingQueue(): string[] {
    if (typeof localStorage === 'undefined') return [];
    try {
      const raw = localStorage.getItem(PENDING_DELETIONS_STORAGE_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return [];
      return parsed
        .map(item => (typeof item === 'string' ? normalizeLocalServerImagePath(item) : undefined))
        .filter((item): item is string => Boolean(item));
    } catch {
      return [];
    }
  }

  private writePendingQueue(paths: string[]): void {
    if (typeof localStorage === 'undefined') return;
    try {
      const deduped = Array.from(new Set(paths));
      if (deduped.length === 0) {
        localStorage.removeItem(PENDING_DELETIONS_STORAGE_KEY);
      } else {
        localStorage.setItem(PENDING_DELETIONS_STORAGE_KEY, JSON.stringify(deduped));
      }
    } catch {
      // Ignore storage quota or private mode failures.
    }
  }

  private enqueuePending(paths: string[]): void {
    if (paths.length === 0) return;
    const existing = this.readPendingQueue();
    this.writePendingQueue([...existing, ...paths]);
  }

  private groupPaths(paths: string[]) {
    const imageGenImages: string[] = [];
    const upscaleImages: string[] = [];
    const upscaleUploads: string[] = [];

    for (const rawPath of paths) {
      const normalized = normalizeLocalServerImagePath(rawPath);
      if (!normalized) continue;
      if (normalized.startsWith('/api/image-gen/images/')) {
        imageGenImages.push(normalized);
      } else if (normalized.startsWith('/api/upscale/images/')) {
        upscaleImages.push(normalized);
      } else if (normalized.startsWith('/api/upscale/uploads/')) {
        upscaleUploads.push(normalized);
      }
    }

    return { imageGenImages, upscaleImages, upscaleUploads };
  }

  private async postDeleteBatch(url: string, body: Record<string, unknown>, batchPaths: string[], keepalive: boolean): Promise<string[]> {
    if (typeof fetch !== 'function') return [];

    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        ...(keepalive ? { keepalive: true } : {}),
      });
      if (!response.ok && response.status >= 500) {
        return batchPaths;
      }
      return [];
    } catch {
      return batchPaths;
    }
  }

  async deleteImageRefs(refs: string[], options: { keepalive?: boolean; queueOnFailure?: boolean } = {}): Promise<void> {
    const keepalive = Boolean(options.keepalive);
    const queueOnFailure = options.queueOnFailure ?? true;
    const normalizedRefs = Array.from(
      new Set(refs.map(ref => normalizeLocalServerImagePath(ref)).filter((ref): ref is string => Boolean(ref))),
    );
    if (normalizedRefs.length === 0) return;

    const { imageGenImages, upscaleImages, upscaleUploads } = this.groupPaths(normalizedRefs);
    const failedBatches: Promise<string[]>[] = [];

    if (imageGenImages.length > 0) {
      failedBatches.push(
        this.postDeleteBatch(
          `${this.baseUrl}/api/image-gen/images/delete`,
          { images: imageGenImages },
          imageGenImages,
          keepalive,
        ),
      );
    }

    if (upscaleImages.length > 0 || upscaleUploads.length > 0) {
      failedBatches.push(
        this.postDeleteBatch(
          `${this.baseUrl}/api/upscale/files/delete`,
          { images: upscaleImages, uploads: upscaleUploads },
          [...upscaleImages, ...upscaleUploads],
          keepalive,
        ),
      );
    }

    const failedResults = await Promise.all(failedBatches);
    const failedPaths = failedResults.flat();
    if (queueOnFailure && failedPaths.length > 0) {
      this.enqueuePending(failedPaths);
    }
  }

  async deleteImagesForMessages(messages: Message[], options: DeleteOptions = {}): Promise<void> {
    const targetPaths = extractServerImagePathsFromMessages(messages);
    if (targetPaths.length === 0) return;

    let filteredPaths = targetPaths;
    if (options.excludeMessages && options.excludeMessages.length > 0) {
      const preserved = new Set(extractServerImagePathsFromMessages(options.excludeMessages));
      filteredPaths = targetPaths.filter(path => !preserved.has(path));
    }

    if (filteredPaths.length === 0) return;
    await this.deleteImageRefs(filteredPaths, { keepalive: options.keepalive });
  }

  async flushPendingDeletions(): Promise<void> {
    if (this.flushPromise) {
      return this.flushPromise;
    }

    const pending = this.readPendingQueue();
    if (pending.length === 0 || typeof fetch !== 'function') return;

    this.flushPromise = (async () => {
      const { imageGenImages, upscaleImages, upscaleUploads } = this.groupPaths(pending);
      const retryPaths: string[] = [];

      const results = await Promise.all([
        imageGenImages.length > 0
          ? this.postDeleteBatch(`${this.baseUrl}/api/image-gen/images/delete`, { images: imageGenImages }, imageGenImages, false)
          : Promise.resolve([]),
        upscaleImages.length > 0 || upscaleUploads.length > 0
          ? this.postDeleteBatch(
              `${this.baseUrl}/api/upscale/files/delete`,
              { images: upscaleImages, uploads: upscaleUploads },
              [...upscaleImages, ...upscaleUploads],
              false,
            )
          : Promise.resolve([]),
      ]);

      for (const failed of results) {
        retryPaths.push(...failed);
      }

      const currentQueue = this.readPendingQueue();
      const processedSet = new Set(pending);
      const newlyAddedWhileFlushing = currentQueue.filter(item => !processedSet.has(item));
      this.writePendingQueue([...retryPaths, ...newlyAddedWhileFlushing]);
    })().finally(() => {
      this.flushPromise = null;
    });

    return this.flushPromise;
  }
}

export const imageCleanupService = new ImageCleanupService();
