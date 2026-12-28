import type { Model3DSearchAttachment, Model3DSearchResultItem, WebSearchProviderId } from '../../types/interfaces';
import { UNTRUSTED_DATA_NOTE } from '../../utils/untrusted-data';
import { settingsState } from '../settings.service';
import type { ToolDefinition, ToolExecutionContext } from './tool.interface';

const SEARCH_3D_MODELS_API_URL = 'http://localhost:5000/api/printing/search';

interface Search3dModelsArgs {
  query: string;
  sources?: Array<'printables' | 'thingiverse' | 'web'>;
  limit?: number;
}

export const search3dModelsTool: ToolDefinition = {
  name: 'search_3d_models',
  description:
    'Search 3D printing model repositories (Printables, Thingiverse when token is configured, plus web search fallback across MakerWorld, Cults3D, Thangs, and MyMiniFactory). Returns normalized model cards with title, author, source, thumbnail, link, license, and tags displayed inline in chat.',
  parameters: {
    type: 'object',
    properties: {
      query: {
        type: 'string',
        description: 'Search query describing the 3D printable model (e.g., "cable organizer", "headphone stand").',
      },
      sources: {
        type: 'array',
        items: {
          type: 'string',
          enum: ['printables', 'thingiverse', 'web'],
        },
        description: 'Optional repositories to query. Defaults to ["printables", "thingiverse"] with automatic web fallback.',
      },
      limit: {
        type: 'integer',
        description: 'Maximum number of model cards to return (1–100, default 48). Results are sorted from most downloaded to least downloaded.',
      },
    },
    required: ['query'],
  },
  execute: async (args: Search3dModelsArgs, context?: ToolExecutionContext) => {
    const query = typeof args?.query === 'string' ? args.query.trim() : '';
    if (query.length < 2) {
      return {
        status: 'error',
        error: 'query must contain at least 2 characters.',
        results: [],
      };
    }

    try {
      const provider: WebSearchProviderId = settingsState.webSearchProvider;
      const response = await fetch(SEARCH_3D_MODELS_API_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          query,
          ...(Array.isArray(args.sources) && args.sources.length > 0 ? { sources: args.sources } : {}),
          ...(args.limit !== undefined ? { limit: args.limit } : {}),
          web_search_config: {
            provider,
            api_key: settingsState.webSearchApiKeys[provider] || '',
            endpoint: settingsState.webSearchSearxngEndpoint,
          },
        }),
        signal: context?.signal,
      });

      const data = await response.json().catch(() => ({}));
      if (!response.ok || data?.error) {
        return {
          status: 'error',
          error: data?.error || `3D model search failed (HTTP ${response.status}).`,
          results: [],
        };
      }

      const results: Model3DSearchResultItem[] = Array.isArray(data.results) ? data.results : [];
      const sourcesUsed: string[] = Array.isArray(data.sourcesUsed) ? data.sourcesUsed : [];
      const warnings: string[] = Array.isArray(data.warnings) ? data.warnings : [];

      const attachment: Model3DSearchAttachment = {
        type: 'model-3d-search',
        query,
        sourcesUsed,
        results,
        ...(warnings.length > 0 ? { warnings } : {}),
      };

      return {
        status: 'success',
        query,
        sourcesUsed,
        totalResults: results.length,
        results,
        ...(warnings.length > 0 ? { warnings } : {}),
        note: data.note || UNTRUSTED_DATA_NOTE,
        ...(results.length > 0 ? { attachment } : {}),
      };
    } catch (error: any) {
      if (error?.name === 'AbortError' || context?.signal?.aborted) {
        throw error;
      }
      return {
        status: 'error',
        error: `3D model search failed: ${error?.message || String(error)}`,
        results: [],
      };
    }
  },
};
