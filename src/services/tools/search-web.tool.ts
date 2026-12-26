import { webSearchService, WebSearchOptions } from '../web-search.service';
import { UNTRUSTED_DATA_NOTE } from '../../utils/untrusted-data';
import { ToolDefinition } from './tool.interface';

export const searchWebTool: ToolDefinition = {
  name: 'search_web',
  description: 'Search the internet for up-to-date information, news, or general queries. Returns relevant results with titles, URLs, relevance scores, and text snippets.',
  parameters: {
    type: 'object',
    properties: {
      query: {
        type: 'string',
        description: 'The search query to execute (e.g., "latest AI news 2026", "weather in tokyo").',
      },
      max_results: {
        type: 'integer',
        description: 'Maximum number of results to request (default from Web Search settings, maximum 10).',
      },
      search_depth: {
        type: 'string',
        enum: ['basic', 'advanced'],
        description: 'Search depth (default from Web Search settings).',
      },
      time_range: {
        type: 'string',
        enum: ['day', 'week', 'month', 'year'],
        description: 'Optional time range for recent results.',
      },
      include_domains: {
        type: 'array',
        items: { type: 'string' },
        description: 'Optional domains to include in results.',
      },
      exclude_domains: {
        type: 'array',
        items: { type: 'string' },
        description: 'Optional domains to exclude from results.',
      },
      include_ai_answer: {
        type: 'boolean',
        description: 'Whether to include the provider answer when available.',
      },
    },
    required: ['query'],
  },
  execute: async (args: { query: string } & WebSearchOptions) => {
    if (args.query.length < 2) {
      return {
        error: 'Query too short (minimum 2 characters)',
        results: [],
      };
    }

    try {
      const search = await webSearchService.search(args.query, args);
      return {
        query: args.query,
        source: search.source,
        results: search.results,
        aiAnswer: search.aiAnswer,
        note: UNTRUSTED_DATA_NOTE,
        ...(search.results.length === 0 ? { no_results: true } : {}),
      };
    } catch (error: unknown) {
      return {
        error: `Search failed. ${error instanceof Error ? error.message : String(error)}`,
        results: [],
      };
    }
  },
};
