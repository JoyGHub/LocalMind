import { Component, h, Method, Prop, State } from '@stencil/core';
import { Alert } from '../../../services/alert.service';
import { cloudPricingService, cloudPricingState } from '../../../services/cloud-pricing.service';
import { secretsService, secretsState } from '../../../services/secrets.service';
import { settingsService, settingsState } from '../../../services/settings.service';
import type { OllamaModel } from '../../../types/interfaces';
import { formatUsd, isCloudModelName } from '../../../utils/cloud-cost';

type ResettableCloudSetting = 'showInlineMessageCost' | 'conversationCostWarningUsd' | 'blockLocalToolsOnCloud';

const DEFAULT_SHOW_INLINE_COST = true;
const DEFAULT_WARNING_USD = 0;
const DEFAULT_BLOCK_LOCAL_TOOLS_ON_CLOUD = false;

@Component({
  tag: 'localmind-settings-cloud',
  styleUrl: 'localmind-settings-cloud.css',
  shadow: true,
})
export class LocalMindSettingsCloud {
  @Prop() models: OllamaModel[] = [];

  @State() apiKeyDraft: string = '';
  @State() warningUsdDraft: string = String(DEFAULT_WARNING_USD);
  @State() showInlineCostDraft: boolean = DEFAULT_SHOW_INLINE_COST;
  @State() blockLocalToolsOnCloudDraft: boolean = DEFAULT_BLOCK_LOCAL_TOOLS_ON_CLOUD;

  private isDisconnected = false;
  private apiKeyInputEl?: HTMLElement & { value?: string };
  private inlineCostSwitchEl?: HTMLElement & { checked?: boolean };
  private blockLocalToolsSwitchEl?: HTMLElement & { checked?: boolean };
  private warningInputEl?: HTMLElement & { value?: string };

  private boundHandleApiKeyInput: EventListener = event => {
    this.apiKeyDraft = (event.target as HTMLInputElement).value ?? '';
  };

  private boundHandleInlineCostChange: EventListener = event => {
    this.showInlineCostDraft = Boolean((event.target as HTMLInputElement).checked);
  };

  private boundHandleBlockLocalToolsChange: EventListener = event => {
    const checked = Boolean((event.target as HTMLInputElement).checked);
    this.blockLocalToolsOnCloudDraft = checked;
    settingsService.updateSetting('blockLocalToolsOnCloud', checked);
  };

