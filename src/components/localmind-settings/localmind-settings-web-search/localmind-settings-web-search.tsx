import { Component, h, State } from '@stencil/core';

type WebSearchProviderId = 'tavily' | 'brave' | 'serper' | 'searxng' | 'duckduckgo';
type SearchDepthOption = 'basic' | 'advanced';
type TimeRangeOption = 'any' | 'day' | 'week' | 'month' | 'year';

interface ProviderMeta {
  id: WebSearchProviderId;
  name: string;
  tagline: string;
  description: string;
  supported: boolean;
  requiresApiKey: boolean;
  requiresEndpoint?: boolean;
  keyLabel?: string;
  keyPlaceholder?: string;
  docsUrl: string;
  docsLabel: string;
}

const WEB_SEARCH_PROVIDERS: ProviderMeta[] = [
  {
    id: 'tavily',
    name: 'Tavily',
    tagline: 'AI-optimized web search & clean extracted snippets',
    description: 'Currently active provider in LocalMind. Supports basic and advanced search depth, domain filtering, and direct AI answers.',
    supported: true,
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
    description: 'Configure your Brave Search API subscription key to use Brave as the default search backend once enabled.',
    supported: false,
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
    description: 'Low-latency Google Search results via Serper.dev API key.',
    supported: false,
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
    description: 'Connect LocalMind to your own local or LAN SearXNG instance without external API fees.',
    supported: false,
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
    tagline: 'Keyless web search fallback',
    description: 'Zero-configuration web search without needing an API key.',
    supported: false,
    requiresApiKey: false,
    docsUrl: 'https://duckduckgo.com',
    docsLabel: 'duckduckgo.com',
  },
];

@Component({
  tag: 'localmind-settings-web-search',
  styleUrl: 'localmind-settings-web-search.css',
  shadow: true,
})
export class LocalMindSettingsWebSearch {
  @State() selectedProvider: WebSearchProviderId = 'tavily';
  @State() apiKeys: Record<string, string> = {
    tavily: '',
    brave: '',
    serper: '',
    searxng: '',
  };
  @State() searxngEndpoint = 'http://localhost:8080';
  @State() enableByDefault = false;
  @State() includeAiAnswer = true;
  @State() searchDepth: SearchDepthOption = 'basic';
  @State() maxResults = '5';
  @State() timeRange: TimeRangeOption = 'any';
  @State() includeDomains = '';
  @State() excludeDomains = '';

  private providerSelectEl?: HTMLElement;
  private apiKeyInputEl?: HTMLElement;
  private endpointInputEl?: HTMLElement;
  private enableDefaultSwitchEl?: HTMLElement;
  private includeAnswerSwitchEl?: HTMLElement;
  private depthSelectEl?: HTMLElement;
  private maxResultsSelectEl?: HTMLElement;
  private timeRangeSelectEl?: HTMLElement;
  private includeDomainsEl?: HTMLElement;
  private excludeDomainsEl?: HTMLElement;

  private boundHandleProviderChange = (event: Event) => {
    const val = String((event.target as HTMLSelectElement | null)?.value || 'tavily') as WebSearchProviderId;
    if (WEB_SEARCH_PROVIDERS.some(provider => provider.id === val)) {
      this.selectedProvider = val;
    }
  };

  private boundHandleApiKeyInput = (event: Event) => {
    const value = String((event.target as HTMLInputElement | null)?.value || '');
    this.apiKeys = {
      ...this.apiKeys,
      [this.selectedProvider]: value,
    };
  };

  private boundHandleEndpointInput = (event: Event) => {
    this.searxngEndpoint = String((event.target as HTMLInputElement | null)?.value || '');
  };

  private boundHandleEnableDefaultChange = (event: Event) => {
    this.enableByDefault = Boolean((event.target as HTMLInputElement | null)?.checked);
  };

  private boundHandleIncludeAnswerChange = (event: Event) => {
    this.includeAiAnswer = Boolean((event.target as HTMLInputElement | null)?.checked);
  };

