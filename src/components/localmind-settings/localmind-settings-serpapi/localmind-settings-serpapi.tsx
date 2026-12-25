import { Component, h, Method, State } from '@stencil/core';
import { serpApiService } from '../../../services/serpapi.service';
import { settingsService, settingsState } from '../../../services/settings.service';
import { SerpApiAccountInfo, SerpApiLensType, SerpApiSafeSearch } from '../../../types/interfaces';

const VALID_RESULT_COUNTS = [5, 8, 10, 15, 20];

@Component({
  tag: 'localmind-settings-serpapi',
  styleUrl: 'localmind-settings-serpapi.css',
  shadow: true,
})
export class LocalMindSettingsSerpApi {
  @State() enabled: boolean = settingsState.serpapiEnabled;
  @State() apiKey: string = settingsState.serpapiApiKey;
  @State() lensType: SerpApiLensType = settingsState.serpapiLensType;
  @State() language: string = settingsState.serpapiLanguage;
  @State() country: string = settingsState.serpapiCountry;
  @State() safeSearch: SerpApiSafeSearch = settingsState.serpapiSafeSearch;
  @State() maxResults: number = settingsState.serpapiMaxResults;
  @State() noCache: boolean = settingsState.serpapiNoCache;

  @State() testing = false;
  @State() testMessage = '';
  @State() testSucceeded = false;
  @State() accountInfo: SerpApiAccountInfo | null = null;

  private activeTestRequestId = 0;
  private isDisconnected = false;

  private enabledSwitchEl?: HTMLElement;
  private apiKeyInputEl?: HTMLElement;
  private lensTypeSelectEl?: HTMLElement;
  private maxResultsSelectEl?: HTMLElement;
  private safeSelectEl?: HTMLElement;
  private languageInputEl?: HTMLElement;
  private countryInputEl?: HTMLElement;
  private noCacheSwitchEl?: HTMLElement;

  private boundHandleEnabledChange: EventListener = event => {
    const checked = Boolean((event.target as HTMLInputElement).checked);
    this.enabled = checked;
    settingsService.updateSetting('serpapiEnabled', checked);
  };

  private boundHandleApiKeyInput: EventListener = event => {
    const value = (event.target as HTMLInputElement).value;
    this.apiKey = value;
    settingsService.updateSetting('serpapiApiKey', value);
    this.testMessage = '';
    this.accountInfo = null;
  };

  private boundHandleLensTypeChange: EventListener = event => {
    const value = (event.target as HTMLSelectElement).value;
    if (value === 'all' || value === 'visual_matches' || value === 'exact_matches') {
      this.lensType = value;
      settingsService.updateSetting('serpapiLensType', value);
    }
  };

  private boundHandleMaxResultsChange: EventListener = event => {
    const value = Number((event.target as HTMLSelectElement).value);
    if (VALID_RESULT_COUNTS.includes(value)) {
      this.maxResults = value;
      settingsService.updateSetting('serpapiMaxResults', value);
    }
  };

  private boundHandleSafeChange: EventListener = event => {
    const value = (event.target as HTMLSelectElement).value;
    if (value === 'active' || value === 'off') {
      this.safeSearch = value;
      settingsService.updateSetting('serpapiSafeSearch', value);
    }
  };

  private boundHandleLanguageInput: EventListener = event => {
    const value = (event.target as HTMLInputElement).value;
    this.language = value;
    settingsService.updateSetting('serpapiLanguage', value.trim().toLowerCase());
  };

  private boundHandleCountryInput: EventListener = event => {
    const value = (event.target as HTMLInputElement).value;
    this.country = value;
    settingsService.updateSetting('serpapiCountry', value.trim().toLowerCase());
  };

  private boundHandleNoCacheChange: EventListener = event => {
    const checked = Boolean((event.target as HTMLInputElement).checked);
    this.noCache = checked;
    settingsService.updateSetting('serpapiNoCache', checked);
  };

  componentWillLoad() {
    this.syncFromSettings();
  }

