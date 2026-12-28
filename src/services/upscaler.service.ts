import {
  UpscaleImageRequest,
  UpscaleImageResult,
  UpscalerInstallProgress,
  UpscalerModelDownloadProgress,
  UpscalerModelsResponse,
  UpscalerStatus,
  UpscalerUploadResult,
} from '../types/interfaces';
import {
  createAbortError,
  createClientRequestId,
  parseApiErrorResponse,
  raceWithAbort,
  readSseStream,
} from '../utils/sse-client';

const IDLE_INSTALL_STATE: UpscalerInstallProgress = {
  status: 'idle',
  stage: 'idle',
  percent: 0,
  message: '',
  error: null,
};

class UpscalerService {
  readonly baseUrl = 'http://localhost:5000';
  private proxyUrl = `${this.baseUrl}/api/upscale`;

  private fallbackStatus(): UpscalerStatus {
    return {
      backendOnline: false,
      installed: false,
      version: null,
      binaryPath: null,
      installPath: 'modules/upscaler/upscayl-ncnn',
      repoUrl: 'https://github.com/upscayl/upscayl-ncnn',
      installState: { ...IDLE_INSTALL_STATE },
    };
  }

  private resolveUrl(url: string): string {
    if (!url) return url;
    return url.startsWith('http') ? url : `${this.baseUrl}${url}`;
  }

  async getStatus(): Promise<UpscalerStatus> {
    try {
      const response = await fetch(`${this.proxyUrl}/status`);
      if (!response.ok) return this.fallbackStatus();
      return await response.json();
    } catch (error) {
      console.warn('Upscaler backend is unavailable:', error);
      return this.fallbackStatus();
    }
  }

  async installEngine(onProgress?: (progress: UpscalerInstallProgress) => void): Promise<UpscalerStatus> {
    const response = await fetch(`${this.proxyUrl}/install`, {
      method: 'POST',
    });

    if (!response.ok) {
      throw await parseApiErrorResponse(response, `upscayl-ncnn install failed (${response.status}).`);
    }

    let lastProgress = null as UpscalerInstallProgress | null;
    const contentType = response.headers.get('content-type') || '';
    if (contentType.includes('text/event-stream') && response.body) {
      await readSseStream<UpscalerInstallProgress>(response, payload => {
        if (payload && typeof payload === 'object') {
          lastProgress = payload;
          onProgress?.(payload);
        }
      });
    } else {
      const text = await response.text();
      if (text) {
        try {
          const payload = JSON.parse(text) as UpscalerInstallProgress;
          lastProgress = payload;
          onProgress?.(payload);
        } catch {
          // Ignore non-JSON body.
        }
      }
    }

    if (lastProgress?.status === 'error' || lastProgress?.stage === 'error') {
      throw new Error(lastProgress.error || lastProgress.message || 'upscayl-ncnn installation failed.');
    }

    return this.getStatus();
  }

  async attachInstallStream(
    onProgress?: (progress: UpscalerInstallProgress) => void,
  ): Promise<{ attached: boolean; status?: UpscalerStatus }> {
    const response = await fetch(`${this.proxyUrl}/install/stream`, { method: 'GET' });
    if (response.status === 204 || response.status === 404) {
      return { attached: false };
    }
    if (!response.ok) {
      throw await parseApiErrorResponse(response, `upscayl-ncnn install stream attach failed (${response.status}).`);
    }

    let lastProgress = null as UpscalerInstallProgress | null;
    await readSseStream<UpscalerInstallProgress>(response, payload => {
      if (payload && typeof payload === 'object') {
        lastProgress = payload;
        onProgress?.(payload);
      }
    });

    if (lastProgress?.status === 'error' || lastProgress?.stage === 'error') {
      throw new Error(lastProgress.error || lastProgress.message || 'upscayl-ncnn installation failed.');
    }

    return { attached: true, status: await this.getStatus() };
  }

  async uninstallEngine(): Promise<UpscalerStatus> {
    const response = await fetch(`${this.proxyUrl}/install`, {
      method: 'DELETE',
    });
    if (!response.ok) {
      throw await parseApiErrorResponse(response, `upscayl-ncnn uninstall failed (${response.status}).`);
    }
    const payload = await response.json().catch(() => null);
    return payload?.status || this.getStatus();
  }

  async getModels(): Promise<UpscalerModelsResponse> {
    try {
      const response = await fetch(`${this.proxyUrl}/models`);
      if (!response.ok) {
        return { models: [], modelsDir: 'models/upscale', installedCount: 0 };
      }
      return await response.json();
    } catch (error) {
      console.warn('Unable to fetch upscaler models:', error);
      return { models: [], modelsDir: 'models/upscale', installedCount: 0 };
    }
  }

