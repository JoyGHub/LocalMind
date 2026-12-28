import {
  Message,
  OllamaActivePull,
  OllamaCatalogResponse,
  OllamaCatalogTagsResponse,
  OllamaModel,
  OllamaModelInfoResponse,
  OllamaStatusResponse,
} from '../types/interfaces';
import { isCloudModelName } from '../utils/cloud-cost';
import { settingsState } from './settings.service';

export type OllamaThinkValue = boolean | 'low' | 'medium' | 'high';

export interface OllamaChatOptions {
  temperature: number;
  top_p: number;
  top_k: number;
  num_ctx?: number;
  num_predict?: number;
}

export interface OllamaChatCloudOptions {
  isCloud?: boolean;
  remoteHost?: string;
  remoteModel?: string;
}

class OllamaService {
  proxyUrl = 'http://localhost:5000/api';

  async chat(
    model: string,
    messages: Message[],
    think: OllamaThinkValue,
    tools?: any[],
    signal?: AbortSignal,
    options?: OllamaChatOptions,
    cloudOptions?: OllamaChatCloudOptions,
  ): Promise<ReadableStream<Uint8Array>> {
    if (!messages.length) {
      throw new Error('No messages provided');
    }

    const cleanedMessages = messages
      .filter(
        msg =>
          msg.role !== 'assistant' ||
          Boolean(msg.content?.trim()) ||
          Boolean(msg.tool_calls && msg.tool_calls.length > 0) ||
          Boolean(msg.images && msg.images.length > 0),
      )
      .map(msg => ({
        role: msg.role,
        content: msg.content || '',
        ...(msg.tool_calls ? { tool_calls: msg.tool_calls } : {}),
        ...(msg.name ? { name: msg.name } : {}),
        ...(msg.images && msg.images.length > 0 ? { images: msg.images } : {}),
      }));

    const isCloud = cloudOptions?.isCloud ?? isCloudModelName(model);
    const apiKey = (settingsState.ollamaCloudApiKey || '').trim();
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      ...(isCloud && apiKey ? { 'X-Ollama-Api-Key': apiKey } : {}),
    };

    const response = await fetch(`${this.proxyUrl}/chat`, {
      method: 'POST',
      signal,
      headers,
      body: JSON.stringify({
        model,
        messages: cleanedMessages,
        ...(tools && tools.length > 0 ? { tools } : {}),
        think,
        ...(options ? { options } : {}),
        ...(isCloud ? { isCloud: true } : {}),
        ...(cloudOptions?.remoteHost ? { remoteHost: cloudOptions.remoteHost } : {}),
        ...(cloudOptions?.remoteModel ? { remoteModel: cloudOptions.remoteModel } : {}),
      }),
    });

    if (!response.ok) {
      throw new Error(`Proxy Chat Error: ${response.statusText}`);
    }

    if (!response.body) {
      throw new Error('Response body is empty.');
    }

    return response.body;
  }

  async getOllamaStatus(): Promise<OllamaStatusResponse> {
    const response = await fetch(`${this.proxyUrl}/ollama/status`);

    if (!response.ok) {
      throw new Error(await this.extractErrorMessage(response, 'Ollama Status Error'));
    }

    return response.json();
  }

  async getInstalledModels(): Promise<{ models: OllamaModel[] }> {
    const response = await fetch(`${this.proxyUrl}/models`);

    if (!response.ok) throw new Error(`Fetch Models Error: ${response.statusText}`);

    return response.json();
  }

  async downloadModel(model: string): Promise<ReadableStream | null> {
    const response = await fetch(`${this.proxyUrl}/models/pull`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model }),
    });

    if (!response.ok) {
      throw new Error(await this.extractErrorMessage(response, 'Pull Model Error'));
    }

    return response.body;
  }

  async getActivePulls(): Promise<Record<string, OllamaActivePull>> {
    try {
      const response = await fetch(`${this.proxyUrl}/models/pulls`);
      if (!response.ok) return {};
      const data = (await response.json()) as { activePulls?: Record<string, OllamaActivePull> };
      return data?.activePulls && typeof data.activePulls === 'object' ? data.activePulls : {};
    } catch {
      return {};
    }
  }

  async attachPullStream(model: string): Promise<ReadableStream | null> {
    const response = await fetch(`${this.proxyUrl}/models/pull/stream?model=${encodeURIComponent(model)}`, {
      method: 'GET',
    });
    if (response.status === 204 || response.status === 404) {
      return null;
    }
    if (!response.ok) {
      throw new Error(await this.extractErrorMessage(response, 'Attach Pull Stream Error'));
    }
    return response.body;
  }

  async deleteModel(model: string): Promise<boolean> {
    const response = await fetch(`${this.proxyUrl}/models`, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model }),
    });

    return response.ok;
  }

  private async extractErrorMessage(response: Response, fallback: string): Promise<string> {
    try {
      const payload = await response.json();
      if (payload && typeof payload.error === 'string' && payload.error.trim()) {
        return payload.error.trim();
      }
    } catch {
      // Ignore JSON parse failures and fall back to HTTP status text.
    }
    return response.statusText ? `${fallback}: ${response.statusText}` : fallback;
  }

  async getModelCatalog(): Promise<OllamaCatalogResponse> {
    const response = await fetch(`${this.proxyUrl}/models/catalog`);

    if (!response.ok) {
      throw new Error(await this.extractErrorMessage(response, 'Fetch Model Catalog Error'));
    }

    return response.json();
  }

  async refreshModelCatalog(): Promise<OllamaCatalogResponse> {
    const response = await fetch(`${this.proxyUrl}/models/catalog/refresh`, {
      method: 'POST',
    });

    if (!response.ok) {
      throw new Error(await this.extractErrorMessage(response, 'Refresh Model Catalog Error'));
    }

    return response.json();
  }

  async getCatalogModelTags(slug: string): Promise<OllamaCatalogTagsResponse> {
    const trimmedSlug = slug.trim();
    if (!trimmedSlug) {
      throw new Error('Model slug is required');
    }

    const encodedSlug = trimmedSlug
      .split('/')
      .map(segment => encodeURIComponent(segment))
      .join('/');

    const response = await fetch(`${this.proxyUrl}/models/catalog/${encodedSlug}/tags`);

    if (!response.ok) {
      throw new Error(await this.extractErrorMessage(response, 'Fetch Catalog Model Tags Error'));
    }

    return response.json();
  }

  async getModelInfo(model: string, verbose?: boolean): Promise<OllamaModelInfoResponse | null> {
    const requestBody: { model: string; verbose?: boolean } = { model };

    if (verbose !== undefined) {
      requestBody.verbose = verbose;
    }

    try {
      const response = await fetch(`${this.proxyUrl}/show`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(requestBody),
      });

      if (!response.ok) {
        console.error(`Failed to fetch model info: ${response.statusText}`);
        return null;
      }

      return await response.json();
    } catch (error) {
      console.error('Network error while fetching model info:', error);
      return null;
    }
  }
}

export const ollamaService = new OllamaService();
