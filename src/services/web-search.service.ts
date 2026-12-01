import { settingsState } from './settings.service';
import { WebSearchDepth, WebSearchProviderId, WebSearchTimeRange } from '../types/interfaces';

export interface WebSearchOptions {
  max_results?: number;
  search_depth?: WebSearchDepth;
  time_range?: Exclude<WebSearchTimeRange, 'any'>;
  include_domains?: string[];
  exclude_domains?: string[];
  include_ai_answer?: boolean;
}

export interface WebSearchResult {
  title: string;
  url: string;
  snippet: string;
  score: number;
}

export interface WebSearchResponse {
  query: string;
  source: string;
  results: WebSearchResult[];
  aiAnswer: string | null;
}

const splitDomains = (domains: string): string[] =>
  domains
    .split(',')
    .map(domain => domain.trim())
    .filter(Boolean);

class WebSearchService {
  private readonly proxyUrl = 'http://localhost:5000/api/tools/search_web';

  async search(query: string, options: WebSearchOptions = {}): Promise<WebSearchResponse> {
    const provider: WebSearchProviderId = settingsState.webSearchProvider;
    const selectedTimeRange = settingsState.webSearchTimeRange;
    const response = await fetch(this.proxyUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        query,
        provider,
        api_key: settingsState.webSearchApiKeys[provider] || '',
        endpoint: settingsState.webSearchSearxngEndpoint,
        max_results: options.max_results ?? settingsState.webSearchMaxResults,
        search_depth: options.search_depth ?? settingsState.webSearchDepth,
        time_range: options.time_range ?? (selectedTimeRange === 'any' ? undefined : selectedTimeRange),
        include_domains: options.include_domains ?? splitDomains(settingsState.webSearchIncludeDomains),
        exclude_domains: options.exclude_domains ?? splitDomains(settingsState.webSearchExcludeDomains),
        include_answer: options.include_ai_answer ?? settingsState.webSearchIncludeAiAnswer,
      }),
    });

    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      throw new Error(`Web search returned an invalid response (HTTP ${response.status}).`);
    }

    if (!response.ok) {
      const error = payload && typeof payload === 'object' ? (payload as Record<string, unknown>).error : null;
      throw new Error(typeof error === 'string' ? error : `Web search failed (HTTP ${response.status}).`);
    }

    if (!payload || typeof payload !== 'object' || !Array.isArray((payload as WebSearchResponse).results)) {
      throw new Error('Web search returned an invalid response.');
    }
    return payload as WebSearchResponse;
  }
}

export const webSearchService = new WebSearchService();