  private boundHandleWarningInput: EventListener = event => {
    this.warningUsdDraft = (event.target as HTMLInputElement).value ?? String(DEFAULT_WARNING_USD);
  };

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
    this.bindElementEvents(this.apiKeyInputEl, undefined, [
      ['sl-input', this.boundHandleApiKeyInput],
      ['sl-change', this.boundHandleApiKeyInput],
    ]);
    this.bindElementEvents(this.inlineCostSwitchEl, undefined, [['sl-change', this.boundHandleInlineCostChange]]);
    this.bindElementEvents(this.blockLocalToolsSwitchEl, undefined, [['sl-change', this.boundHandleBlockLocalToolsChange]]);
    this.bindElementEvents(this.warningInputEl, undefined, [
      ['sl-input', this.boundHandleWarningInput],
      ['sl-change', this.boundHandleWarningInput],
    ]);
  }

  componentWillLoad() {
    this.apiKeyDraft = settingsState.ollamaCloudApiKey || '';
    this.warningUsdDraft = String(settingsState.conversationCostWarningUsd ?? DEFAULT_WARNING_USD);
    this.showInlineCostDraft = settingsState.showInlineMessageCost !== false;
    this.blockLocalToolsOnCloudDraft = Boolean(settingsState.blockLocalToolsOnCloud);

    const initialDraft = this.apiKeyDraft.trim();
    void secretsService.loadStatus().then(() => {
      if (this.isDisconnected) return;
      if (initialDraft || secretsService.isConfigured('ollama_cloud_api_key')) {
        void cloudPricingService.refreshBalance();
        void cloudPricingService.fetchUsage(cloudPricingState.usageRange);
      }
    });
    if (this.apiKeyDraft.trim() || secretsService.isConfigured('ollama_cloud_api_key')) {
      void cloudPricingService.refreshBalance();
      void cloudPricingService.fetchUsage(cloudPricingState.usageRange);
    }
    const cloudModels = this.getCloudModelNames();
    if (Object.keys(cloudPricingState.pricingMap).length === 0) {
      void cloudPricingService.loadPricing({ models: cloudModels });
    }
  }

  private getCloudModelNames(): string[] {
    return (this.models || []).filter(m => isCloudModelName(m.model, m)).map(m => m.model);
  }

  @Method()
  async commitCurrentValues() {
    const apiKeyValue = this.apiKeyInputEl?.value ?? this.apiKeyDraft;
    const warningValue = this.warningInputEl?.value ?? this.warningUsdDraft;
    const inlineChecked =
      this.inlineCostSwitchEl !== undefined
        ? Boolean(this.inlineCostSwitchEl.checked)
        : this.showInlineCostDraft;
    const blockLocalChecked =
      this.blockLocalToolsSwitchEl !== undefined
        ? Boolean(this.blockLocalToolsSwitchEl.checked)
        : this.blockLocalToolsOnCloudDraft;

    this.apiKeyDraft = apiKeyValue;
    this.warningUsdDraft = warningValue;
    this.showInlineCostDraft = inlineChecked;
    this.blockLocalToolsOnCloudDraft = blockLocalChecked;

    settingsService.updateSetting('ollamaCloudApiKey', apiKeyValue.trim());
    settingsService.updateSetting('showInlineMessageCost', inlineChecked);
    settingsService.updateSetting('blockLocalToolsOnCloud', blockLocalChecked);
    const parsedWarning = parseFloat(warningValue);
    settingsService.updateSetting(
      'conversationCostWarningUsd',
      Number.isFinite(parsedWarning) && parsedWarning > 0 ? parsedWarning : DEFAULT_WARNING_USD,
    );
  }

  private async handleClearStoredKey() {
    const ok = await secretsService.deleteSecret('ollama_cloud_api_key');
    this.apiKeyDraft = '';
    if (this.apiKeyInputEl) this.apiKeyInputEl.value = '';
    settingsService.updateSetting('ollamaCloudApiKey', '');
    if (ok) {
      cloudPricingState.balanceConfigured = false;
      cloudPricingState.balance = null;
      Alert.success('Removed saved Ollama Cloud API key.');
    }
  }

  private async handleTestConnection() {
    await this.commitCurrentValues();
    settingsService.saveSettings();
    await cloudPricingService.refreshBalance(true);
    if (cloudPricingState.balanceError) {
      Alert.error(cloudPricingState.balanceError);
    } else if (cloudPricingState.balanceConfigured) {
      Alert.success('Connected to Ollama Cloud.');
      void cloudPricingService.fetchUsage(cloudPricingState.usageRange, true);
    } else {
      Alert.error('Enter an Ollama API key to check live credits.');
    }
  }

  private async handleRefreshRates() {
    await cloudPricingService.loadPricing({ models: this.getCloudModelNames(), forceRefresh: true });
    if (cloudPricingState.pricingError) {
      Alert.error(cloudPricingState.pricingError);
    } else {
      Alert.success('Cloud pricing rates refreshed.');
    }
  }

  private handleResetSetting(key: ResettableCloudSetting) {
    switch (key) {
      case 'showInlineMessageCost':
        this.showInlineCostDraft = DEFAULT_SHOW_INLINE_COST;
        if (this.inlineCostSwitchEl) this.inlineCostSwitchEl.checked = DEFAULT_SHOW_INLINE_COST;
        settingsService.updateSetting('showInlineMessageCost', DEFAULT_SHOW_INLINE_COST);
        break;
      case 'conversationCostWarningUsd':
        this.warningUsdDraft = String(DEFAULT_WARNING_USD);
        if (this.warningInputEl) this.warningInputEl.value = String(DEFAULT_WARNING_USD);
        settingsService.updateSetting('conversationCostWarningUsd', DEFAULT_WARNING_USD);
        break;
      case 'blockLocalToolsOnCloud':
        this.blockLocalToolsOnCloudDraft = DEFAULT_BLOCK_LOCAL_TOOLS_ON_CLOUD;
        if (this.blockLocalToolsSwitchEl) this.blockLocalToolsSwitchEl.checked = DEFAULT_BLOCK_LOCAL_TOOLS_ON_CLOUD;
        settingsService.updateSetting('blockLocalToolsOnCloud', DEFAULT_BLOCK_LOCAL_TOOLS_ON_CLOUD);
        break;
    }
  }

  private renderResetButton(key: ResettableCloudSetting) {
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

  private renderCreditsCard() {
    const balance = cloudPricingState.balance;
    if (!cloudPricingState.balanceConfigured || !balance) return null;

    const includedUsd = balance.included?.balance_usd;
    const allowanceUsd = balance.included?.allowance_usd;
    const hasIncludedAllowance =
      includedUsd !== undefined && allowanceUsd !== undefined && allowanceUsd > 0;
    const purchasedUsd = balance.purchased?.balance_usd;
    const hasPurchasedBalance = purchasedUsd !== undefined && Number.isFinite(purchasedUsd);
    const resetDate = balance.included?.period?.until
      ? new Date(balance.included.period.until).toLocaleDateString()
      : null;
    const session = balance.included?.session;
    const weekly = balance.included?.weekly;
    const totalRemainingUsd =
      (hasIncludedAllowance ? includedUsd : 0) + (hasPurchasedBalance ? purchasedUsd : 0);

    return (
      <div class="setting-row">
        <div class="setting-card credits-card">
          {hasIncludedAllowance && (() => {
            const pct = Math.max(0, Math.min(100, Math.round((includedUsd / allowanceUsd) * 100)));
            return (
              <div class="credits-section">
                <div class="credits-header">
                  <span class="credits-label">Included credits</span>
                  <span class="credits-value">
                    <span class="credits-amount">{formatUsd(includedUsd)}</span>
                    <span class="credits-total"> / {formatUsd(allowanceUsd)}</span>
                  </span>
                </div>
                <sl-progress-bar class="credits-progress" value={pct}></sl-progress-bar>
                <div class="credits-meta">
                  <span>{pct}% left</span>
                  {resetDate && <span>Resets {resetDate}</span>}
                </div>
              </div>
            );
          })()}

          {(session || weekly) && (
            <div class={{ 'credits-section': true, 'credits-section--divided': hasIncludedAllowance }}>
              {session && (
                <div class="credits-row">
                  <span class="credits-label">Session quota</span>
                  <span class="credits-quota">{Math.round(session.remaining_percent)}% left</span>
                </div>
              )}
              {weekly && (
                <div class="credits-row">
                  <span class="credits-label">Weekly quota</span>
                  <span class="credits-quota">{Math.round(weekly.remaining_percent)}% left</span>
                </div>
              )}
            </div>
          )}

          {hasPurchasedBalance && (
            <div
              class={{
                'credits-section': true,
                'credits-section--divided': hasIncludedAllowance || Boolean(session || weekly),
              }}
            >
              <div class="credits-header">
                <span class="credits-label">Purchased credits</span>
                <span class="credits-amount">{formatUsd(purchasedUsd)}</span>
              </div>
            </div>
          )}

          {!hasIncludedAllowance && !session && !weekly && !hasPurchasedBalance && (
            <div class="credits-header">
              <span class="credits-label">Credits remaining</span>
              <span class="credits-amount">{formatUsd(totalRemainingUsd)}</span>
            </div>
          )}
        </div>
        <div class="reset-btn-slot reset-btn-spacer" aria-hidden="true"></div>
      </div>
    );
  }

  private renderUsageCard() {
    if (!cloudPricingState.balanceConfigured) return null;
    const usage = cloudPricingState.usage;

    return (
      <div class="setting-row">
        <div class="setting-card usage-card">
          <div class="usage-header">
            <div class="setting-title">Usage</div>
            <div class="range-segmented" role="group" aria-label="Usage range">
              {(['24h', '7d', '30d'] as const).map(range => (
                <button
                  type="button"
                  class={{ 'range-btn': true, 'active': cloudPricingState.usageRange === range }}
                  aria-pressed={cloudPricingState.usageRange === range ? 'true' : 'false'}
                  onClick={() => void cloudPricingService.fetchUsage(range)}
                >
                  {range}
                </button>
              ))}
            </div>
          </div>

          {cloudPricingState.usageLoading && (
            <div class="usage-loading">
              <sl-spinner></sl-spinner>
              <span>Loading usage…</span>
            </div>
          )}
          {cloudPricingState.usageError && (
            <div class="setting-feedback error" role="alert">
              <sl-icon name="exclamation-circle" aria-hidden="true"></sl-icon>
              <span>{cloudPricingState.usageError}</span>
            </div>
          )}
          {usage && !cloudPricingState.usageLoading && (
            <div class="usage-stats">
              <div class="usage-stat">
                <span class="usage-stat-label">Spend</span>
                <span class="usage-stat-value">{formatUsd(usage.totals.usage_usd)}</span>
              </div>
              <div class="usage-stat">
                <span class="usage-stat-label">Requests</span>
                <span class="usage-stat-value">{usage.totals.request_count.toLocaleString('en-US')}</span>
              </div>
              <div class="usage-stat">
                <span class="usage-stat-label">Input</span>
                <span class="usage-stat-value">{usage.totals.input_tokens.toLocaleString('en-US')}</span>
              </div>
              <div class="usage-stat">
                <span class="usage-stat-label">Cached</span>
                <span class="usage-stat-value">{usage.totals.cached_input_tokens.toLocaleString('en-US')}</span>
              </div>
              <div class="usage-stat">
                <span class="usage-stat-label">Output</span>
                <span class="usage-stat-value">{usage.totals.output_tokens.toLocaleString('en-US')}</span>
              </div>
            </div>
          )}
        </div>
        <div class="reset-btn-slot reset-btn-spacer" aria-hidden="true"></div>
      </div>
    );
  }

  render() {
    const cloudModels = (this.models || []).filter(m => isCloudModelName(m.model, m));
    const pricingEntries = Object.values(cloudPricingState.pricingMap).sort((a, b) => a.model.localeCompare(b.model));
    const displayRows =
      cloudModels.length > 0
        ? cloudModels.map(m => ({
            name: m.model,
            rate: cloudPricingService.resolvePricingForModel(m.model),
          }))
        : pricingEntries.map(entry => ({ name: entry.model, rate: entry }));

    const updatedDate = cloudPricingState.pricingFetchedAt
      ? new Date(cloudPricingState.pricingFetchedAt).toLocaleDateString()
      : null;
    const updatedTooltip = cloudPricingState.pricingFetchedAt
      ? `Updated ${new Date(cloudPricingState.pricingFetchedAt).toLocaleString()}${
          cloudPricingState.pricingSources.length ? ` (${cloudPricingState.pricingSources.join(', ')})` : ''
        }`
      : 'Using bundled fallback rates';

    return (
      <div class="settings-section">
        <div class="settings-header">Ollama Cloud</div>

        <div class="settings-grid">
          <div class="setting-row">
            <div class="setting-card api-key-card">
              <div class="setting-info">
                <div class="setting-title">
                  <span>API Key</span>
                  {cloudPricingState.balanceConfigured ? (
                    <span class="status-badge status-connected">
                      <sl-icon name="check-circle-fill" aria-hidden="true"></sl-icon>
                      <span>Connected</span>
                    </span>
                  ) : secretsState.status.ollama_cloud_api_key?.configured ? (
                    <span class="status-badge status-connected">
                      <sl-icon name="shield-lock-fill" aria-hidden="true"></sl-icon>
                      <span>
                        Saved{secretsState.status.ollama_cloud_api_key.last4 ? ` (••••${secretsState.status.ollama_cloud_api_key.last4})` : ''}
                      </span>
                    </span>
                  ) : null}
                </div>
                <div class="setting-description">
                  Optional, stored securely on this device (OS keyring).{' '}
                  <a
                    class="inline-link"
                    href="https://ollama.com/settings/keys"
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    Get key
                    <sl-icon name="box-arrow-up-right" aria-hidden="true"></sl-icon>
                  </a>
                </div>
              </div>
              <div class="setting-control">
                <div class="api-key-control">
                  <sl-input
                    class="api-key-input"
                    type="password"
                    password-toggle
                    placeholder={
                      secretsState.status.ollama_cloud_api_key?.configured
                        ? 'Enter new key to replace saved key'
                        : 'Enter API key'
                    }
                    aria-label="Ollama API key"
                    value={this.apiKeyDraft}
                    ref={(el: HTMLElement | undefined) => {
                      this.apiKeyInputEl = this.bindElementEvents(this.apiKeyInputEl, el, [
                        ['sl-input', this.boundHandleApiKeyInput],
                        ['sl-change', this.boundHandleApiKeyInput],
                      ]) as (HTMLElement & { value?: string }) | undefined;
                    }}
                  ></sl-input>
                  <sl-button
                    class="action-btn"
                    variant="default"
                    loading={cloudPricingState.balanceLoading}
                    onClick={() => this.handleTestConnection()}
                  >
                    {cloudPricingState.balanceConfigured ? 'Refresh' : 'Connect'}
                  </sl-button>
                  {secretsState.status.ollama_cloud_api_key?.configured && (
                    <sl-button
                      class="action-btn"
                      variant="default"
                      size="small"
                      onClick={() => void this.handleClearStoredKey()}
                    >
                      Remove
                    </sl-button>
                  )}
                </div>
                {cloudPricingState.balanceError && (
                  <div class="setting-feedback error" role="alert">
                    <sl-icon name="exclamation-circle" aria-hidden="true"></sl-icon>
                    <span>{cloudPricingState.balanceError}</span>
                  </div>
                )}
              </div>
            </div>
            <div class="reset-btn-slot reset-btn-spacer" aria-hidden="true"></div>
          </div>

          {this.renderCreditsCard()}
          {this.renderUsageCard()}
        </div>

        <div class="settings-subsection-header">Privacy</div>
        <div class="settings-grid">
          <div class="setting-row">
            <div class="setting-card">
              <div class="setting-info">
                <div class="setting-title">Block local tools on cloud models</div>
                <div class="setting-description">
                  Disable saved memories, system info, and local file-reading tools when chatting with remote Ollama Cloud models.
                </div>
              </div>
              <div class="setting-control switch-control">
                <sl-switch
                  checked={this.blockLocalToolsOnCloudDraft}
                  aria-label="Block local tools on cloud models"
                  ref={(el: HTMLElement | undefined) => {
                    this.blockLocalToolsSwitchEl = this.bindElementEvents(this.blockLocalToolsSwitchEl, el, [
                      ['sl-change', this.boundHandleBlockLocalToolsChange],
                    ]) as (HTMLElement & { checked?: boolean }) | undefined;
                  }}
                ></sl-switch>
              </div>
            </div>
            {this.renderResetButton('blockLocalToolsOnCloud')}
          </div>
        </div>

        <div class="settings-subsection-header">Cost Display</div>
        <div class="settings-grid">
          <div class="setting-row">
            <div class="setting-card">
              <div class="setting-info">
                <div class="setting-title">Inline message cost</div>
                <div class="setting-description">Show cost next to the model name.</div>
              </div>
              <div class="setting-control switch-control">
                <sl-switch
                  checked={this.showInlineCostDraft}
                  aria-label="Inline message cost"
                  ref={(el: HTMLElement | undefined) => {
                    this.inlineCostSwitchEl = this.bindElementEvents(this.inlineCostSwitchEl, el, [
                      ['sl-change', this.boundHandleInlineCostChange],
                    ]) as (HTMLElement & { checked?: boolean }) | undefined;
                  }}
                ></sl-switch>
              </div>
            </div>
            {this.renderResetButton('showInlineMessageCost')}
          </div>

          <div class="setting-row">
            <div class="setting-card">
              <div class="setting-info">
                <div class="setting-title">Cost warning</div>
                <div class="setting-description">Highlight chats above this USD total.</div>
                <div class="setting-hint">
                  <code>0</code> disables warnings.
                </div>
              </div>
              <div class="setting-control">
                <div class="currency-control">
                  <sl-input
                    class="currency-input"
                    type="number"
                    min="0"
                    step="0.1"
                    value={this.warningUsdDraft}
                    aria-label="Conversation cost warning (USD)"
                    ref={(el: HTMLElement | undefined) => {
                      this.warningInputEl = this.bindElementEvents(this.warningInputEl, el, [
                        ['sl-input', this.boundHandleWarningInput],
                        ['sl-change', this.boundHandleWarningInput],
                      ]) as (HTMLElement & { value?: string }) | undefined;
                    }}
                  >
                    <span slot="prefix" class="currency-prefix">
                      $
                    </span>
                  </sl-input>
                </div>
              </div>
            </div>
            {this.renderResetButton('conversationCostWarningUsd')}
          </div>
        </div>

        <div class="setting-row subsection-header-row">
          <div class="subsection-header-content">
            <div class="subsection-title-group">
              <span class="subsection-title">Model Pricing</span>
              <code class="setting-param">$ / 1M tokens</code>
            </div>
            <div class="subsection-actions">
              {updatedDate && (
                <sl-tooltip content={updatedTooltip} placement="bottom">
                  <span class="pricing-updated">Updated {updatedDate}</span>
                </sl-tooltip>
              )}
              <sl-button
                size="small"
                variant="default"
                loading={cloudPricingState.pricingLoading}
                onClick={() => this.handleRefreshRates()}
              >
                <sl-icon slot="prefix" name="arrow-clockwise"></sl-icon>
                Refresh
              </sl-button>
            </div>
          </div>
          <div class="reset-btn-slot reset-btn-spacer" aria-hidden="true"></div>
        </div>

        <div class="settings-grid">
          <div class="setting-row">
            <div class="pricing-card">
              {cloudPricingState.pricingError && (
                <div class="pricing-error" role="alert">
                  <sl-icon name="exclamation-circle" aria-hidden="true"></sl-icon>
                  <span>{cloudPricingState.pricingError}</span>
                </div>
              )}
              {displayRows.length > 0 ? (
                <div class="pricing-table">
                  <div class="pricing-table-header">
                    <span>Model</span>
                    <span class="numeric-col">Input</span>
                    <span class="numeric-col">Cached</span>
                    <span class="numeric-col">Output</span>
                    <span class="source-col">Source</span>
                  </div>
                  {displayRows.map(row => (
                    <div class="pricing-row" key={row.name}>
                      <span class="pricing-model-name">{row.name}</span>
                      <span class="numeric-col">{row.rate ? `$${row.rate.inputPerMillion}` : '—'}</span>
                      <span class="numeric-col">
                        {row.rate?.cachedInputPerMillion !== undefined ? `$${row.rate.cachedInputPerMillion}` : '—'}
                      </span>
                      <span class="numeric-col">{row.rate ? `$${row.rate.outputPerMillion}` : '—'}</span>
                      <span class="source-col">
                        <span class="source-badge">{row.rate?.source ?? 'missing'}</span>
                      </span>
                    </div>
                  ))}
                </div>
              ) : (
                <div class="empty-state">No cloud model rates loaded.</div>
              )}
            </div>
            <div class="reset-btn-slot reset-btn-spacer" aria-hidden="true"></div>
          </div>
        </div>
      </div>
    );
  }
}
