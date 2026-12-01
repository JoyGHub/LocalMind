import { WebSearchProviderId } from '../types/interfaces';

export interface WebSearchProviderMeta {
  id: WebSearchProviderId;
  name: string;
  tagline: string;
  description: string;
  requiresApiKey: boolean;
  requiresEndpoint?: boolean;
  keyLabel?: string;
  keyPlaceholder?: string;
  docsUrl: string;
  docsLabel: string;
}

export const WEB_SEARCH_PROVIDERS: WebSearchProviderMeta[] = [
  {
    id: 'tavily',
    name: 'Tavily',
    tagline: 'AI-optimized web search with clean extracted snippets',
    description: 'Search the web with configurable depth, recency, domain filters, and direct AI answers.',
    requiresApiKey: true,
    keyLabel: 'Tavily API Key',
    keyPlaceholder: 'tvly-xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx',
    docsUrl: 'https://app.tavily.com',
    docsLabel: 'app.tavily.com',
  },
  {
    id: 'brave',
    name: 'Brave Search',
    tagline: 'Independent web index with privacy-focused results',
    description: 'Search Brave’s independent web index with your Brave Search API subscription.',
    requiresApiKey: true,
    keyLabel: 'Brave Search API Key',
    keyPlaceholder: 'BSAxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx',
    docsUrl: 'https://brave.com/search/api/',
    docsLabel: 'brave.com/search/api',
  },
  {
    id: 'serper',
    name: 'Serper',
    tagline: 'Fast Google Search JSON API',
    description: 'Retrieve Google Search results through the Serper.dev API.',
    requiresApiKey: true,
    keyLabel: 'Serper API Key',
    keyPlaceholder: 'xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx',
    docsUrl: 'https://serper.dev',
    docsLabel: 'serper.dev',
  },
  {
    id: 'searxng',
    name: 'SearXNG (Self-Hosted)',
    tagline: 'Private self-hosted metasearch engine',
    description: 'Connect to a local or LAN SearXNG instance. An access token is optional.',
    requiresApiKey: false,
    requiresEndpoint: true,
    keyLabel: 'Optional Auth / Bearer Token',
    keyPlaceholder: 'Optional token if your instance is protected',
    docsUrl: 'https://docs.searxng.org',
    docsLabel: 'docs.searxng.org',
  },
  {
    id: 'duckduckgo',
    name: 'DuckDuckGo',
    tagline: 'Keyless web search',
    description: 'Search without an API key or account.',
    requiresApiKey: false,
    docsUrl: 'https://duckduckgo.com',
    docsLabel: 'duckduckgo.com',
  },
];
