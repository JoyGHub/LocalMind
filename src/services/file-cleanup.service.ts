import type { Message } from '../types/interfaces';
import { extractServerFilePathsFromMessages, normalizeLocalServerFilePath } from '../utils/conversation-files';

const PENDING_FILE_DELETIONS_STORAGE_KEY = 'localmind_pending_file_deletions';

interface DeleteOptions {
  keepalive?: boolean;
  excludeMessages?: Message[];
}

export class FileCleanupService {
  readonly baseUrl = 'http://localhost:5000';
  private flushPromise: Promise<void> | null = null;

  private readPendingQueue(): string[] {
    if (typeof localStorage === 'undefined') return [];
    try {
      const raw = localStorage.getItem(PENDING_FILE_DELETIONS_STORAGE_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return [];
      return parsed
        .map(item => (typeof item === 'string' ? normalizeLocalServerFilePath(item) : undefined))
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
        localStorage.removeItem(PENDING_FILE_DELETIONS_STORAGE_KEY);
      } else {
        localStorage.setItem(PENDING_FILE_DELETIONS_STORAGE_KEY, JSON.stringify(deduped));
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

  private async postDeleteBatch(batchPaths: string[], keepalive: boolean): Promise<string[]> {
    if (typeof fetch !== 'function' || batchPaths.length === 0) return [];

    try {
      const response = await fetch(`${this.baseUrl}/api/files/delete`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ files: batchPaths }),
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

  async deleteFileRefs(refs: string[], options: { keepalive?: boolean; queueOnFailure?: boolean } = {}): Promise<void> {
    const keepalive = Boolean(options.keepalive);
    const queueOnFailure = options.queueOnFailure ?? true;
    const normalizedRefs = Array.from(
      new Set(refs.map(ref => normalizeLocalServerFilePath(ref)).filter((ref): ref is string => Boolean(ref))),
    );
    if (normalizedRefs.length === 0) return;

    const failedPaths = await this.postDeleteBatch(normalizedRefs, keepalive);
    if (queueOnFailure && failedPaths.length > 0) {
      this.enqueuePending(failedPaths);
    }
  }

  async deleteFilesForMessages(messages: Message[], options: DeleteOptions = {}): Promise<void> {
    const targetPaths = extractServerFilePathsFromMessages(messages);
    if (targetPaths.length === 0) return;

    let filteredPaths = targetPaths;
    if (options.excludeMessages && options.excludeMessages.length > 0) {
      const preserved = new Set(extractServerFilePathsFromMessages(options.excludeMessages));
      filteredPaths = targetPaths.filter(path => !preserved.has(path));
    }

    if (filteredPaths.length === 0) return;
    await this.deleteFileRefs(filteredPaths, { keepalive: options.keepalive });
  }

  async flushPendingDeletions(): Promise<void> {
    if (this.flushPromise) {
      return this.flushPromise;
    }

    const pending = this.readPendingQueue();
    if (pending.length === 0 || typeof fetch !== 'function') return;

    this.flushPromise = (async () => {
      const retryPaths = await this.postDeleteBatch(pending, false);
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

export const fileCleanupService = new FileCleanupService();
