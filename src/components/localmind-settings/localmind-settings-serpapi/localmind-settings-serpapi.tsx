import { Component, h, Method, State } from '@stencil/core';
import { secretsService, secretsState } from '../../../services/secrets.service';
import { serpApiService } from '../../../services/serpapi.service';
import { settingsService, settingsState } from '../../../services/settings.service';
import { SerpApiAccountInfo, SerpApiLensType, SerpApiSafeSearch } from '../../../types/interfaces';

type ResettableReverseSearchSetting =
  | 'serpapiEnabled'
  | 'serpapiLensType'
  | 'serpapiMaxResults'
  | 'serpapiSafeSearch'
  | 'serpapiLanguage'
  | 'serpapiCountry'
  | 'serpapiNoCache';

const VALID_RESULT_COUNTS = [5, 8, 10, 15, 20];
const DEFAULT_ENABLED = false;
const DEFAULT_LENS_TYPE: SerpApiLensType = 'all';
const DEFAULT_MAX_RESULTS = 8;
const DEFAULT_SAFE_SEARCH: SerpApiSafeSearch = 'active';
const DEFAULT_LANGUAGE = 'en';
const DEFAULT_COUNTRY = '';
const DEFAULT_NO_CACHE = false;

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

  private enabledSwitchEl?: HTMLElement & { checked?: boolean };
  private apiKeyInputEl?: HTMLElement & { value?: string };
  private lensTypeSelectEl?: HTMLElement & { value?: string };
  private maxResultsSelectEl?: HTMLElement & { value?: string };
  private safeSelectEl?: HTMLElement & { value?: string };
  private languageInputEl?: HTMLElement & { value?: string };
  private countryInputEl?: HTMLElement & { value?: string };
  private noCacheSwitchEl?: HTMLElement & { checked?: boolean };

  private boundHandleEnabledChange: EventListener = event => {
    const checked = Boolean((event.target as HTMLInputElement).checked);
    this.enabled = checked;
    settingsService.updateSetting('serpapiEnabled', checked);
  };

  private boundHandleApiKeyInput: EventListener = event => {
    const value = (event.target as HTMLInputElement).value ?? '';
    this.apiKey = value;
    settingsService.updateSetting('serpapiApiKey', value);
    this.testMessage = '';
    this.accountInfo = null;
    if (!value.trim()) {
      this.activeTestRequestId++;
      this.testing = false;
    }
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
    const value = (event.target as HTMLInputElement).value ?? '';
    this.language = value;
    settingsService.updateSetting('serpapiLanguage', value.trim().toLowerCase());
  };

  private boundHandleCountryInput: EventListener = event => {
    const value = (event.target as HTMLInputElement).value ?? '';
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
    void secretsService.loadStatus();
  }

  disconnectedCallback() {
    this.isDisconnected = true;
    this.activeTestRequestId++;
    this.bindElementEvents(this.enabledSwitchEl, undefined, [['sl-change', this.boundHandleEnabledChange]]);
    this.bindElementEvents(this.apiKeyInputEl, undefined, [
      ['sl-input', this.boundHandleApiKeyInput],
      ['sl-change', this.boundHandleApiKeyInput],
      ['sl-clear', this.boundHandleApiKeyInput],
    ]);
    this.bindElementEvents(this.lensTypeSelectEl, undefined, [['sl-change', this.boundHandleLensTypeChange]]);
    this.bindElementEvents(this.maxResultsSelectEl, undefined, [['sl-change', this.boundHandleMaxResultsChange]]);
    this.bindElementEvents(this.safeSelectEl, undefined, [['sl-change', this.boundHandleSafeChange]]);
    this.bindElementEvents(this.languageInputEl, undefined, [
      ['sl-input', this.boundHandleLanguageInput],
      ['sl-change', this.boundHandleLanguageInput],
      ['sl-clear', this.boundHandleLanguageInput],
    ]);
    this.bindElementEvents(this.countryInputEl, undefined, [
      ['sl-input', this.boundHandleCountryInput],
      ['sl-change', this.boundHandleCountryInput],
      ['sl-clear', this.boundHandleCountryInput],
    ]);
    this.bindElementEvents(this.noCacheSwitchEl, undefined, [['sl-change', this.boundHandleNoCacheChange]]);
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

  private bindElementEvents(
    current: HTMLElement | undefined,
    next: HTMLElement | undefined,
    bindings: ReadonlyArray<[string, EventListener]>,
  ): HTMLElement | undefined {
    if (current === next) return current;
    for (const [eventName, handler] of bindings) {
      current?.removeEventListener(eventName, handler);
      next?.addEventListener(eventName, handler);
    }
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

  private handleResetSetting(key: ResettableReverseSearchSetting) {
    switch (key) {
      case 'serpapiEnabled':
        this.enabled = DEFAULT_ENABLED;
        if (this.enabledSwitchEl) this.enabledSwitchEl.checked = DEFAULT_ENABLED;
        settingsService.updateSetting('serpapiEnabled', DEFAULT_ENABLED);
        break;
      case 'serpapiLensType':
        this.lensType = DEFAULT_LENS_TYPE;
        if (this.lensTypeSelectEl) this.lensTypeSelectEl.value = DEFAULT_LENS_TYPE;
        settingsService.updateSetting('serpapiLensType', DEFAULT_LENS_TYPE);
        break;
      case 'serpapiMaxResults':
        this.maxResults = DEFAULT_MAX_RESULTS;
        if (this.maxResultsSelectEl) this.maxResultsSelectEl.value = String(DEFAULT_MAX_RESULTS);
        settingsService.updateSetting('serpapiMaxResults', DEFAULT_MAX_RESULTS);
        break;
      case 'serpapiSafeSearch':
        this.safeSearch = DEFAULT_SAFE_SEARCH;
        if (this.safeSelectEl) this.safeSelectEl.value = DEFAULT_SAFE_SEARCH;
        settingsService.updateSetting('serpapiSafeSearch', DEFAULT_SAFE_SEARCH);
        break;
      case 'serpapiLanguage':
        this.language = DEFAULT_LANGUAGE;
        if (this.languageInputEl) this.languageInputEl.value = DEFAULT_LANGUAGE;
        settingsService.updateSetting('serpapiLanguage', DEFAULT_LANGUAGE);
        break;
      case 'serpapiCountry':
        this.country = DEFAULT_COUNTRY;
        if (this.countryInputEl) this.countryInputEl.value = DEFAULT_COUNTRY;
        settingsService.updateSetting('serpapiCountry', DEFAULT_COUNTRY);
        break;
      case 'serpapiNoCache':
        this.noCache = DEFAULT_NO_CACHE;
        if (this.noCacheSwitchEl) this.noCacheSwitchEl.checked = DEFAULT_NO_CACHE;
        settingsService.updateSetting('serpapiNoCache', DEFAULT_NO_CACHE);
        break;
    }
  }

  private renderResetButton(key: ResettableReverseSearchSetting) {
    return (
      <div class="reset-btn-slot">
        <sl-tooltip content="Reset to Default" placement="bottom">
          <sl-icon-button
            name="arrow-counterclockwise"
            label="Reset to Default"
            class="reset-default-btn"
            onClick={(event: MouseEvent) => {
              this.handleResetSetting(key);
              (event.currentTarget as HTMLElement | null)?.blur?.();
            }}
          ></sl-icon-button>
        </sl-tooltip>
      </div>
    );
  }

  private async handleClearStoredKey() {
    await secretsService.deleteSecret('serpapi_api_key');
    this.apiKey = '';
    if (this.apiKeyInputEl) this.apiKeyInputEl.value = '';
    settingsService.updateSetting('serpapiApiKey', '');
    this.testMessage = '';
    this.accountInfo = null;
  }

  private async testConnection() {
    const trimmedKey = this.apiKey.trim();
    const storedConfigured = Boolean(secretsState.status.serpapi_api_key?.configured);
    if (this.testing || (!trimmedKey && !storedConfigured)) return;

    const requestId = ++this.activeTestRequestId;
    this.testing = true;
    this.testMessage = '';
    this.accountInfo = null;

    try {
      const info = await serpApiService.getAccountInfo(trimmedKey || undefined);
      if (this.isDisconnected || requestId !== this.activeTestRequestId) return;
      this.accountInfo = info;
      this.testSucceeded = true;
      const remaining = info.totalSearchesLeft !== null ? ` (${info.totalSearchesLeft.toLocaleString('en-US')} searches left)` : '';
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

  private renderAccountCard() {
    if (!this.accountInfo) return null;
    const info = this.accountInfo;
    const isAccountActive = info.accountStatus.toLowerCase() === 'active';
    const usageText =
      info.thisMonthUsage !== null && info.searchesPerMonth !== null
        ? `${info.thisMonthUsage.toLocaleString('en-US')} / ${info.searchesPerMonth.toLocaleString('en-US')}`
        : info.thisMonthUsage !== null
          ? info.thisMonthUsage.toLocaleString('en-US')
          : '—';

    return (
      <div class="setting-row">
        <div class="setting-card quota-card">
          <div class="quota-header">
            <div class="setting-title">Account quota</div>
            <span class={{ 'status-badge': true, 'status-connected': isAccountActive }}>
              {isAccountActive ? <sl-icon name="check-circle-fill" aria-hidden="true"></sl-icon> : <span class="status-dot"></span>}
              <span>{info.accountStatus}</span>
            </span>
          </div>
          <div class="quota-stats">
            <div class="quota-stat">
              <span class="quota-stat-label">Plan</span>
              <span class="quota-stat-value">{info.planName}</span>
            </div>
            <div class="quota-stat">
              <span class="quota-stat-label">Used</span>
              <span class="quota-stat-value">{usageText}</span>
            </div>
            <div class="quota-stat">
              <span class="quota-stat-label">Remaining</span>
              <span class="quota-stat-value">{info.totalSearchesLeft !== null ? info.totalSearchesLeft.toLocaleString('en-US') : '—'}</span>
            </div>
            <div class="quota-stat">
              <span class="quota-stat-label">Hourly limit</span>
              <span class="quota-stat-value">{info.hourlyRateLimit !== null ? `${info.hourlyRateLimit.toLocaleString('en-US')}/hr` : '—'}</span>
            </div>
            {info.renewalDate && (
              <div class="quota-stat">
                <span class="quota-stat-label">Renews</span>
                <span class="quota-stat-value">{info.renewalDate}</span>
              </div>
            )}
          </div>
        </div>
        <div class="reset-btn-slot reset-btn-spacer" aria-hidden="true"></div>
      </div>
    );
  }

  render() {
    const storedKey = secretsState.status.serpapi_api_key;
    const hasStoredKey = Boolean(storedKey?.configured);
    const hasKey = this.apiKey.trim().length > 0 || hasStoredKey;
    const isActive = this.enabled && hasKey;

    return (
      <div class="settings-section">
        <div class="settings-header">Reverse Image Search</div>

        <div class="settings-grid">
          <div class="setting-row">
            <div class="setting-card">
              <div class="setting-info">
                <div class="setting-title">Enable reverse image search</div>
                <div class="setting-description">Search images via Google Lens using SerpApi.</div>
                <div class="setting-hint">Uploads are resized under 500 KB and expire after 10 minutes.</div>
              </div>
              <div class="setting-control switch-control">
                <sl-switch
                  id="serpapi-enabled"
                  checked={this.enabled}
                  aria-label="Enable reverse image search"
                  ref={(el: any) =>
                    (this.enabledSwitchEl = this.bindElementEvents(this.enabledSwitchEl, el as HTMLElement | undefined, [['sl-change', this.boundHandleEnabledChange]]) as
                      | (HTMLElement & { checked?: boolean })
                      | undefined)
                  }
                ></sl-switch>
              </div>
            </div>
            {this.renderResetButton('serpapiEnabled')}
          </div>

          <div class="setting-row">
            <div class="setting-card api-key-card">
              <div class="setting-info">
                <div class="setting-title">
                  <span>SerpApi API key</span>
                  {hasKey && (
                    <span class={{ 'status-badge': true, 'status-connected': isActive }}>
                      {isActive ? <sl-icon name="check-circle-fill" aria-hidden="true"></sl-icon> : <span class="status-dot"></span>}
                      <span>
                        {isActive ? 'Active' : 'Disabled'}
                        {hasStoredKey && storedKey?.last4 ? ` (••••${storedKey.last4})` : ''}
                      </span>
                    </span>
                  )}
                </div>
                <div class="setting-description">
                  Stored securely on this device (OS keyring).{' '}
                  <a class="inline-link" href="https://serpapi.com/manage-api-key" target="_blank" rel="noopener noreferrer">
                    Get key
                    <sl-icon name="box-arrow-up-right" aria-hidden="true"></sl-icon>
                  </a>
                </div>
              </div>
              <div class="setting-control">
                <div class="api-key-control">
                  <sl-input
                    id="serpapi-api-key"
                    class="api-key-input"
                    type="password"
                    password-toggle
                    clearable
                    aria-label="SerpApi API key"
                    placeholder={hasStoredKey ? 'Enter new key to replace saved key' : 'Enter API key'}
                    value={this.apiKey}
                    ref={(el: any) =>
                      (this.apiKeyInputEl = this.bindElementEvents(this.apiKeyInputEl, el as HTMLElement | undefined, [
                        ['sl-input', this.boundHandleApiKeyInput],
                        ['sl-change', this.boundHandleApiKeyInput],
                        ['sl-clear', this.boundHandleApiKeyInput],
                      ]) as (HTMLElement & { value?: string }) | undefined)
                    }
                  ></sl-input>
                  <sl-button class="action-btn" variant="default" loading={this.testing} disabled={this.testing || !hasKey} onClick={() => this.testConnection()}>
                    Test
                  </sl-button>
                  {hasStoredKey && (
                    <sl-button class="action-btn" variant="default" size="small" onClick={() => void this.handleClearStoredKey()}>
                      Remove
                    </sl-button>
                  )}
                </div>
                {this.testMessage && (
                  <div class={{ 'setting-feedback': true, 'success': this.testSucceeded, 'error': !this.testSucceeded }} role={this.testSucceeded ? 'status' : 'alert'}>
                    <sl-icon name={this.testSucceeded ? 'check-circle-fill' : 'exclamation-circle'} aria-hidden="true"></sl-icon>
                    <span>{this.testMessage}</span>
                  </div>
                )}
              </div>
            </div>
            <div class="reset-btn-slot reset-btn-spacer" aria-hidden="true"></div>
          </div>

          {this.renderAccountCard()}
        </div>

        <div class="settings-subsection-header">Defaults</div>
        <div class="settings-grid">
          <div class="setting-row">
            <div class="setting-card">
              <div class="setting-info">
                <div class="setting-title">Search type</div>
                <div class="setting-description">Match category returned by Google Lens.</div>
              </div>
              <div class="setting-control">
                <sl-select
                  id="serpapi-lens-type"
                  class="param-select"
                  placement="bottom"
                  aria-label="Search type"
                  value={this.lensType}
                  ref={(el: any) =>
                    (this.lensTypeSelectEl = this.bindElementEvents(this.lensTypeSelectEl, el as HTMLElement | undefined, [['sl-change', this.boundHandleLensTypeChange]]) as
                      | (HTMLElement & { value?: string })
                      | undefined)
                  }
                >
                  <sl-option value="all">All results (Recommended)</sl-option>
                  <sl-option value="visual_matches">Visual matches</sl-option>
                  <sl-option value="exact_matches">Exact matches</sl-option>
                </sl-select>
              </div>
            </div>
            {this.renderResetButton('serpapiLensType')}
          </div>

          <div class="setting-row">
            <div class="setting-card">
              <div class="setting-info">
                <div class="setting-title">Max results</div>
                <div class="setting-description">Limit per result section.</div>
              </div>
              <div class="setting-control">
                <sl-select
                  id="serpapi-max-results"
                  class="param-select"
                  placement="bottom"
                  aria-label="Max results"
                  value={String(this.maxResults)}
                  ref={(el: any) =>
                    (this.maxResultsSelectEl = this.bindElementEvents(this.maxResultsSelectEl, el as HTMLElement | undefined, [
                      ['sl-change', this.boundHandleMaxResultsChange],
                    ]) as (HTMLElement & { value?: string }) | undefined)
                  }
                >
                  {VALID_RESULT_COUNTS.map(count => (
                    <sl-option key={count} value={String(count)}>
                      {count === DEFAULT_MAX_RESULTS ? '8 results (Recommended)' : `${count} results`}
                    </sl-option>
                  ))}
                </sl-select>
              </div>
            </div>
            {this.renderResetButton('serpapiMaxResults')}
          </div>

          <div class="setting-row">
            <div class="setting-card">
              <div class="setting-info">
                <div class="setting-title">Safe search</div>
                <div class="setting-description">Filter explicit matches from results.</div>
              </div>
              <div class="setting-control">
                <sl-select
                  id="serpapi-safe-search"
                  class="param-select"
                  placement="bottom"
                  aria-label="Safe search"
                  value={this.safeSearch}
                  ref={(el: any) =>
                    (this.safeSelectEl = this.bindElementEvents(this.safeSelectEl, el as HTMLElement | undefined, [['sl-change', this.boundHandleSafeChange]]) as
                      | (HTMLElement & { value?: string })
                      | undefined)
                  }
                >
                  <sl-option value="active">Active</sl-option>
                  <sl-option value="off">Off</sl-option>
                </sl-select>
              </div>
            </div>
            {this.renderResetButton('serpapiSafeSearch')}
          </div>

          <div class="setting-row">
            <div class="setting-card">
              <div class="setting-info">
                <div class="setting-title">
                  <span>Language</span>
                  <code class="setting-param">hl</code>
                </div>
                <div class="setting-description">Result language code.</div>
              </div>
              <div class="setting-control">
                <sl-input
                  id="serpapi-language"
                  clearable
                  aria-label="Language"
                  placeholder="e.g. en, es, ja"
                  value={this.language}
                  ref={(el: any) =>
                    (this.languageInputEl = this.bindElementEvents(this.languageInputEl, el as HTMLElement | undefined, [
                      ['sl-input', this.boundHandleLanguageInput],
                      ['sl-change', this.boundHandleLanguageInput],
                      ['sl-clear', this.boundHandleLanguageInput],
                    ]) as (HTMLElement & { value?: string }) | undefined)
                  }
                ></sl-input>
              </div>
            </div>
            {this.renderResetButton('serpapiLanguage')}
          </div>

          <div class="setting-row">
            <div class="setting-card">
              <div class="setting-info">
                <div class="setting-title">Country</div>
                <div class="setting-description">Optional country code for localized results.</div>
              </div>
              <div class="setting-control">
                <sl-input
                  id="serpapi-country"
                  clearable
                  aria-label="Country"
                  placeholder="e.g. us, gb, jp"
                  value={this.country}
                  ref={(el: any) =>
                    (this.countryInputEl = this.bindElementEvents(this.countryInputEl, el as HTMLElement | undefined, [
                      ['sl-input', this.boundHandleCountryInput],
                      ['sl-change', this.boundHandleCountryInput],
                      ['sl-clear', this.boundHandleCountryInput],
                    ]) as (HTMLElement & { value?: string }) | undefined)
                  }
                ></sl-input>
              </div>
            </div>
            {this.renderResetButton('serpapiCountry')}
          </div>

          <div class="setting-row">
            <div class="setting-card">
              <div class="setting-info">
                <div class="setting-title">
                  <span>Bypass cache</span>
                  <code class="setting-param">no_cache</code>
                </div>
                <div class="setting-description">Skip SerpApi's 1-hour result cache.</div>
              </div>
              <div class="setting-control switch-control">
                <sl-switch
                  id="serpapi-no-cache"
                  checked={this.noCache}
                  aria-label="Bypass cache"
                  ref={(el: any) =>
                    (this.noCacheSwitchEl = this.bindElementEvents(this.noCacheSwitchEl, el as HTMLElement | undefined, [['sl-change', this.boundHandleNoCacheChange]]) as
                      | (HTMLElement & { checked?: boolean })
                      | undefined)
                  }
                ></sl-switch>
              </div>
            </div>
            {this.renderResetButton('serpapiNoCache')}
          </div>
        </div>
      </div>
    );
  }
}