  async downloadModel(
    modelId: string,
    onProgress?: (progress: UpscalerModelDownloadProgress) => void,
  ): Promise<void> {
    const response = await fetch(`${this.proxyUrl}/models/${encodeURIComponent(modelId)}/download`, {
      method: 'POST',
    });
    if (!response.ok) {
      throw await parseApiErrorResponse(response, `Upscaler model download failed (${response.status}).`);
    }

    let lastProgress = null as UpscalerModelDownloadProgress | null;
    await readSseStream<UpscalerModelDownloadProgress>(response, progress => {
      lastProgress = progress;
      onProgress?.(progress);
    });

    if (lastProgress?.stage === 'error') {
      throw new Error(lastProgress.error || lastProgress.message || 'Upscaler model download failed.');
    }
  }

  async attachModelDownloadStream(
    modelId: string,
    onProgress?: (progress: UpscalerModelDownloadProgress) => void,
  ): Promise<boolean> {
    const response = await fetch(`${this.proxyUrl}/models/${encodeURIComponent(modelId)}/download/stream`, {
      method: 'GET',
    });
    if (response.status === 204 || response.status === 404) {
      return false;
    }
    if (!response.ok) {
      throw await parseApiErrorResponse(response, `Upscaler model stream attach failed (${response.status}).`);
    }

    let lastProgress = null as UpscalerModelDownloadProgress | null;
    await readSseStream<UpscalerModelDownloadProgress>(response, progress => {
      lastProgress = progress;
      onProgress?.(progress);
    });

    if (lastProgress?.stage === 'error') {
      throw new Error(lastProgress.error || lastProgress.message || 'Upscaler model download failed.');
    }

    return true;
  }

  async deleteModel(modelId: string): Promise<void> {
    const response = await fetch(`${this.proxyUrl}/models/${encodeURIComponent(modelId)}`, {
      method: 'DELETE',
    });
    if (!response.ok) {
      throw await parseApiErrorResponse(response, `Upscaler model delete failed (${response.status}).`);
    }
  }

  async uploadImage(fileOrBase64: File | string): Promise<UpscalerUploadResult> {
    let response: Response;
    if (typeof fileOrBase64 === 'string') {
      response = await fetch(`${this.proxyUrl}/upload`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ image_base64: fileOrBase64 }),
      });
    } else {
      const formData = new FormData();
      formData.append('file', fileOrBase64);
      response = await fetch(`${this.proxyUrl}/upload`, {
        method: 'POST',
        body: formData,
      });
    }

    if (!response.ok) {
      throw await parseApiErrorResponse(response, `Image upload failed (${response.status}).`);
    }

    const payload = (await response.json()) as UpscalerUploadResult;
    return {
      ...payload,
      imageUrl: this.resolveUrl(payload.imageUrl),
    };
  }

  async cancelUpscale(requestId?: string): Promise<void> {
    try {
      await fetch(`${this.proxyUrl}/run/cancel`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(requestId ? { request_id: requestId } : {}),
        keepalive: true,
      });
    } catch {
      // Best-effort backend cancellation.
    }
  }

  async upscaleImage(params: UpscaleImageRequest, signal?: AbortSignal): Promise<UpscaleImageResult> {
    if (signal?.aborted) {
      throw createAbortError();
    }

    const requestId = params.request_id || (signal ? createClientRequestId('upscale-req') : undefined);
    let cancelDispatched = false;
    const handleAbort = () => {
      if (!requestId || cancelDispatched) return;
      cancelDispatched = true;
      void this.cancelUpscale(requestId);
    };
    signal?.addEventListener('abort', handleAbort, { once: true });

    try {
      const response = await raceWithAbort(
        fetch(`${this.proxyUrl}/run`, {
          method: 'POST',
          ...(signal ? { signal } : {}),
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ...params,
            ...(requestId ? { request_id: requestId } : {}),
          }),
        }),
        signal,
      );

      const body = await raceWithAbort(response.text(), signal);
      let payload: any = null;
      try {
        payload = body ? JSON.parse(body) : null;
      } catch {
        payload = null;
      }
      if (!response.ok) {
        throw new Error(payload?.error || body || `Image upscaling failed (${response.status}).`);
      }
      if (!payload?.imageUrl) {
        throw new Error('Image upscaling returned no image.');
      }

      return {
        ...payload,
        imageUrl: this.resolveUrl(payload.imageUrl),
      } as UpscaleImageResult;
    } finally {
      signal?.removeEventListener('abort', handleAbort);
    }
  }
}

export const upscalerService = new UpscalerService();
