import { Component, h, State } from '@stencil/core';
import { WEB_SEARCH_PROVIDERS } from '../../../constants/web-search';
import { settingsService, settingsState } from '../../../services/settings.service';
import { webSearchService } from '../../../services/web-search.service';
import { WebSearchProviderId } from '../../../types/interfaces';

@Component({
  tag: 'localmind-settings-web-search-provider',
  styleUrl: 'localmind-settings-web-search-provider.css',
  shadow: true,
})
export class LocalMindSettingsWebSearchProvider {
  @State() selectedProvider: WebSearchProviderId = settingsState.webSearchProvider;
  @State() apiKeys = { ...settingsState.webSearchApiKeys };
  @State() searxngEndpoint = settingsState.webSearchSearxngEndpoint;
  @State() testing = false;
  @State() testMessage = '';
  @State() testSucceeded = false;

  private providerSelectEl?: HTMLElement;
  private apiKeyInputEl?: HTMLElement;
  private endpointInputEl?: HTMLElement;
  private boundHandleProviderChange: EventListener = event => this.handleProviderChange(event);
  private boundHandleApiKeyInput: EventListener = event => this.handleApiKeyInput(event);
  private boundHandleEndpointInput: EventListener = event => this.handleEndpointInput(event);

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
  }

  get activeProvider() {
    return WEB_SEARCH_PROVIDERS.find(provider => provider.id === this.selectedProvider) || WEB_SEARCH_PROVIDERS[0];
  }

  handleProviderChange(event: Event) {
    const value = (event.target as HTMLSelectElement).value as WebSearchProviderId;
    if (!WEB_SEARCH_PROVIDERS.some(provider => provider.id === value)) return;
    this.selectedProvider = value;
    this.testMessage = '';
    settingsService.updateSetting('webSearchProvider', value);
  }

  handleApiKeyInput(event: Event) {
    const value = (event.target as HTMLInputElement).value;
    this.apiKeys = { ...this.apiKeys, [this.selectedProvider]: value };
    settingsService.updateSetting('webSearchApiKeys', this.apiKeys);
    this.testMessage = '';
  }

  clearCurrentApiKey() {
    this.apiKeys = { ...this.apiKeys, [this.selectedProvider]: '' };
    settingsService.updateSetting('webSearchApiKeys', this.apiKeys);
    this.testMessage = '';
  }

  handleEndpointInput(event: Event) {
    this.searxngEndpoint = (event.target as HTMLInputElement).value;
    settingsService.updateSetting('webSearchSearxngEndpoint', this.searxngEndpoint);
    this.testMessage = '';
  }

  async testConnection() {
    if (this.testing) return;
    this.testing = true;
    this.testMessage = '';
    try {
      const result = await webSearchService.search('LocalMind web search connection test', { max_results: 1 });
      this.testSucceeded = true;
      this.testMessage = result.results.length > 0 ? `${result.source} connection succeeded.` : `${result.source} responded, but returned no results.`;
    } catch (error) {
      this.testSucceeded = false;
      this.testMessage = error instanceof Error ? error.message : String(error);
    } finally {
      this.testing = false;
    }
  }

  render() {
    const provider = this.activeProvider;
    const currentKey = this.apiKeys[provider.id] || '';
    const hasKey = currentKey.trim().length > 0;
    const canTest = !this.testing && (!provider.requiresApiKey || hasKey) && (!provider.requiresEndpoint || Boolean(this.searxngEndpoint.trim()));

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
                <sl-badge variant="success">Available</sl-badge>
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
            <label htmlFor="web-search-provider">Search Provider</label>
            <sl-select
              id="web-search-provider"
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
                  {item.name}
                </sl-option>
              ))}
            </sl-select>
          </div>

          {provider.requiresEndpoint && (
            <div class="field-group">
              <label htmlFor="searxng-endpoint">Instance URL</label>
              <sl-input
                id="searxng-endpoint"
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
                <label htmlFor="web-search-api-key">{provider.keyLabel || 'API Key'}</label>
                {provider.requiresApiKey && <span class={`key-status ${hasKey ? 'configured' : 'empty'}`}>{hasKey ? 'Key entered' : 'Not configured'}</span>}
              </div>
              <div class="key-input-row">
                <sl-input
                  id="web-search-api-key"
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
                <sl-button variant="primary" outline disabled={!canTest} onClick={() => this.testConnection()}>
                  {this.testing ? 'Testing…' : 'Test Connection'}
                </sl-button>
              </div>
              <div class="field-hint">Credentials are saved in this browser when you save settings and sent only to your local backend when searching.</div>
              {this.testMessage && <div class={{ 'test-message': true, success: this.testSucceeded, error: !this.testSucceeded }}>{this.testMessage}</div>}
            </div>
          )}

          {!provider.requiresApiKey && !provider.requiresEndpoint && (
            <div class="keyless-controls">
              <div class="keyless-note">
                <sl-icon name="info-circle"></sl-icon>
                <span>{provider.name} does not require an API key.</span>
              </div>
              <sl-button variant="primary" outline disabled={!canTest} onClick={() => this.testConnection()}>
                {this.testing ? 'Testing…' : 'Test Connection'}
              </sl-button>
              {this.testMessage && <div class={{ 'test-message': true, success: this.testSucceeded, error: !this.testSucceeded }}>{this.testMessage}</div>}
            </div>
          )}
        </div>
      </div>
    );
  }
}