  private boundHandleDepthChange = (event: Event) => {
    const val = String((event.target as HTMLSelectElement | null)?.value || 'basic') as SearchDepthOption;
    this.searchDepth = val === 'advanced' ? 'advanced' : 'basic';
  };

  private boundHandleMaxResultsChange = (event: Event) => {
    this.maxResults = String((event.target as HTMLSelectElement | null)?.value || '5');
  };

  private boundHandleTimeRangeChange = (event: Event) => {
    const val = String((event.target as HTMLSelectElement | null)?.value || 'any') as TimeRangeOption;
    this.timeRange = val;
  };

  private boundHandleIncludeDomainsInput = (event: Event) => {
    this.includeDomains = String((event.target as HTMLTextAreaElement | null)?.value || '');
  };

  private boundHandleExcludeDomainsInput = (event: Event) => {
    this.excludeDomains = String((event.target as HTMLTextAreaElement | null)?.value || '');
  };

  private bindElementEvent(
    current: HTMLElement | undefined,
    next: HTMLElement | undefined,
    eventName: string,
    handler: EventListener,
  ): HTMLElement | undefined {
    if (current === next) return current;
    current?.removeEventListener(eventName, handler);
    next?.addEventListener(eventName, handler);
    return next;
  }

  disconnectedCallback() {
    this.providerSelectEl?.removeEventListener('sl-change', this.boundHandleProviderChange);
    this.apiKeyInputEl?.removeEventListener('sl-input', this.boundHandleApiKeyInput);
    this.endpointInputEl?.removeEventListener('sl-input', this.boundHandleEndpointInput);
    this.enableDefaultSwitchEl?.removeEventListener('sl-change', this.boundHandleEnableDefaultChange);
    this.includeAnswerSwitchEl?.removeEventListener('sl-change', this.boundHandleIncludeAnswerChange);
    this.depthSelectEl?.removeEventListener('sl-change', this.boundHandleDepthChange);
    this.maxResultsSelectEl?.removeEventListener('sl-change', this.boundHandleMaxResultsChange);
    this.timeRangeSelectEl?.removeEventListener('sl-change', this.boundHandleTimeRangeChange);
    this.includeDomainsEl?.removeEventListener('sl-input', this.boundHandleIncludeDomainsInput);
    this.excludeDomainsEl?.removeEventListener('sl-input', this.boundHandleExcludeDomainsInput);
  }

  get activeProvider(): ProviderMeta {
    return WEB_SEARCH_PROVIDERS.find(provider => provider.id === this.selectedProvider) || WEB_SEARCH_PROVIDERS[0];
  }

  clearCurrentApiKey() {
    this.apiKeys = {
      ...this.apiKeys,
      [this.selectedProvider]: '',
    };
  }

