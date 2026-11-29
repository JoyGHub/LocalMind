import {
  ImageGenBackendType,
  ImageGenEngineStatus,
  ImageGenInstallProgress,
  ImageGenModelDownloadProgress,
  ImageGenModelsResponse,
  ImageGenMoveProgress,
  ImageGenRequest,
  ImageGenResult,
} from '../types/interfaces';
import { settingsState } from './settings.service';
import { normalizeImageDataUriForGeneration } from '../utils/image-normalize';

const IDLE_INSTALL_STATE: ImageGenInstallProgress = {
  status: 'idle',
  stage: 'idle',
  percent: 0,
  message: '',
  error: null,
};

class ImageGenService {
  readonly baseUrl = 'http://localhost:5000';
  private proxyUrl = `${this.baseUrl}/api/image-gen`;

  private async parseErrorResponse(response: Response, fallback: string): Promise<Error> {
    const body = await response.text();
    try {
      const parsed = body ? JSON.parse(body) : null;
      if (parsed?.error) return new Error(String(parsed.error));
    } catch {
      // Ignore invalid JSON and fall back to raw body.
    }
    return new Error(body || fallback);
  }

  private async readSseStream<T>(response: Response, onEvent: (payload: T) => void): Promise<void> {
    if (!response.body) return;
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    const processEvent = (eventText: string) => {
      const dataLines = eventText
        .split('\n')
        .filter(line => line.startsWith('data:'))
        .map(line => line.slice(5).trim())
        .filter(Boolean);
      if (!dataLines.length) return;

      try {
        const payload = JSON.parse(dataLines.join('\n')) as T;
        onEvent(payload);
      } catch {
        // Ignore malformed SSE frames and keep the stream alive.
      }
    };

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n');
      let boundary = buffer.indexOf('\n\n');
      while (boundary >= 0) {
        processEvent(buffer.slice(0, boundary));
        buffer = buffer.slice(boundary + 2);
        boundary = buffer.indexOf('\n\n');
      }
    }
    if (buffer.trim()) processEvent(buffer);
  }

  private createAbortError(): Error {
    const error = new Error('The operation was aborted.');
    error.name = 'AbortError';
    return error;
  }

  private createRequestId(): string {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID();
    }
    return `img-req-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  }

  private raceWithAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
    if (!signal) return promise;
    if (signal.aborted) {
      promise.catch(() => {});
      return Promise.reject(this.createAbortError());
    }
    return new Promise<T>((resolve, reject) => {
      const onAbort = () => {
        promise.catch(() => {});
        reject(this.createAbortError());
      };
      signal.addEventListener('abort', onAbort, { once: true });
      promise.then(
        value => {
          signal.removeEventListener('abort', onAbort);
          resolve(value);
        },
        error => {
          signal.removeEventListener('abort', onAbort);
          reject(error);
        },
      );
    });
  }

  async cancelGeneration(requestId?: string): Promise<void> {
    try {
      await fetch(`${this.proxyUrl}/generate/cancel`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(requestId ? { request_id: requestId } : {}),
        keepalive: true,
      });
    } catch {
      // Best-effort backend cancellation; ignore network errors when aborting.
    }
  }

  async generateImage(request: ImageGenRequest, signal?: AbortSignal): Promise<ImageGenResult> {
    if (signal?.aborted) {
      throw this.createAbortError();
    }

    const normalizedInputImage = request.input_image
      ? await this.raceWithAbort(normalizeImageDataUriForGeneration(request.input_image), signal)
      : undefined;
    if (signal?.aborted) {
      throw this.createAbortError();
    }

    const normalizedReferenceImages = request.reference_images?.length
      ? await this.raceWithAbort(
          Promise.all(request.reference_images.map(image => normalizeImageDataUriForGeneration(image))),
          signal,
        )
      : undefined;
    if (signal?.aborted) {
      throw this.createAbortError();
    }

    const requestId = request.request_id || (signal ? this.createRequestId() : undefined);
    let cancelDispatched = false;
    const handleAbort = () => {
      if (!requestId || cancelDispatched) return;
      cancelDispatched = true;
      void this.cancelGeneration(requestId);
    };
    signal?.addEventListener('abort', handleAbort, { once: true });

    try {
      const response = await this.raceWithAbort(
        fetch(`${this.proxyUrl}/generate`, {
          method: 'POST',
          ...(signal ? { signal } : {}),
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ...request,
            ...(requestId ? { request_id: requestId } : {}),
            ...(normalizedInputImage ? { input_image: normalizedInputImage } : {}),
            ...(normalizedReferenceImages?.length ? { reference_images: normalizedReferenceImages } : {}),
            model_id: request.model_id || settingsState.defaultImageModel || undefined,
            unload_ollama: settingsState.unloadLlmBeforeImageGen,
            ...(settingsState.unloadLlmBeforeImageGen ? { ollama_model: request.ollama_model } : {}),
          }),
        }),
        signal,
      );

      const body = await this.raceWithAbort(response.text(), signal);
      let payload: any = null;
      try {
        payload = body ? JSON.parse(body) : null;
      } catch {
        payload = null;
      }
      if (!response.ok) {
        throw new Error(payload?.error || body || `Image generation failed (${response.status}).`);
      }
      if (!payload?.imageUrl) {
        throw new Error('Image generation returned no image.');
      }

      return {
        ...payload,
        imageUrl: payload.imageUrl.startsWith('http')
          ? payload.imageUrl
          : `${this.baseUrl}${payload.imageUrl}`,
      } as ImageGenResult;
    } finally {
      signal?.removeEventListener('abort', handleAbort);
    }
  }

  private fallbackStatus(): ImageGenEngineStatus {
    return {
      backendOnline: false,
      installed: false,
      version: null,
      backend: null,
      detectedBackend: 'auto',
      availableBackends: ['auto', 'cuda', 'vulkan', 'metal', 'cpu'],
      platform: '',
      installPath: 'modules/image-gen/sdcpp',
      repoUrl: 'https://github.com/leejet/stable-diffusion.cpp',
      installState: { ...IDLE_INSTALL_STATE },
    };
  }

  async getStatus(): Promise<ImageGenEngineStatus> {
    try {
      const response = await fetch(`${this.proxyUrl}/status`);
      if (!response.ok) return this.fallbackStatus();
      return await response.json();
    } catch (error) {
      console.warn('Image generation backend is unavailable:', error);
      return this.fallbackStatus();
    }
  }

  async installEngine(
    backend: ImageGenBackendType,
    onProgress?: (progress: ImageGenInstallProgress) => void,
    drive?: string,
  ): Promise<ImageGenEngineStatus> {
    const response = await fetch(`${this.proxyUrl}/install`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ backend, ...(drive ? { drive } : {}) }),
    });

    if (!response.ok) {
      throw await this.parseErrorResponse(response, `Image engine install failed (${response.status}).`);
    }

    let lastProgress: ImageGenInstallProgress | null = null;
    const contentType = response.headers.get('content-type') || '';
    if (contentType.includes('text/event-stream') && response.body) {
      await this.readSseStream<Partial<ImageGenInstallProgress> & { installState?: ImageGenInstallProgress }>(response, payload => {
        const progress = payload.installState || (payload as ImageGenInstallProgress);
        if (progress && typeof progress === 'object') {
          lastProgress = progress;
          onProgress?.(progress);
        }
      });
    } else {
      const text = await response.text();
      if (text) {
        try {
          const payload = JSON.parse(text) as Partial<ImageGenInstallProgress> & {
            installState?: ImageGenInstallProgress;
          };
          const progress = payload.installState || (payload as ImageGenInstallProgress);
          if (progress.status) {
            lastProgress = progress as ImageGenInstallProgress;
            onProgress?.(progress as ImageGenInstallProgress);
          }
        } catch {
          // Standard JSON responses are optional to carry progress.
        }
      }
    }

    if (lastProgress?.status === 'error' || lastProgress?.stage === 'error') {
      throw new Error(lastProgress.error || lastProgress.message || 'Image engine installation failed.');
    }

    return this.getStatus();
  }

  async uninstallEngine(includeModels = false): Promise<ImageGenEngineStatus> {
    const response = await fetch(`${this.proxyUrl}/install?includeModels=${includeModels ? 'true' : 'false'}`, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ includeModels }),
    });
    if (!response.ok) {
      throw await this.parseErrorResponse(response, `Image engine uninstall failed (${response.status}).`);
    }
    const payload = await response.json().catch(() => null);
    return payload?.status || this.getStatus();
  }

  async setStorageDrive(drive: string): Promise<ImageGenEngineStatus> {
    const response = await fetch(`${this.proxyUrl}/storage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ drive }),
    });
    if (!response.ok) {
      throw await this.parseErrorResponse(response, `Failed to set storage drive (${response.status}).`);
    }
    return response.json();
  }

  async moveStorage(drive: string, onProgress?: (progress: ImageGenMoveProgress) => void): Promise<ImageGenEngineStatus> {
    const response = await fetch(`${this.proxyUrl}/storage/move`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ drive }),
    });
    if (!response.ok) {
      throw await this.parseErrorResponse(response, `Failed to move storage (${response.status}).`);
    }

    let lastProgress: ImageGenMoveProgress | null = null;
    await this.readSseStream<ImageGenMoveProgress>(response, progress => {
      if (progress && typeof progress === 'object') {
        lastProgress = progress;
        onProgress?.(progress);
      }
    });

    if (lastProgress?.status === 'error' || lastProgress?.stage === 'error') {
      throw new Error(lastProgress.error || lastProgress.message || 'Failed to move image generation files.');
    }

    return this.getStatus();
  }

  async getModels(): Promise<ImageGenModelsResponse> {
    try {
      const response = await fetch(`${this.proxyUrl}/models`);
      if (!response.ok) {
        return { models: [], modelsDir: 'models/image', installedCount: 0 };
      }
      return await response.json();
    } catch (error) {
      console.warn('Unable to fetch image generation models:', error);
      return { models: [], modelsDir: 'models/image', installedCount: 0 };
    }
  }

  async downloadModel(
    modelId: string,
    onProgress?: (progress: ImageGenModelDownloadProgress) => void,
  ): Promise<void> {
    const response = await fetch(
      `${this.proxyUrl}/models/${encodeURIComponent(modelId)}/download`,
      { method: 'POST' },
    );
    if (!response.ok) {
      throw await this.parseErrorResponse(response, `Image model download failed (${response.status}).`);
    }

    await this.readSseStream<ImageGenModelDownloadProgress>(response, progress => {
      onProgress?.(progress);
    });
  }

  async deleteModel(modelId: string): Promise<void> {
    const response = await fetch(
      `${this.proxyUrl}/models/${encodeURIComponent(modelId)}`,
      { method: 'DELETE' },
    );
    if (!response.ok) {
      throw await this.parseErrorResponse(response, `Image model delete failed (${response.status}).`);
    }
  }

  async deleteAllModels(): Promise<ImageGenEngineStatus> {
    const response = await fetch(`${this.proxyUrl}/models`, {
      method: 'DELETE',
    });
    if (!response.ok) {
      throw await this.parseErrorResponse(response, `Failed to delete image models (${response.status}).`);
    }
    const payload = await response.json().catch(() => null);
    return payload?.status || this.getStatus();
  }
}

export const imageGenService = new ImageGenService();
