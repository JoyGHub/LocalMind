import { Component, h, Listen, State } from '@stencil/core';
import { WEB_SEARCH_PROVIDERS } from '../../../constants/web-search';
import { Alert } from '../../../services/alert.service';
import { backgroundTasksService, backgroundTasksState } from '../../../services/background-tasks.service';
import { getWebSearchSecretKey, secretsService, secretsState } from '../../../services/secrets.service';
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
  @State() localSearxngOperation: 'start' | 'stop' | 'restart' | 'uninstall' | null = null;
  @State() localSearxngError = '';
  @State() searxngStatusError = '';
  @State() localFailedSearxngAction: 'install' | 'start' = 'install';
  @State() searxngStatusLoading = true;
  @State() private taskTick = 0;

  private isDisconnected = false;
  private statusRequestId = 0;
  private unsubscribeTaskUpdates?: () => void;
  private unsubscribeTaskDone?: () => void;

  private get searxngOperation(): 'install' | 'start' | 'stop' | 'restart' | 'uninstall' | null {
    return backgroundTasksState.searxngOperation || this.localSearxngOperation;
  }

  private get searxngProgress(): SearxngInstallProgress {
    return backgroundTasksState.searxngInstallProgress || IDLE_SEARXNG_PROGRESS;
  }

  private get searxngError(): string {
    return this.localSearxngError || backgroundTasksState.searxngError;
  }

  private set searxngError(value: string) {
    this.localSearxngError = value;
    if (!value) {
      backgroundTasksState.searxngError = '';
    }
  }

  private get failedSearxngAction(): 'install' | 'start' {
    return this.localSearxngError ? this.localFailedSearxngAction : backgroundTasksState.searxngFailedAction;
  }

  private set failedSearxngAction(value: 'install' | 'start') {
    this.localFailedSearxngAction = value;
  }

  private providerSelectEl?: HTMLElement & { value?: string };
  private apiKeyInputEl?: HTMLElement & { value?: string };
  private endpointInputEl?: HTMLElement & { value?: string };
  private boundHandleProviderChange: EventListener = event => this.handleProviderChange(event);
  private boundHandleApiKeyInput: EventListener = event => this.handleApiKeyInput(event);
  private boundHandleEndpointInput: EventListener = event => this.handleEndpointInput(event);

  componentWillLoad() {
    this.isDisconnected = false;
    this.unsubscribeTaskUpdates = backgroundTasksService.subscribe('searxng', () => {
      if (!this.isDisconnected) {
        this.taskTick = (this.taskTick + 1) % 1_000_000;
      }
    });
    this.unsubscribeTaskDone = backgroundTasksService.onCompleted('searxng', () => {
      if (!this.isDisconnected) {
        this.searxngEndpoint = settingsState.webSearchSearxngEndpoint;
        if (this.endpointInputEl) this.endpointInputEl.value = this.searxngEndpoint;
        void this.refreshSearxngStatus();
      }
    });
    void this.refreshSearxngStatus();
    void secretsService.loadStatus();
  }

  @Listen('focus', { target: 'window' })
  handleWindowFocus() {
    if (!this.searxngOperation) void this.refreshSearxngStatus();
  }

  @Listen('visibilitychange', { target: 'document' })
  handleDocumentVisibilityChange() {
    if (document.visibilityState === 'visible' && !this.searxngOperation) void this.refreshSearxngStatus();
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

  disconnectedCallback() {
    this.isDisconnected = true;
    this.statusRequestId++;
    this.unsubscribeTaskUpdates?.();
    this.unsubscribeTaskUpdates = undefined;
    this.unsubscribeTaskDone?.();
    this.unsubscribeTaskDone = undefined;
    this.bindElementEvents(this.providerSelectEl, undefined, [['sl-change', this.boundHandleProviderChange]]);
    this.bindElementEvents(this.apiKeyInputEl, undefined, [
      ['sl-input', this.boundHandleApiKeyInput],
      ['sl-change', this.boundHandleApiKeyInput],
      ['sl-clear', this.boundHandleApiKeyInput],
    ]);
    this.bindElementEvents(this.endpointInputEl, undefined, [
      ['sl-input', this.boundHandleEndpointInput],
      ['sl-change', this.boundHandleEndpointInput],
      ['sl-clear', this.boundHandleEndpointInput],
    ]);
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
    const value = (event.target as HTMLInputElement).value ?? '';
    this.apiKeys = { ...this.apiKeys, [this.selectedProvider]: value };
    settingsService.updateSetting('webSearchApiKeys', this.apiKeys);
    this.testMessage = '';
  }

  handleEndpointInput(event: Event) {
    this.searxngEndpoint = (event.target as HTMLInputElement).value ?? '';
    settingsService.updateSetting('webSearchSearxngEndpoint', this.searxngEndpoint);
    this.testMessage = '';
  }

  async refreshSearxngStatus() {
    const requestId = ++this.statusRequestId;
    try {
      const status = await searxngService.getStatus();
      if (this.isDisconnected || requestId !== this.statusRequestId) return;
      this.searxngStatus = status;
      this.searxngStatusError = '';
      backgroundTasksService.reconcileSearxng(status);
    } catch (error) {
      if (this.isDisconnected || requestId !== this.statusRequestId) return;
      this.searxngStatusError = error instanceof Error ? error.message : String(error);
    } finally {
      if (!this.isDisconnected && requestId === this.statusRequestId) {
        this.searxngStatusLoading = false;
      }
    }
  }

  private get isSearxngBusy(): boolean {
    return this.searxngOperation !== null;
  }

  private setLocalEndpoint() {
    this.searxngEndpoint = LOCAL_SEARXNG_URL;
    if (this.endpointInputEl) this.endpointInputEl.value = LOCAL_SEARXNG_URL;
    settingsService.updateSetting('webSearchSearxngEndpoint', LOCAL_SEARXNG_URL);
    this.testMessage = '';
  }

  private endpointUsesLocalInstance(): boolean {
    return this.searxngEndpoint.trim().replace(/\/+$/, '') === LOCAL_SEARXNG_URL;
  }

  async installSearxng() {
    if (this.isSearxngBusy) return;
    this.searxngError = '';
    this.searxngStatusError = '';
    try {
      const status = await backgroundTasksService.installSearxng();
      if (this.isDisconnected) return;
      this.searxngStatus = status;
      this.setLocalEndpoint();
    } catch {
      // Error state and alert are handled by backgroundTasksService.
    }
  }

  async startSearxng() {
    if (this.isSearxngBusy) return;
    this.localSearxngOperation = 'start';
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
      this.localSearxngOperation = null;
      await this.refreshSearxngStatus();
    }
  }

  async stopSearxng() {
    if (this.isSearxngBusy) return;
    this.localSearxngOperation = 'stop';
    this.searxngError = '';
    this.searxngStatusError = '';
    try {
      this.searxngStatus = await searxngService.stop();
      Alert.success('Local SearXNG server stopped.');
    } catch (error) {
      this.searxngError = error instanceof Error ? error.message : String(error);
      Alert.error(`Could not stop SearXNG: ${this.searxngError}`);
    } finally {
      this.localSearxngOperation = null;
      await this.refreshSearxngStatus();
    }
  }

  async restartSearxng() {
    if (this.isSearxngBusy) return;
    this.localSearxngOperation = 'restart';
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
      this.localSearxngOperation = null;
      await this.refreshSearxngStatus();
    }
  }

  async uninstallSearxng() {
    if (this.isSearxngBusy) return;
    this.localSearxngOperation = 'uninstall';
    this.searxngError = '';
    this.searxngStatusError = '';
    try {
      await searxngService.uninstall();
      if (this.endpointUsesLocalInstance()) {
        this.searxngEndpoint = '';
        if (this.endpointInputEl) this.endpointInputEl.value = '';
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
      this.localSearxngOperation = null;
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

  private renderTestFeedback() {
    if (!this.testMessage) return null;
    return (
      <div class={{ 'setting-feedback': true, 'success': this.testSucceeded, 'error': !this.testSucceeded }} role={this.testSucceeded ? 'status' : 'alert'}>
        <sl-icon name={this.testSucceeded ? 'check-circle-fill' : 'exclamation-circle'} aria-hidden="true"></sl-icon>
        <span>{this.testMessage}</span>
      </div>
    );
  }

  private renderSearxngStatusBadge(isInstalling: boolean, hasError: boolean) {
    if (isInstalling) {
      return (
        <span class="status-badge status-active">
          <span class="status-dot"></span>
          <span>Installing…</span>
        </span>
      );
    }
    if (hasError) {
      return (
        <span class="status-badge status-error">
          <span class="status-dot"></span>
          <span>Error</span>
        </span>
      );
    }
    if (this.searxngStatusLoading) {
      return (
        <span class="status-badge">
          <span class="status-dot"></span>
          <span>Checking…</span>
        </span>
      );
    }
    if (this.searxngStatus.installed && this.searxngStatus.running) {
      return (
        <span class="status-badge status-installed">
          <sl-icon name="check-circle-fill" aria-hidden="true"></sl-icon>
          <span>Running</span>
        </span>
      );
    }
    if (this.searxngStatus.installed) {
      return (
        <span class="status-badge">
          <span class="status-dot"></span>
          <span>Stopped</span>
        </span>
      );
    }
    return (
      <span class="status-badge">
        <span class="status-dot"></span>
        <span>Not installed</span>
      </span>
    );
  }

  private renderSearxngManager() {
    const isInstalling = this.searxngOperation === 'install' || this.searxngProgress.status === 'installing' || this.searxngStatus.installState.status === 'installing';
    const hasError = Boolean(this.searxngError || this.searxngStatusError || this.searxngStatus.installState.status === 'error');
    const errorMessage = this.searxngError || this.searxngStatusError || this.searxngStatus.installState.error || '';
    const currentProgress = this.searxngProgress.status === 'installing' || this.searxngProgress.status === 'error' ? this.searxngProgress : this.searxngStatus.installState;
    const isBusy = this.isSearxngBusy || this.searxngStatusLoading || isInstalling;

    return (
      <div class="searxng-section">
        <div class="settings-subsection-header">Local SearXNG</div>

        <div class="settings-grid">
          {hasError && (
            <div class="setting-row">
              <div class="status-notice danger" role="alert">
                <div class="status-notice-content">
                  <sl-icon name="exclamation-octagon" aria-hidden="true"></sl-icon>
                  <span>{errorMessage || 'SearXNG could not be started.'}</span>
                </div>
                <sl-button size="small" variant="default" disabled={isBusy} onClick={() => this.retrySearxngAction()}>
                  Retry
                </sl-button>
              </div>
              <div class="reset-btn-slot reset-btn-spacer" aria-hidden="true"></div>
            </div>
          )}

          <div class="setting-row">
            <div class="setting-card engine-card">
              <div class="engine-header">
                <div class="engine-heading">
                  <div class="engine-icon">
                    <sl-icon name="server" aria-hidden="true"></sl-icon>
                  </div>
                  <div class="engine-heading-text">
                    <div class="engine-title-row">
                      <span class="engine-title">Managed Local SearXNG</span>
                      {this.renderSearxngStatusBadge(isInstalling, hasError)}
                    </div>
                    <div class="engine-meta-line">
                      <a class="inline-link" href="https://github.com/searxng/searxng" target="_blank" rel="noopener noreferrer">
                        github.com/searxng/searxng
                        <sl-icon name="box-arrow-up-right" aria-hidden="true"></sl-icon>
                      </a>
                      {this.searxngStatus.installed && this.searxngStatus.version && <span class="engine-installed-meta">· {this.searxngStatus.version}</span>}
                    </div>
                  </div>
                </div>

                <div class="engine-actions">
                  {!this.searxngStatus.installed ? (
                    <sl-button variant="primary" disabled={isBusy} onClick={() => this.installSearxng()}>
                      <sl-icon name="download" slot="prefix"></sl-icon>
                      {isInstalling ? 'Installing…' : 'Install & Start'}
                    </sl-button>
                  ) : this.searxngStatus.running ? (
                    <div class="engine-action-group">
                      <sl-button variant="default" size="small" disabled={isBusy} onClick={() => this.stopSearxng()}>
                        Stop
                      </sl-button>
                      <sl-button variant="default" size="small" disabled={isBusy} onClick={() => this.restartSearxng()}>
                        Restart
                      </sl-button>
                      <sl-button variant="danger" size="small" outline disabled={isBusy} loading={this.searxngOperation === 'uninstall'} onClick={() => this.uninstallSearxng()}>
                        Uninstall
                      </sl-button>
                    </div>
                  ) : (
                    <div class="engine-action-group">
                      <sl-button variant="primary" size="small" disabled={isBusy} onClick={() => this.startSearxng()}>
                        Start
                      </sl-button>
                      <sl-button variant="default" size="small" disabled={isBusy} onClick={() => this.installSearxng()}>
                        Update
                      </sl-button>
                      <sl-button variant="danger" size="small" outline disabled={isBusy} loading={this.searxngOperation === 'uninstall'} onClick={() => this.uninstallSearxng()}>
                        Uninstall
                      </sl-button>
                    </div>
                  )}
                </div>
              </div>

              {this.searxngStatus.installed ? (
                <div class="engine-details">
                  <div class="engine-meta-row">
                    <span class="engine-meta-label">Local endpoint</span>
                    <div class="engine-meta-value">
                      <span class="install-path">{LOCAL_SEARXNG_URL}</span>
                      {!this.endpointUsesLocalInstance() && (
                        <sl-button size="small" variant="default" disabled={isBusy} onClick={() => this.setLocalEndpoint()}>
                          Use local URL
                        </sl-button>
                      )}
                    </div>
                  </div>
                  <div class="engine-meta-row">
                    <span class="engine-meta-label">Install path</span>
                    <span class="install-path">{this.searxngStatus.installPath}</span>
                  </div>
                  <div class="engine-meta-row">
                    <span class="engine-meta-label">Version</span>
                    <span class="engine-meta-text">{this.searxngStatus.version || 'Unknown'}</span>
                  </div>
                  <div class="engine-meta-row">
                    <span class="engine-meta-label">Installed</span>
                    <span class="engine-meta-text">{this.formatInstalledDate(this.searxngStatus.installedAt)}</span>
                  </div>
                </div>
              ) : (
                !isInstalling && <div class="engine-summary">Runs locally in an isolated Python environment — no Docker required.</div>
              )}

              {isInstalling && (
                <div class="progress-block progress-block--divided">
                  <sl-progress-bar value={currentProgress.percent} aria-label="SearXNG installation progress"></sl-progress-bar>
                  <div class="progress-message">
                    {currentProgress.percent}% · {currentProgress.message || 'Installing SearXNG…'}
                  </div>
                </div>
              )}
            </div>
            <div class="reset-btn-slot reset-btn-spacer" aria-hidden="true"></div>
          </div>
        </div>
      </div>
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

  private async handleClearStoredKey(providerId: WebSearchProviderId) {
    const secretKey = getWebSearchSecretKey(providerId);
    if (!secretKey) return;
    await secretsService.deleteSecret(secretKey);
    this.apiKeys = { ...this.apiKeys, [providerId]: '' };
    if (this.apiKeyInputEl) this.apiKeyInputEl.value = '';
    settingsService.updateSetting('webSearchApiKeys', this.apiKeys);
    this.testMessage = '';
  }

  render() {
    const provider = this.activeProvider;
    const currentKey = this.apiKeys[provider.id] || '';
    const secretKey = getWebSearchSecretKey(provider.id);
    const storedEntry = secretKey ? secretsState.status[secretKey] : undefined;
    const hasStoredKey = Boolean(storedEntry?.configured);
    const hasKey = currentKey.trim().length > 0 || hasStoredKey;
    const canTest = !this.testing && (!provider.requiresApiKey || hasKey) && (!provider.requiresEndpoint || Boolean(this.searxngEndpoint.trim()));

    return (
      <div class="provider-section">
        <div class="settings-grid">
          <div class="setting-row">
            <div class="setting-card">
              <div class="setting-info">
                <div class="setting-title">Search provider</div>
                <div class="setting-description">
                  {provider.tagline}.{' '}
                  <a class="inline-link" href={provider.docsUrl} target="_blank" rel="noopener noreferrer">
                    {provider.docsLabel}
                    <sl-icon name="box-arrow-up-right" aria-hidden="true"></sl-icon>
                  </a>
                </div>
              </div>
              <div class="setting-control">
                <sl-select
                  id="web-search-provider"
                  class="param-select"
                  placement="bottom"
                  aria-label="Search provider"
                  value={this.selectedProvider}
                  ref={(el: any) =>
                    (this.providerSelectEl = this.bindElementEvents(this.providerSelectEl, el as HTMLElement | undefined, [['sl-change', this.boundHandleProviderChange]]) as
                      | (HTMLElement & { value?: string })
                      | undefined)
                  }
                >
                  {WEB_SEARCH_PROVIDERS.map(item => (
                    <sl-option key={item.id} value={item.id}>
                      {item.name}
                    </sl-option>
                  ))}
                </sl-select>
              </div>
            </div>
            <div class="reset-btn-slot reset-btn-spacer" aria-hidden="true"></div>
          </div>

          {provider.requiresEndpoint && (
            <div class="setting-row">
              <div class="setting-card">
                <div class="setting-info">
                  <div class="setting-title">Instance URL</div>
                  <div class="setting-description">Local or LAN SearXNG server URL.</div>
                </div>
                <div class="setting-control">
                  <sl-input
                    id="searxng-endpoint"
                    placeholder="http://localhost:8080"
                    aria-label="Instance URL"
                    value={this.searxngEndpoint}
                    clearable
                    ref={(el: any) =>
                      (this.endpointInputEl = this.bindElementEvents(this.endpointInputEl, el as HTMLElement | undefined, [
                        ['sl-input', this.boundHandleEndpointInput],
                        ['sl-change', this.boundHandleEndpointInput],
                        ['sl-clear', this.boundHandleEndpointInput],
                      ]) as (HTMLElement & { value?: string }) | undefined)
                    }
                  ></sl-input>
                </div>
              </div>
              <div class="reset-btn-slot reset-btn-spacer" aria-hidden="true"></div>
            </div>
          )}

          {provider.requiresApiKey || provider.requiresEndpoint ? (
            <div class="setting-row">
              <div class="setting-card api-key-card">
                <div class="setting-info">
                  <div class="setting-title">
                    <span>{provider.keyLabel || 'API Key'}</span>
                    {(provider.requiresApiKey || hasStoredKey) && hasKey && (
                      <span class="status-badge status-connected">
                        <sl-icon name="check-circle-fill" aria-hidden="true"></sl-icon>
                        <span>
                          {hasStoredKey
                            ? `Saved${storedEntry?.last4 ? ` (••••${storedEntry.last4})` : ''}`
                            : 'Key entered'}
                        </span>
                      </span>
                    )}
                  </div>
                  <div class="setting-description">Stored securely on this device (OS keyring) when you save settings.</div>
                </div>
                <div class="setting-control">
                  <div class="api-key-control">
                    <sl-input
                      id="web-search-api-key"
                      class="api-key-input"
                      type="password"
                      password-toggle
                      clearable
                      aria-label={provider.keyLabel || 'API Key'}
                      placeholder={
                        hasStoredKey ? 'Enter new key to replace saved key' : provider.keyPlaceholder || 'Enter API key'
                      }
                      value={currentKey}
                      ref={(el: any) =>
                        (this.apiKeyInputEl = this.bindElementEvents(this.apiKeyInputEl, el as HTMLElement | undefined, [
                          ['sl-input', this.boundHandleApiKeyInput],
                          ['sl-change', this.boundHandleApiKeyInput],
                          ['sl-clear', this.boundHandleApiKeyInput],
                        ]) as (HTMLElement & { value?: string }) | undefined)
                      }
                    ></sl-input>
                    <sl-button class="action-btn" variant="default" loading={this.testing} disabled={!canTest} onClick={() => this.testConnection()}>
                      Test
                    </sl-button>
                    {hasStoredKey && (
                      <sl-button class="action-btn" variant="default" size="small" onClick={() => void this.handleClearStoredKey(provider.id)}>
                        Remove
                      </sl-button>
                    )}
                  </div>
                  {this.renderTestFeedback()}
                </div>
              </div>
              <div class="reset-btn-slot reset-btn-spacer" aria-hidden="true"></div>
            </div>
          ) : (
            <div class="setting-row">
              <div class="setting-card">
                <div class="setting-info">
                  <div class="setting-title">Connection</div>
                  <div class="setting-description">{provider.name} requires no API key.</div>
                </div>
                <div class="setting-control">
                  <div class="connection-control">
                    {this.renderTestFeedback()}
                    <sl-button class="action-btn" variant="default" loading={this.testing} disabled={!canTest} onClick={() => this.testConnection()}>
                      Test
                    </sl-button>
                  </div>
                </div>
              </div>
              <div class="reset-btn-slot reset-btn-spacer" aria-hidden="true"></div>
            </div>
          )}
        </div>

        {provider.id === 'searxng' && this.renderSearxngManager()}
      </div>
    );
  }
}