  renderProviderSection() {
    const provider = this.activeProvider;
    const currentKey = this.apiKeys[provider.id] || '';
    const hasKey = currentKey.trim().length > 0;

    return (
      <div class="provider-card">
        <div class="provider-header">
          <div class="provider-heading">
            <div class="provider-icon">
              <sl-icon name="globe"></sl-icon>
            </div>
            <div>
              <div class="provider-title-row">
                <span class="provider-title">{provider.name}</span>
                {provider.supported ? (
                  <sl-badge variant="success">Active Provider</sl-badge>
                ) : (
                  <sl-badge variant="neutral">Coming Soon</sl-badge>
                )}
              </div>
              <div class="provider-tagline">{provider.tagline}</div>
            </div>
          </div>

          <a class="docs-link" href={provider.docsUrl} target="_blank" rel="noopener noreferrer">
            {provider.docsLabel}
            <sl-icon name="box-arrow-up-right"></sl-icon>
          </a>
        </div>

        <div class="provider-description">{provider.description}</div>

        <div class="provider-controls-grid">
          <div class="field-group">
            <label>Search Provider</label>
            <sl-select
              value={this.selectedProvider}
              hoist
              ref={(el: any) =>
                (this.providerSelectEl = this.bindElementEvent(
                  this.providerSelectEl,
                  el as HTMLElement | undefined,
                  'sl-change',
                  this.boundHandleProviderChange,
                ))
              }
            >
              {WEB_SEARCH_PROVIDERS.map(item => (
                <sl-option key={item.id} value={item.id}>
                  {item.name} {item.supported ? '(Current)' : '(Planned)'}
                </sl-option>
              ))}
            </sl-select>
          </div>

          {provider.requiresEndpoint && (
            <div class="field-group">
              <label>Instance URL</label>
              <sl-input
                placeholder="http://localhost:8080"
                value={this.searxngEndpoint}
                clearable
                ref={(el: any) =>
                  (this.endpointInputEl = this.bindElementEvent(
                    this.endpointInputEl,
                    el as HTMLElement | undefined,
                    'sl-input',
                    this.boundHandleEndpointInput,
                  ))
                }
              ></sl-input>
            </div>
          )}

          {(provider.requiresApiKey || provider.requiresEndpoint) && (
            <div class="field-group full-width">
              <div class="label-row">
                <label>{provider.keyLabel || 'API Key'}</label>
                {provider.requiresApiKey && (
                  <span class={`key-status ${hasKey ? 'configured' : 'empty'}`}>
                    {hasKey ? 'Key entered' : 'Not configured'}
                  </span>
                )}
              </div>
              <div class="key-input-row">
                <sl-input
                  type="password"
                  password-toggle
                  clearable
                  placeholder={provider.keyPlaceholder || 'Enter API key'}
                  value={currentKey}
                  ref={(el: any) =>
                    (this.apiKeyInputEl = this.bindElementEvent(
                      this.apiKeyInputEl,
                      el as HTMLElement | undefined,
                      'sl-input',
                      this.boundHandleApiKeyInput,
                    ))
                  }
                ></sl-input>
                <sl-button variant="default" disabled={!hasKey} onClick={() => this.clearCurrentApiKey()}>
                  Clear
                </sl-button>
                <sl-button variant="primary" outline disabled>
                  Test Connection
                </sl-button>
              </div>
              <div class="field-hint">
                API keys entered here are part of the UI preview and will be persisted once web search configuration is wired up.
              </div>
            </div>
          )}

          {!provider.requiresApiKey && !provider.requiresEndpoint && (
            <div class="keyless-note">
              <sl-icon name="info-circle"></sl-icon>
              <span>{provider.name} does not require an API key.</span>
            </div>
          )}
        </div>
      </div>
    );
  }