  disconnectedCallback() {
    this.isDisconnected = true;
    this.activeTestRequestId++;
    this.enabledSwitchEl?.removeEventListener('sl-change', this.boundHandleEnabledChange);
    this.apiKeyInputEl?.removeEventListener('sl-input', this.boundHandleApiKeyInput);
    this.lensTypeSelectEl?.removeEventListener('sl-change', this.boundHandleLensTypeChange);
    this.maxResultsSelectEl?.removeEventListener('sl-change', this.boundHandleMaxResultsChange);
    this.safeSelectEl?.removeEventListener('sl-change', this.boundHandleSafeChange);
    this.languageInputEl?.removeEventListener('sl-input', this.boundHandleLanguageInput);
    this.countryInputEl?.removeEventListener('sl-input', this.boundHandleCountryInput);
    this.noCacheSwitchEl?.removeEventListener('sl-change', this.boundHandleNoCacheChange);
  }

  @Method()
  async commitCurrentValues() {
    const trimmedKey = this.apiKey.trim();
    const trimmedLanguage = this.language.trim().toLowerCase();
    const trimmedCountry = this.country.trim().toLowerCase();
    this.apiKey = trimmedKey;
    this.language = trimmedLanguage;
    this.country = trimmedCountry;
    settingsService.updateSetting('serpapiEnabled', this.enabled);
    settingsService.updateSetting('serpapiApiKey', trimmedKey);
    settingsService.updateSetting('serpapiLensType', this.lensType);
    settingsService.updateSetting('serpapiLanguage', trimmedLanguage);
    settingsService.updateSetting('serpapiCountry', trimmedCountry);
    settingsService.updateSetting('serpapiSafeSearch', this.safeSearch);
    settingsService.updateSetting('serpapiMaxResults', this.maxResults);
    settingsService.updateSetting('serpapiNoCache', this.noCache);
  }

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

  private syncFromSettings() {
    this.enabled = settingsState.serpapiEnabled;
    this.apiKey = settingsState.serpapiApiKey;
    this.lensType = settingsState.serpapiLensType;
    this.language = settingsState.serpapiLanguage;
    this.country = settingsState.serpapiCountry;
    this.safeSearch = settingsState.serpapiSafeSearch;
    this.maxResults = settingsState.serpapiMaxResults;
    this.noCache = settingsState.serpapiNoCache;
  }

  private clearApiKey() {
    this.activeTestRequestId++;
    this.testing = false;
    this.apiKey = '';
    this.testMessage = '';
    this.accountInfo = null;
    settingsService.updateSetting('serpapiApiKey', '');
  }

  private async testConnection() {
    const trimmedKey = this.apiKey.trim();
    if (this.testing || !trimmedKey) return;

    const requestId = ++this.activeTestRequestId;
    this.testing = true;
    this.testMessage = '';
    this.accountInfo = null;

    try {
      const info = await serpApiService.getAccountInfo(trimmedKey);
      if (this.isDisconnected || requestId !== this.activeTestRequestId) return;
      this.accountInfo = info;
      this.testSucceeded = true;
      const remaining = info.totalSearchesLeft !== null ? ` (${info.totalSearchesLeft.toLocaleString()} searches left)` : '';
      this.testMessage = `Connected to ${info.planName}${remaining}.`;
    } catch (error) {
      if (this.isDisconnected || requestId !== this.activeTestRequestId) return;
      this.testSucceeded = false;
      this.testMessage = error instanceof Error ? error.message : String(error);
    } finally {
      if (!this.isDisconnected && requestId === this.activeTestRequestId) {
        this.testing = false;
      }
    }
  }

