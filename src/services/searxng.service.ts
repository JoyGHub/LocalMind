import { SearxngInstallProgress, SearxngStatus } from '../types/interfaces';
import { parseApiErrorResponse, readSseStream } from '../utils/sse-client';

class SearxngService {
  readonly baseUrl = 'http://localhost:5000';
  private readonly proxyUrl = `${this.baseUrl}/api/searxng`;

  async getStatus(): Promise<SearxngStatus> {
    const response = await fetch(`${this.proxyUrl}/status`);
    if (!response.ok) {
      throw await parseApiErrorResponse(response, `SearXNG status request failed (${response.status}).`);
    }
    return response.json();
  }

  async install(onProgress?: (progress: SearxngInstallProgress) => void): Promise<SearxngStatus> {
    const response = await fetch(`${this.proxyUrl}/install`, { method: 'POST' });
    if (!response.ok) {
      throw await parseApiErrorResponse(response, `SearXNG install failed (${response.status}).`);
    }

    let lastProgress: SearxngInstallProgress | null = null;
    await readSseStream<SearxngInstallProgress>(response, progress => {
      lastProgress = progress;
      onProgress?.(progress);
    });
    if (lastProgress?.status === 'error' || lastProgress?.stage === 'error') {
      throw new Error(lastProgress.error || lastProgress.message || 'SearXNG installation failed.');
    }
    if (!lastProgress || lastProgress.status !== 'completed') {
      throw new Error('SearXNG installation ended without a completion event.');
    }
    return this.getStatus();
  }

  async attachInstallStream(
    onProgress?: (progress: SearxngInstallProgress) => void,
  ): Promise<{ attached: boolean; status?: SearxngStatus }> {
    const response = await fetch(`${this.proxyUrl}/install/stream`, { method: 'GET' });
    if (response.status === 204 || response.status === 404) {
      return { attached: false };
    }
    if (!response.ok) {
      throw await parseApiErrorResponse(response, `SearXNG install stream attach failed (${response.status}).`);
    }

    let lastProgress: SearxngInstallProgress | null = null;
    await readSseStream<SearxngInstallProgress>(response, progress => {
      lastProgress = progress;
      onProgress?.(progress);
    });
    if (lastProgress?.status === 'error' || lastProgress?.stage === 'error') {
      throw new Error(lastProgress.error || lastProgress.message || 'SearXNG installation failed.');
    }
    return { attached: true, status: await this.getStatus() };
  }

  async uninstall(): Promise<void> {
    const response = await fetch(`${this.proxyUrl}/install`, { method: 'DELETE' });
    if (!response.ok) {
      throw await parseApiErrorResponse(response, `SearXNG uninstall failed (${response.status}).`);
    }
  }

  private async manage(action: 'start' | 'stop'): Promise<SearxngStatus> {
    const response = await fetch(`${this.proxyUrl}/${action}`, { method: 'POST' });
    if (!response.ok) {
      throw await parseApiErrorResponse(response, `SearXNG ${action} failed (${response.status}).`);
    }
    return response.json();
  }

  async start(): Promise<SearxngStatus> {
    return this.manage('start');
  }

  async stop(): Promise<SearxngStatus> {
    return this.manage('stop');
  }
}

export const searxngService = new SearxngService();
