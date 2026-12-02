import { Component, h, Listen, State } from '@stencil/core';
import { WEB_SEARCH_PROVIDERS } from '../../../constants/web-search';
import { Alert } from '../../../services/alert.service';
import { searxngService } from '../../../services/searxng.service';
import { settingsService, settingsState } from '../../../services/settings.service';
import { webSearchService } from '../../../services/web-search.service';
import { SearxngInstallProgress, SearxngStatus, WebSearchProviderId } from '../../../types/interfaces';

const LOCAL_SEARXNG_URL = 'http://127.0.0.1:8888';
const IDLE_SEARXNG_PROGRESS: SearxngInstallProgress = {
  status: 'idle',
  stage: 'idle',
  percent: 0,
  message: '',
};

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
  @State() searxngStatus: SearxngStatus = {
    installed: false,
    running: false,
    instanceUrl: LOCAL_SEARXNG_URL,
    port: 8888,
    installPath: 'modules/searxng',
    version: null,
    installedAt: null,
    installState: { ...IDLE_SEARXNG_PROGRESS },
  };
  @State() searxngProgress: SearxngInstallProgress = { ...IDLE_SEARXNG_PROGRESS };
  @State() searxngOperation: 'install' | 'start' | 'stop' | 'restart' | 'uninstall' | null = null;
  @State() searxngError = '';
  @State() searxngStatusError = '';
  @State() failedSearxngAction: 'install' | 'start' = 'install';
  @State() searxngStatusLoading = true;

  private providerSelectEl?: HTMLElement;
  private apiKeyInputEl?: HTMLElement;
  private endpointInputEl?: HTMLElement;
  private boundHandleProviderChange: EventListener = event => this.handleProviderChange(event);
  private boundHandleApiKeyInput: EventListener = event => this.handleApiKeyInput(event);
  private boundHandleEndpointInput: EventListener = event => this.handleEndpointInput(event);

  componentWillLoad() {
    void this.refreshSearxngStatus();
  }

  @Listen('focus', { target: 'window' })
  handleWindowFocus() {
    if (!this.searxngOperation) void this.refreshSearxngStatus();
  }

  @Listen('visibilitychange', { target: 'document' })
  handleDocumentVisibilityChange() {
    if (document.visibilityState === 'visible' && !this.searxngOperation) void this.refreshSearxngStatus();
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

  async refreshSearxngStatus() {
    try {
      this.searxngStatus = await searxngService.getStatus();
      this.searxngStatusError = '';
    } catch (error) {
      this.searxngStatusError = error instanceof Error ? error.message : String(error);
    } finally {
      this.searxngStatusLoading = false;
    }
  }

  private get isSearxngBusy(): boolean {
    return this.searxngOperation !== null;
  }

  private setLocalEndpoint() {
    this.searxngEndpoint = LOCAL_SEARXNG_URL;
    settingsService.updateSetting('webSearchSearxngEndpoint', LOCAL_SEARXNG_URL);
    this.testMessage = '';
  }

  private endpointUsesLocalInstance(): boolean {
    return this.searxngEndpoint.trim().replace(/\/+$/, '') === LOCAL_SEARXNG_URL;
  }

  async installSearxng() {
    if (this.isSearxngBusy) return;
    this.searxngOperation = 'install';
    this.failedSearxngAction = 'install';
    this.searxngError = '';
    this.searxngStatusError = '';
    this.searxngProgress = { ...IDLE_SEARXNG_PROGRESS, status: 'installing', stage: 'cloning', message: 'Preparing the SearXNG repository...' };
    try {
      this.searxngStatus = await searxngService.install(progress => {
        this.searxngProgress = progress;
      });
      this.setLocalEndpoint();
      Alert.success('Local SearXNG is installed and running.');
    } catch (error) {
      this.searxngError = error instanceof Error ? error.message : String(error);
      this.searxngProgress = {
        status: 'error',
        stage: 'error',
        percent: 100,
        message: this.searxngError,
        error: this.searxngError,
      };
      Alert.error(`SearXNG installation failed: ${this.searxngError}`);
    } finally {
      this.searxngOperation = null;
      await this.refreshSearxngStatus();
    }
  }

  async startSearxng() {
    if (this.isSearxngBusy) return;
    this.searxngOperation = 'start';
    this.failedSearxngAction = 'start';
    this.searxngError = '';
    this.searxngStatusError = '';
    try {
      this.searxngStatus = await searxngService.start();
      Alert.success('Local SearXNG server started.');
    } catch (error) {
      this.searxngError = error instanceof Error ? error.message : String(error);
      Alert.error(`Could not start SearXNG: ${this.searxngError}`);
    } finally {
      this.searxngOperation = null;
      await this.refreshSearxngStatus();
    }
  }

  async stopSearxng() {
    if (this.isSearxngBusy) return;
    this.searxngOperation = 'stop';
    this.searxngError = '';
    this.searxngStatusError = '';
    try {
      this.searxngStatus = await searxngService.stop();
      Alert.success('Local SearXNG server stopped.');
    } catch (error) {
      this.searxngError = error instanceof Error ? error.message : String(error);
      Alert.error(`Could not stop SearXNG: ${this.searxngError}`);
    } finally {
      this.searxngOperation = null;
      await this.refreshSearxngStatus();
    }
  }

  async restartSearxng() {
    if (this.isSearxngBusy) return;
    this.searxngOperation = 'restart';
    this.failedSearxngAction = 'start';
    this.searxngError = '';
    this.searxngStatusError = '';
    try {
      await searxngService.stop();
      this.searxngStatus = await searxngService.start();
      Alert.success('Local SearXNG server restarted.');
    } catch (error) {
      this.searxngError = error instanceof Error ? error.message : String(error);
      Alert.error(`Could not restart SearXNG: ${this.searxngError}`);
    } finally {
      this.searxngOperation = null;
      await this.refreshSearxngStatus();
    }
  }

  async uninstallSearxng() {
    if (this.isSearxngBusy) return;
    this.searxngOperation = 'uninstall';
    this.searxngError = '';
    this.searxngStatusError = '';
    try {
      await searxngService.uninstall();
      if (this.endpointUsesLocalInstance()) {
        this.searxngEndpoint = '';
        settingsService.updateSetting('webSearchSearxngEndpoint', '');
      }
      this.searxngStatus = {
        ...this.searxngStatus,
        installed: false,
        running: false,
        version: null,
        installedAt: null,
        installState: { ...IDLE_SEARXNG_PROGRESS },
      };
      Alert.success('Local SearXNG was uninstalled.');
    } catch (error) {
      this.searxngError = error instanceof Error ? error.message : String(error);
      Alert.error(`Could not uninstall SearXNG: ${this.searxngError}`);
    } finally {
      this.searxngOperation = null;
      await this.refreshSearxngStatus();
    }
  }

  retrySearxngAction() {
    if (this.failedSearxngAction === 'install') {
      void this.installSearxng();
    } else {
      void this.startSearxng();
    }
  }

  private formatInstalledDate(value: string | null): string {
    if (!value) return 'Unknown';
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
  }

  private renderSearxngManager() {
    const isInstalling = this.searxngOperation === 'install' || this.searxngProgress.status === 'installing' || this.searxngStatus.installState.status === 'installing';
    const hasError = Boolean(this.searxngError || this.searxngStatusError || this.searxngStatus.installState.status === 'error');
    const badgeText = isInstalling ? 'Installing...' : hasError ? 'Error' : this.searxngStatusLoading ? 'Checking...' : this.searxngStatus.installed ? (this.searxngStatus.running ? 'Running' : 'Stopped') : 'Not Installed';
    const badgeVariant = isInstalling ? 'primary' : hasError ? 'danger' : this.searxngStatus.installed && this.searxngStatus.running ? 'success' : 'neutral';
    const errorMessage = this.searxngError || this.searxngStatusError || this.searxngStatus.installState.error || '';
    const currentProgress = this.searxngProgress.status === 'installing' || this.searxngProgress.status === 'error' ? this.searxngProgress : this.searxngStatus.installState;
    const isBusy = this.isSearxngBusy || this.searxngStatusLoading || isInstalling;

    return (
      <section class="searxng-manager">
        <div class="searxng-manager-header">
          <div class="searxng-manager-title">
            <sl-icon name="server"></sl-icon>
            <strong>Managed Local SearXNG</strong>
            <sl-badge class={{ 'searxng-installing-badge': isInstalling }} variant={badgeVariant} pill>{badgeText}</sl-badge>
          </div>
          <a class="searxng-project-link" href="https://github.com/searxng/searxng" target="_blank" rel="noopener noreferrer">
            Project
            <sl-icon name="box-arrow-up-right"></sl-icon>
          </a>
        </div>

        {this.searxngStatus.installed ? (
          <div class="searxng-details">
            <div class="searxng-detail-row">
              <span><strong>Local Endpoint</strong><code>{LOCAL_SEARXNG_URL}</code></span>
              {!this.endpointUsesLocalInstance() && (
                <sl-button size="small" variant="default" disabled={isBusy} onClick={() => this.setLocalEndpoint()}>Use Local URL</sl-button>
              )}
            </div>
            <div class="searxng-detail-row"><strong>Install Directory</strong><code>{this.searxngStatus.installPath}</code></div>
            <div class="searxng-detail-row"><strong>Version / Commit</strong><span>{this.searxngStatus.version || 'Unknown'}</span></div>
            <div class="searxng-detail-row"><strong>Installed Date</strong><span>{this.formatInstalledDate(this.searxngStatus.installedAt)}</span></div>
          </div>
        ) : (
          <p class="searxng-description">
            Clone and run a private, self-hosted SearXNG metasearch instance locally in an isolated Python environment — no Docker required.
          </p>
        )}

        {isInstalling && (
          <div class="searxng-progress">
            <div class="searxng-progress-label">{currentProgress.message || 'Installing SearXNG...'}</div>
            <sl-progress-bar value={currentProgress.percent} aria-label="SearXNG installation progress"></sl-progress-bar>
          </div>
        )}

        {hasError && (
          <sl-alert class="searxng-error" variant="danger" open>
            <sl-icon slot="icon" name="exclamation-octagon"></sl-icon>
            <span>{errorMessage || 'SearXNG could not be started.'}</span>
            <sl-button size="small" variant="danger" outline disabled={isBusy} onClick={() => this.retrySearxngAction()}>Retry</sl-button>
          </sl-alert>
        )}

        <div class="searxng-actions">
          {!this.searxngStatus.installed ? (
            <sl-button variant="primary" disabled={isBusy} onClick={() => this.installSearxng()}>
              <sl-icon name="download" slot="prefix"></sl-icon>
              {isInstalling ? 'Installing...' : 'Install & Start Local SearXNG'}
            </sl-button>
          ) : this.searxngStatus.running ? (
            <div class="searxng-actions-row">
              <sl-button variant="default" disabled={isBusy} onClick={() => this.stopSearxng()}>Stop Server</sl-button>
              <sl-button variant="primary" outline disabled={isBusy} onClick={() => this.restartSearxng()}>Restart</sl-button>
              <sl-button class="searxng-uninstall" variant="danger" outline disabled={isBusy} onClick={() => this.uninstallSearxng()}>Uninstall</sl-button>
            </div>
          ) : (
            <div class="searxng-actions-row">
              <sl-button variant="primary" disabled={isBusy} onClick={() => this.startSearxng()}>Start Server</sl-button>
              <sl-button variant="default" outline disabled={isBusy} onClick={() => this.installSearxng()}>Update / Reinstall</sl-button>
              <sl-button class="searxng-uninstall" variant="danger" outline disabled={isBusy} onClick={() => this.uninstallSearxng()}>Uninstall</sl-button>
            </div>
          )}
        </div>
      </section>
    );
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
        {provider.id === 'searxng' && this.renderSearxngManager()}
      </div>
    );
  }
}