  renderDefaultsSection() {
    return (
      <div class="settings-grid">
        <div class="setting-card toggle-card">
          <div class="setting-info">
            <div class="setting-title">Enable Web Search by Default</div>
            <div class="setting-description">Automatically turn on the Web Search toggle when starting a new conversation.</div>
          </div>
          <sl-switch
            checked={this.enableByDefault}
            ref={(el: any) =>
              (this.enableDefaultSwitchEl = this.bindElementEvent(
                this.enableDefaultSwitchEl,
                el as HTMLElement | undefined,
                'sl-change',
                this.boundHandleEnableDefaultChange,
              ))
            }
          ></sl-switch>
        </div>

        <div class="setting-card toggle-card">
          <div class="setting-info">
            <div class="setting-title">Include Direct AI Answer</div>
            <div class="setting-description">Include the search provider's concise summary answer alongside web snippets when supported.</div>
          </div>
          <sl-switch
            checked={this.includeAiAnswer}
            ref={(el: any) =>
              (this.includeAnswerSwitchEl = this.bindElementEvent(
                this.includeAnswerSwitchEl,
                el as HTMLElement | undefined,
                'sl-change',
                this.boundHandleIncludeAnswerChange,
              ))
            }
          ></sl-switch>
        </div>

        <div class="setting-card">
          <div class="setting-info">
            <div class="setting-title">Default Search Options</div>
            <div class="setting-description">Control default depth, result count, and recency window used by the web search tool.</div>
          </div>
          <div class="options-row">
            <div class="field-group">
              <label>Search Depth</label>
              <sl-select
                value={this.searchDepth}
                hoist
                ref={(el: any) =>
                  (this.depthSelectEl = this.bindElementEvent(
                    this.depthSelectEl,
                    el as HTMLElement | undefined,
                    'sl-change',
                    this.boundHandleDepthChange,
                  ))
                }
              >
                <sl-option value="basic">Basic (Faster)</sl-option>
                <sl-option value="advanced">Advanced (Deeper snippets)</sl-option>
              </sl-select>
            </div>

            <div class="field-group">
              <label>Max Results</label>
              <sl-select
                value={this.maxResults}
                hoist
                ref={(el: any) =>
                  (this.maxResultsSelectEl = this.bindElementEvent(
                    this.maxResultsSelectEl,
                    el as HTMLElement | undefined,
                    'sl-change',
                    this.boundHandleMaxResultsChange,
                  ))
                }
              >
                <sl-option value="3">3 results</sl-option>
                <sl-option value="5">5 results (Default)</sl-option>
                <sl-option value="8">8 results</sl-option>
                <sl-option value="10">10 results (Max)</sl-option>
              </sl-select>
            </div>

            <div class="field-group">
              <label>Time Range</label>
              <sl-select
                value={this.timeRange}
                hoist
                ref={(el: any) =>
                  (this.timeRangeSelectEl = this.bindElementEvent(
                    this.timeRangeSelectEl,
                    el as HTMLElement | undefined,
                    'sl-change',
                    this.boundHandleTimeRangeChange,
                  ))
                }
              >
                <sl-option value="any">Any time</sl-option>
                <sl-option value="day">Past 24 hours</sl-option>
                <sl-option value="week">Past week</sl-option>
                <sl-option value="month">Past month</sl-option>
                <sl-option value="year">Past year</sl-option>
              </sl-select>
            </div>
          </div>
        </div>

        <div class="setting-card">
          <div class="setting-info">
            <div class="setting-title">Domain Filters</div>
            <div class="setting-description">Optionally restrict or exclude specific domains (comma-separated).</div>
          </div>
          <div class="domains-grid">
            <div class="field-group">
              <label>Include Domains</label>
              <sl-textarea
                rows={2}
                resize="none"
                placeholder="e.g., docs.python.org, developer.mozilla.org"
                value={this.includeDomains}
                ref={(el: any) =>
                  (this.includeDomainsEl = this.bindElementEvent(
                    this.includeDomainsEl,
                    el as HTMLElement | undefined,
                    'sl-input',
                    this.boundHandleIncludeDomainsInput,
                  ))
                }
              ></sl-textarea>
            </div>

            <div class="field-group">
              <label>Exclude Domains</label>
              <sl-textarea
                rows={2}
                resize="none"
                placeholder="e.g., pinterest.com, quora.com"
                value={this.excludeDomains}
                ref={(el: any) =>
                  (this.excludeDomainsEl = this.bindElementEvent(
                    this.excludeDomainsEl,
                    el as HTMLElement | undefined,
                    'sl-input',
                    this.boundHandleExcludeDomainsInput,
                  ))
                }
              ></sl-textarea>
            </div>
          </div>
        </div>
      </div>
    );
  }

  render() {
    return (
      <div class="settings-section">
        <div class="section-header-row">
          <div>
            <div class="settings-header">Web Search</div>
            <div class="settings-subtext">Configure your search provider, API credentials, and default query behavior.</div>
          </div>
          <span class="preview-pill">UI Preview</span>
        </div>

        <sl-alert variant="primary" open>
          <sl-icon slot="icon" name="info-circle"></sl-icon>
          Web search settings UI preview — controls here are not connected yet. Active searches currently use Tavily via <code>TAVILY_API_KEY</code> in <code>.env</code>.
        </sl-alert>

        {this.renderProviderSection()}

        <div class="settings-header defaults-header">Search Defaults</div>
        {this.renderDefaultsSection()}
      </div>
    );
  }
}
