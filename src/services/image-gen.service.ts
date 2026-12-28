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
import {
  createAbortError,
  createClientRequestId,
  parseApiErrorResponse,
  raceWithAbort,
  readSseStream,
} from '../utils/sse-client';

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

  private parseErrorResponse(response: Response, fallback: string): Promise<Error> {
    return parseApiErrorResponse(response, fallback);
  }

  private readSseStream<T>(response: Response, onEvent: (payload: T) => void): Promise<void> {
    return readSseStream(response, onEvent);
  }

  private createAbortError(): Error {
    return createAbortError();
  }

  private createRequestId(): string {
    return createClientRequestId('img-req');
  }

  private raceWithAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
    return raceWithAbort(promise, signal);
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

    let lastProgress = null as ImageGenInstallProgress | null;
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

  async attachInstallStream(
    onProgress?: (progress: ImageGenInstallProgress) => void,
  ): Promise<{ attached: boolean; status?: ImageGenEngineStatus }> {
    const response = await fetch(`${this.proxyUrl}/install/stream`, { method: 'GET' });
    if (response.status === 204 || response.status === 404) {
      return { attached: false };
    }
    if (!response.ok) {
      throw await this.parseErrorResponse(response, `Image engine stream attach failed (${response.status}).`);
    }

    let lastProgress = null as ImageGenInstallProgress | null;
    await this.readSseStream<Partial<ImageGenInstallProgress> & { installState?: ImageGenInstallProgress }>(response, payload => {
      const progress = payload.installState || (payload as ImageGenInstallProgress);
      if (progress && typeof progress === 'object') {
        lastProgress = progress;
        onProgress?.(progress);
      }
    });

    if (lastProgress?.status === 'error' || lastProgress?.stage === 'error') {
      throw new Error(lastProgress.error || lastProgress.message || 'Image engine installation failed.');
    }

    return { attached: true, status: await this.getStatus() };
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

    let lastProgress = null as ImageGenMoveProgress | null;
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

  async attachMoveStorageStream(
    onProgress?: (progress: ImageGenMoveProgress) => void,
  ): Promise<{ attached: boolean; status?: ImageGenEngineStatus }> {
    const response = await fetch(`${this.proxyUrl}/storage/move/stream`, { method: 'GET' });
    if (response.status === 204 || response.status === 404) {
      return { attached: false };
    }
    if (!response.ok) {
      throw await this.parseErrorResponse(response, `Failed to attach storage move stream (${response.status}).`);
    }

    let lastProgress = null as ImageGenMoveProgress | null;
    await this.readSseStream<ImageGenMoveProgress>(response, progress => {
      if (progress && typeof progress === 'object') {
        lastProgress = progress;
        onProgress?.(progress);
      }
    });

    if (lastProgress?.status === 'error' || lastProgress?.stage === 'error') {
      throw new Error(lastProgress.error || lastProgress.message || 'Failed to move image generation files.');
    }

    return { attached: true, status: await this.getStatus() };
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

    let lastProgress = null as ImageGenModelDownloadProgress | null;
    await this.readSseStream<ImageGenModelDownloadProgress>(response, progress => {
      lastProgress = progress;
      onProgress?.(progress);
    });

    if (lastProgress?.stage === 'error') {
      throw new Error(lastProgress.error || lastProgress.message || 'Image model download failed.');
    }
  }

  async attachModelDownloadStream(
    modelId: string,
    onProgress?: (progress: ImageGenModelDownloadProgress) => void,
  ): Promise<boolean> {
    const response = await fetch(
      `${this.proxyUrl}/models/${encodeURIComponent(modelId)}/download/stream`,
      { method: 'GET' },
    );
    if (response.status === 204 || response.status === 404) {
      return false;
    }
    if (!response.ok) {
      throw await this.parseErrorResponse(response, `Image model stream attach failed (${response.status}).`);
    }

    let lastProgress = null as ImageGenModelDownloadProgress | null;
    await this.readSseStream<ImageGenModelDownloadProgress>(response, progress => {
      lastProgress = progress;
      onProgress?.(progress);
    });

    if (lastProgress?.stage === 'error') {
      throw new Error(lastProgress.error || lastProgress.message || 'Image model download failed.');
    }

    return true;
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
