import { ollamaService } from './ollama.service';
import { settingsState } from './settings.service';
import { SerpApiAccountInfo, SerpApiLensType, SerpApiReverseImageResponse, SerpApiSafeSearch } from '../types/interfaces';

export interface ReverseImageSearchRequest {
  source_image_id?: string;
  image_base64?: string;
  search_type?: SerpApiLensType;
  max_results?: number;
  language?: string;
  country?: string;
  safe?: SerpApiSafeSearch;
  no_cache?: boolean;
  api_key?: string;
}

class SerpApiService {
  async reverseImageSearch(
    request: ReverseImageSearchRequest,
    signal?: AbortSignal,
  ): Promise<SerpApiReverseImageResponse> {
    const payload = {
      ...(request.source_image_id ? { source_image_id: request.source_image_id } : {}),
      ...(request.image_base64 ? { image_base64: request.image_base64 } : {}),
      api_key: (request.api_key ?? settingsState.serpapiApiKey ?? '').trim(),
      search_type: request.search_type ?? settingsState.serpapiLensType,
      max_results: request.max_results ?? settingsState.serpapiMaxResults,
      language: request.language ?? settingsState.serpapiLanguage,
      country: request.country ?? settingsState.serpapiCountry,
      safe: request.safe ?? settingsState.serpapiSafeSearch,
      no_cache: request.no_cache ?? settingsState.serpapiNoCache,
    };

    const response = await fetch(`${ollamaService.proxyUrl}/tools/reverse_image_search`, {
      method: 'POST',
      signal,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });

    let body: unknown;
    try {
      body = await response.json();
    } catch {
      throw new Error(`Reverse image search returned an invalid response (HTTP ${response.status}).`);
    }

    if (!response.ok) {
      const error = body && typeof body === 'object' ? (body as Record<string, unknown>).error : null;
      throw new Error(typeof error === 'string' ? error : `Reverse image search failed (HTTP ${response.status}).`);
    }

    if (!body || typeof body !== 'object' || (body as SerpApiReverseImageResponse).status !== 'success') {
      throw new Error('Reverse image search returned an invalid response.');
    }

    return body as SerpApiReverseImageResponse;
  }

  async getAccountInfo(apiKeyOverride?: string, signal?: AbortSignal): Promise<SerpApiAccountInfo> {
    const apiKey = (apiKeyOverride ?? settingsState.serpapiApiKey ?? '').trim();
    const response = await fetch(`${ollamaService.proxyUrl}/tools/serpapi/account`, {
      method: 'POST',
      signal,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ api_key: apiKey }),
    });

    let body: unknown;
    try {
      body = await response.json();
    } catch {
      throw new Error(`SerpApi account lookup returned an invalid response (HTTP ${response.status}).`);
    }

    if (!response.ok) {
      const error = body && typeof body === 'object' ? (body as Record<string, unknown>).error : null;
      throw new Error(typeof error === 'string' ? error : `SerpApi account lookup failed (HTTP ${response.status}).`);
    }

    if (!body || typeof body !== 'object' || (body as SerpApiAccountInfo).status !== 'success') {
      throw new Error('SerpApi account lookup returned an invalid response.');
    }

    return body as SerpApiAccountInfo;
  }
}

export const serpApiService = new SerpApiService();