  private renderAccountSummary() {
    if (!this.accountInfo) return null;
    const info = this.accountInfo;
    const usageText =
      info.thisMonthUsage !== null && info.searchesPerMonth !== null
        ? `${info.thisMonthUsage.toLocaleString()} / ${info.searchesPerMonth.toLocaleString()}`
        : info.thisMonthUsage !== null
          ? info.thisMonthUsage.toLocaleString()
          : 'Unknown';

    return (
      <div class="quota-panel">
        <div class="quota-header">
          <sl-icon name="speedometer2"></sl-icon>
          <span>Account Quota</span>
          <sl-badge variant={info.accountStatus.toLowerCase() === 'active' ? 'success' : 'neutral'} pill>
            {info.accountStatus}
          </sl-badge>
        </div>
        <div class="quota-grid">
          <div class="quota-stat">
            <span class="quota-label">Plan</span>
            <span class="quota-value">{info.planName}</span>
          </div>
          <div class="quota-stat">
            <span class="quota-label">Used This Month</span>
            <span class="quota-value">{usageText}</span>
          </div>
          <div class="quota-stat">
            <span class="quota-label">Searches Left</span>
            <span class="quota-value">{info.totalSearchesLeft !== null ? info.totalSearchesLeft.toLocaleString() : 'Unknown'}</span>
          </div>
          <div class="quota-stat">
            <span class="quota-label">Hourly Limit</span>
            <span class="quota-value">{info.hourlyRateLimit !== null ? `${info.hourlyRateLimit.toLocaleString()}/hr` : 'Unknown'}</span>
          </div>
          {info.renewalDate && (
            <div class="quota-stat">
              <span class="quota-label">Renews</span>
              <span class="quota-value">{info.renewalDate}</span>
            </div>
          )}
        </div>
      </div>
    );
  }

  render() {
    const hasKey = this.apiKey.trim().length > 0;
    const isActive = this.enabled && hasKey;

    return (
      <div class="settings-section">
        <div class="section-header">
          <div>
            <div class="settings-header">SerpApi</div>
            <div class="settings-subtext">
              Configure Google Lens reverse image search to identify characters, scenes, products, landmarks, artworks, and image sources.
            </div>
          </div>
        </div>

        <div class="setting-card toggle-card">
          <div class="setting-info">
            <div class="setting-title">Enable Reverse Image Search (Google Lens)</div>
            <div class="setting-description">
              Expose the <code>reverse_image_search</code> tool to tool-capable models. When invoked, the selected image is uploaded to SerpApi (auto-resized under 500 KB; temporary upload expires after 10 minutes).
            </div>
          </div>
          <sl-switch
            id="serpapi-enabled"
            checked={this.enabled}
            ref={(el: any) =>
              (this.enabledSwitchEl = this.bindElementEvent(
                this.enabledSwitchEl,
                el as HTMLElement | undefined,
                'sl-change',
                this.boundHandleEnabledChange,
              ))
            }
          ></sl-switch>
        </div>

        <div class="provider-card">
          <div class="provider-header">
            <div class="provider-heading">
              <div class="provider-icon">
                <sl-icon name="camera"></sl-icon>
              </div>
              <div>
                <div class="provider-title-row">
                  <span class="provider-title">SerpApi Google Lens</span>
                  <sl-badge variant={isActive ? 'success' : hasKey ? 'neutral' : 'warning'}>
                    {isActive ? 'Active' : hasKey ? 'Disabled' : 'Key Required'}
                  </sl-badge>
                </div>
                <div class="provider-tagline">Direct local image upload — no public image hosting required</div>
              </div>
            </div>
            <a class="docs-link" href="https://serpapi.com/manage-api-key" target="_blank" rel="noopener noreferrer">
              serpapi.com/manage-api-key
              <sl-icon name="box-arrow-up-right"></sl-icon>
            </a>
          </div>

          <div class="field-group">
            <div class="label-row">
              <label htmlFor="serpapi-api-key">SerpApi API Key</label>
              <span class={`key-status ${hasKey ? 'configured' : 'empty'}`}>{hasKey ? 'Key entered' : 'Not configured'}</span>
            </div>
            <div class="key-input-row">
              <sl-input
                id="serpapi-api-key"
                type="password"
                password-toggle
                clearable
                placeholder="Enter your SerpApi private API key"
                value={this.apiKey}
                ref={(el: any) =>
                  (this.apiKeyInputEl = this.bindElementEvent(
                    this.apiKeyInputEl,
                    el as HTMLElement | undefined,
                    'sl-input',
                    this.boundHandleApiKeyInput,
                  ))
                }
              ></sl-input>
              <sl-button variant="default" disabled={!hasKey} onClick={() => this.clearApiKey()}>
                Clear
              </sl-button>
              <sl-button variant="primary" outline disabled={this.testing || !hasKey} onClick={() => this.testConnection()}>
                {this.testing ? 'Checking…' : 'Test & Check Quota'}
              </sl-button>
            </div>
            <div class="field-hint">
              Credentials are stored in this browser when you save settings and sent only to your local backend. Checking quota uses SerpApi's free account endpoint and does not consume search credits.
            </div>
            {this.testMessage && (
              <div class={{ 'test-message': true, success: this.testSucceeded, error: !this.testSucceeded }}>
                {this.testMessage}
              </div>
            )}
          </div>

          {this.renderAccountSummary()}
        </div>

        <div class="setting-card">
          <div class="setting-info">
            <div class="setting-title">Default Google Lens Options</div>
            <div class="setting-description">Control which match categories, locale, filtering, and result limits are sent by default.</div>
          </div>

          <div class="options-row">
            <div class="field-group">
              <label htmlFor="serpapi-lens-type">Search Type</label>
              <sl-select
                id="serpapi-lens-type"
                value={this.lensType}
                ref={(el: any) =>
                  (this.lensTypeSelectEl = this.bindElementEvent(
                    this.lensTypeSelectEl,
                    el as HTMLElement | undefined,
                    'sl-change',
                    this.boundHandleLensTypeChange,
                  ))
                }
              >
                <sl-option value="all">All results (Default)</sl-option>
                <sl-option value="visual_matches">Visual matches</sl-option>
                <sl-option value="exact_matches">Exact matches</sl-option>
              </sl-select>
            </div>

            <div class="field-group">
              <label htmlFor="serpapi-max-results">Max Results per Section</label>
              <sl-select
                id="serpapi-max-results"
                value={String(this.maxResults)}
                ref={(el: any) =>
                  (this.maxResultsSelectEl = this.bindElementEvent(
                    this.maxResultsSelectEl,
                    el as HTMLElement | undefined,
                    'sl-change',
                    this.boundHandleMaxResultsChange,
                  ))
                }
              >
                {VALID_RESULT_COUNTS.map(count => (
                  <sl-option key={count} value={String(count)}>
                    {count === 8 ? '8 results (Default)' : `${count} results`}
                  </sl-option>
                ))}
              </sl-select>
            </div>

            <div class="field-group">
              <label htmlFor="serpapi-safe-search">Safe Search</label>
              <sl-select
                id="serpapi-safe-search"
                value={this.safeSearch}
                ref={(el: any) =>
                  (this.safeSelectEl = this.bindElementEvent(
                    this.safeSelectEl,
                    el as HTMLElement | undefined,
                    'sl-change',
                    this.boundHandleSafeChange,
                  ))
                }
              >
                <sl-option value="active">Active (Filter explicit)</sl-option>
                <sl-option value="off">Off</sl-option>
              </sl-select>
            </div>

            <div class="field-group">
              <label htmlFor="serpapi-language">Language (hl)</label>
              <sl-input
                id="serpapi-language"
                clearable
                placeholder="e.g., en, es, ja, en-gb"
                value={this.language}
                ref={(el: any) =>
                  (this.languageInputEl = this.bindElementEvent(
                    this.languageInputEl,
                    el as HTMLElement | undefined,
                    'sl-input',
                    this.boundHandleLanguageInput,
                  ))
                }
              ></sl-input>
            </div>

            <div class="field-group">
              <label htmlFor="serpapi-country">Country</label>
              <sl-input
                id="serpapi-country"
                clearable
                placeholder="e.g., us, gb, jp (optional)"
                value={this.country}
                ref={(el: any) =>
                  (this.countryInputEl = this.bindElementEvent(
                    this.countryInputEl,
                    el as HTMLElement | undefined,
                    'sl-input',
                    this.boundHandleCountryInput,
                  ))
                }
              ></sl-input>
            </div>
          </div>

          <div class="inline-toggle-row">
            <div class="setting-info">
              <div class="inline-toggle-title">Bypass Search Cache (<code>no_cache</code>)</div>
              <div class="field-hint">Force a live Google Lens lookup instead of reusing SerpApi's 1-hour result cache.</div>
            </div>
            <sl-switch
              id="serpapi-no-cache"
              checked={this.noCache}
              ref={(el: any) =>
                (this.noCacheSwitchEl = this.bindElementEvent(
                  this.noCacheSwitchEl,
                  el as HTMLElement | undefined,
                  'sl-change',
                  this.boundHandleNoCacheChange,
                ))
              }
            ></sl-switch>
          </div>
        </div>
      </div>
    );
  }
}
