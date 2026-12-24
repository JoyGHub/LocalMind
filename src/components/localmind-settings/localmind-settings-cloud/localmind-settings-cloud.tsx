import { Component, h, Method, Prop, State } from '@stencil/core';
import { Alert } from '../../../services/alert.service';
import { cloudPricingService, cloudPricingState } from '../../../services/cloud-pricing.service';
import { settingsService, settingsState } from '../../../services/settings.service';
import type { CustomCloudModelRate, OllamaModel } from '../../../types/interfaces';
import { formatUsd, isCloudModelName, normalizeCloudModelKey } from '../../../utils/cloud-cost';

@Component({
  tag: 'localmind-settings-cloud',
  styleUrl: 'localmind-settings-cloud.css',
  shadow: true,
})
export class LocalMindSettingsCloud {
  @Prop() models: OllamaModel[] = [];

  @State() apiKeyDraft: string = '';
  @State() warningUsdDraft: string = '0';
  @State() showInlineCostDraft: boolean = true;
  @State() customModelName: string = '';
  @State() customInputRate: string = '';
  @State() customCachedRate: string = '';
  @State() customOutputRate: string = '';

  private apiKeyInputEl?: HTMLElement;
  private inlineCostSwitchEl?: HTMLElement;
  private warningInputEl?: HTMLElement;
  private customModelInputEl?: HTMLElement;
  private customInputRateEl?: HTMLElement;
  private customCachedRateEl?: HTMLElement;
  private customOutputRateEl?: HTMLElement;

  private boundHandleApiKeyInput: EventListener = event => {
    this.apiKeyDraft = (event.target as HTMLInputElement).value ?? '';
  };
  private boundHandleInlineCostChange: EventListener = event => {
    this.showInlineCostDraft = Boolean((event.target as HTMLInputElement).checked);
  };
  private boundHandleWarningInput: EventListener = event => {
    this.warningUsdDraft = (event.target as HTMLInputElement).value ?? '0';
  };
  private boundHandleCustomModelInput: EventListener = event => {
    this.customModelName = (event.target as HTMLInputElement).value ?? '';
  };
  private boundHandleCustomInputRate: EventListener = event => {
    this.customInputRate = (event.target as HTMLInputElement).value ?? '';
  };
  private boundHandleCustomCachedRate: EventListener = event => {
    this.customCachedRate = (event.target as HTMLInputElement).value ?? '';
  };
  private boundHandleCustomOutputRate: EventListener = event => {
    this.customOutputRate = (event.target as HTMLInputElement).value ?? '';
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
    this.apiKeyInputEl?.removeEventListener('sl-input', this.boundHandleApiKeyInput);
    this.inlineCostSwitchEl?.removeEventListener('sl-change', this.boundHandleInlineCostChange);
    this.warningInputEl?.removeEventListener('sl-input', this.boundHandleWarningInput);
    this.customModelInputEl?.removeEventListener('sl-input', this.boundHandleCustomModelInput);
    this.customInputRateEl?.removeEventListener('sl-input', this.boundHandleCustomInputRate);
    this.customCachedRateEl?.removeEventListener('sl-input', this.boundHandleCustomCachedRate);
    this.customOutputRateEl?.removeEventListener('sl-input', this.boundHandleCustomOutputRate);
  }

  componentWillLoad() {
    this.apiKeyDraft = settingsState.ollamaCloudApiKey || '';
    this.warningUsdDraft = String(settingsState.conversationCostWarningUsd ?? 0);
    this.showInlineCostDraft = settingsState.showInlineMessageCost !== false;

    if (this.apiKeyDraft.trim()) {
      void cloudPricingService.refreshBalance();
      void cloudPricingService.fetchUsage(cloudPricingState.usageRange);
    }
    const cloudModels = (this.models || []).filter(m => isCloudModelName(m.model, m)).map(m => m.model);
    if (Object.keys(cloudPricingState.pricingMap).length === 0) {
      void cloudPricingService.loadPricing({ models: cloudModels });
    }
  }

  @Method()
  async commitCurrentValues() {
    const apiKeyValue = (this.apiKeyInputEl as HTMLInputElement | undefined)?.value ?? this.apiKeyDraft;
    const warningValue = (this.warningInputEl as HTMLInputElement | undefined)?.value ?? this.warningUsdDraft;
    const inlineChecked =
      this.inlineCostSwitchEl !== undefined
        ? Boolean((this.inlineCostSwitchEl as HTMLInputElement).checked)
        : this.showInlineCostDraft;

    this.apiKeyDraft = apiKeyValue;
    this.warningUsdDraft = warningValue;
    this.showInlineCostDraft = inlineChecked;

    settingsService.updateSetting('ollamaCloudApiKey', apiKeyValue.trim());
    settingsService.updateSetting('showInlineMessageCost', inlineChecked);
    const parsedWarning = parseFloat(warningValue);
    settingsService.updateSetting('conversationCostWarningUsd', Number.isFinite(parsedWarning) && parsedWarning > 0 ? parsedWarning : 0);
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
    const cloudModels = (this.models || []).filter(m => isCloudModelName(m.model, m)).map(m => m.model);
    await cloudPricingService.loadPricing({ models: cloudModels, forceRefresh: true });
    if (cloudPricingState.pricingError) {
      Alert.error(cloudPricingState.pricingError);
    } else {
      Alert.success('Cloud pricing rates refreshed.');
    }
  }

  private handleSaveCustomOverride() {
    const rawName = (this.customModelInputEl as HTMLInputElement | undefined)?.value ?? this.customModelName;
    const rawInput = (this.customInputRateEl as HTMLInputElement | undefined)?.value ?? this.customInputRate;
    const rawCached = (this.customCachedRateEl as HTMLInputElement | undefined)?.value ?? this.customCachedRate;
    const rawOutput = (this.customOutputRateEl as HTMLInputElement | undefined)?.value ?? this.customOutputRate;

    const key = normalizeCloudModelKey(rawName);
    const input = parseFloat(rawInput);
    const output = parseFloat(rawOutput);
    const cachedTrimmed = rawCached.trim();
    const cached = cachedTrimmed ? parseFloat(cachedTrimmed) : undefined;

    if (!key || !Number.isFinite(input) || input < 0 || !Number.isFinite(output) || output < 0) {
      Alert.error('Enter a valid model name, input rate, and output rate.');
      return;
    }

    const nextOverride: CustomCloudModelRate = {
      inputPerMillion: input,
      outputPerMillion: output,
      ...(cached !== undefined && Number.isFinite(cached) && cached >= 0 ? { cachedInputPerMillion: cached } : {}),
    };

    settingsService.updateSetting('customCloudPricing', {
      ...(settingsState.customCloudPricing || {}),
      [key]: nextOverride,
    });
    settingsService.saveSettings();

    this.customModelName = '';
    this.customInputRate = '';
    this.customCachedRate = '';
    this.customOutputRate = '';
    Alert.success(`Saved custom pricing for ${key}.`);
  }

  private handleRemoveCustomOverride(key: string) {
    const copy = { ...(settingsState.customCloudPricing || {}) };
    delete copy[key];
    settingsService.updateSetting('customCloudPricing', copy);
    settingsService.saveSettings();
  }

  private renderBalanceSummary() {
    const balance = cloudPricingState.balance;
    if (!cloudPricingState.balanceConfigured || !balance) {
      return (
        <div class="setting-description">
          Connect an Ollama API key above to view live remaining credits and usage history.
        </div>
      );
    }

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
      <div class="balance-card">
        {hasIncludedAllowance && (() => {
          const pct = Math.max(0, Math.min(100, Math.round((includedUsd / allowanceUsd) * 100)));
          return (
            <div class="balance-section">
              <div class="balance-header">
                <span class="balance-label">Included Credits Remaining</span>
                <span class="balance-amount">
                  {formatUsd(includedUsd)} / {formatUsd(allowanceUsd)}
                </span>
              </div>
              <sl-progress-bar class="balance-progress" value={pct}></sl-progress-bar>
              <div class="balance-meta">
                <span>{pct}% remaining</span>
                {resetDate && <span>Resets {resetDate}</span>}
              </div>
            </div>
          );
        })()}

        {(session || weekly) && (
          <div class="balance-section">
            {session && (
              <div class="balance-row">
                <span class="balance-label">Session quota</span>
                <span>{Math.round(session.remaining_percent)}% remaining</span>
              </div>
            )}
            {weekly && (
              <div class="balance-row">
                <span class="balance-label">Weekly quota</span>
                <span>{Math.round(weekly.remaining_percent)}% remaining</span>
              </div>
            )}
          </div>
        )}

        {hasPurchasedBalance && (
          <div class={{ 'balance-section': true, 'balance-section--divided': hasIncludedAllowance || Boolean(session || weekly) }}>
            <div class="balance-header">
              <span class="balance-label">Purchased Credits Remaining</span>
              <span class="balance-amount">{formatUsd(purchasedUsd)}</span>
            </div>
            <div class="balance-meta">
              <span>Unexpired credit balance remaining (used after included plan credits).</span>
            </div>
          </div>
        )}

        {!hasIncludedAllowance && !session && !weekly && !hasPurchasedBalance && (
          <div class="balance-row">
            <span class="balance-label">Credits Remaining</span>
            <span class="balance-amount">{formatUsd(totalRemainingUsd)}</span>
          </div>
        )}
      </div>
    );
  }

  render() {
    const usage = cloudPricingState.usage;
    const customOverrides = settingsState.customCloudPricing || {};
    const cloudModels = (this.models || []).filter(m => isCloudModelName(m.model, m));

    const pricingEntries = Object.values(cloudPricingState.pricingMap).sort((a, b) => a.model.localeCompare(b.model));
    const displayRows = cloudModels.length > 0
      ? cloudModels.map(m => ({
          name: m.model,
          rate: cloudPricingService.resolvePricingForModel(m.model),
        }))
      : pricingEntries.map(entry => ({ name: entry.model, rate: entry }));

    return (
      <div class="settings-section">
        <div class="settings-header">Ollama Cloud &amp; Pricing</div>
        <div class="settings-description">
          Track per-message cloud costs, conversation totals, and live account credits.
        </div>

        <div class="setting-card">
          <div class="setting-info">
            <div class="setting-title">Account Connection</div>
            <div class="setting-description">
              Per-message and conversation costs work automatically without a key. Add an API key from ollama.com/settings/keys to fetch live remaining credits and usage history.
            </div>
          </div>
          <div class="input-row">
            <sl-input
              filled
              type="password"
              password-toggle
              label="Ollama API Key"
              placeholder="Optional (stored locally in your browser)"
              value={this.apiKeyDraft}
              ref={(el: HTMLElement | undefined) => {
                this.apiKeyInputEl = this.bindElementEvent(this.apiKeyInputEl, el, 'sl-input', this.boundHandleApiKeyInput);
              }}
            ></sl-input>
            <sl-button variant="default" loading={cloudPricingState.balanceLoading} onClick={() => this.handleTestConnection()}>
              Test &amp; Refresh
            </sl-button>
          </div>
          {cloudPricingState.balanceError && <div class="error-banner">{cloudPricingState.balanceError}</div>}
          {this.renderBalanceSummary()}
        </div>

        {cloudPricingState.balanceConfigured && (
          <div class="setting-card">
            <div class="card-header-row">
              <div class="setting-info">
                <div class="setting-title">Account Usage</div>
                <div class="setting-description">Spend and token volume reported by Ollama Cloud.</div>
              </div>
              <div class="range-buttons">
                {(['24h', '7d', '30d'] as const).map(range => (
                  <sl-button
                    size="small"
                    variant={cloudPricingState.usageRange === range ? 'primary' : 'default'}
                    onClick={() => void cloudPricingService.fetchUsage(range)}
                  >
                    {range}
                  </sl-button>
                ))}
              </div>
            </div>
            {cloudPricingState.usageLoading && <div class="setting-description">Loading usage...</div>}
            {cloudPricingState.usageError && <div class="error-banner">{cloudPricingState.usageError}</div>}
            {usage && !cloudPricingState.usageLoading && (
              <div class="usage-grid">
                <div class="usage-stat">
                  <span class="usage-stat-label">Spend</span>
                  <span class="usage-stat-value">{formatUsd(usage.totals.usage_usd)}</span>
                </div>
                <div class="usage-stat">
                  <span class="usage-stat-label">Requests</span>
                  <span class="usage-stat-value">{usage.totals.request_count.toLocaleString('en-US')}</span>
                </div>
                <div class="usage-stat">
                  <span class="usage-stat-label">Input Tokens</span>
                  <span class="usage-stat-value">{usage.totals.input_tokens.toLocaleString('en-US')}</span>
                </div>
                <div class="usage-stat">
                  <span class="usage-stat-label">Cached Tokens</span>
                  <span class="usage-stat-value">{usage.totals.cached_input_tokens.toLocaleString('en-US')}</span>
                </div>
                <div class="usage-stat">
                  <span class="usage-stat-label">Output Tokens</span>
                  <span class="usage-stat-value">{usage.totals.output_tokens.toLocaleString('en-US')}</span>
                </div>
              </div>
            )}
          </div>
        )}

        <div class="setting-card">
          <div class="setting-info">
            <div class="setting-title">Display &amp; Alerts</div>
            <div class="setting-description">Control inline message cost labels and conversation spend warnings.</div>
          </div>
          <sl-switch
            checked={this.showInlineCostDraft}
            ref={(el: HTMLElement | undefined) => {
              this.inlineCostSwitchEl = this.bindElementEvent(this.inlineCostSwitchEl, el, 'sl-change', this.boundHandleInlineCostChange);
            }}
          >
            Show inline cost next to model name on cloud messages
          </sl-switch>
          <div class="alert-row">
            <sl-input
              filled
              type="number"
              min="0"
              step="0.1"
              label="Conversation cost warning (USD)"
              help-text="Set to 0 to disable. Highlights the cost pill when a chat exceeds this amount."
              value={this.warningUsdDraft}
              ref={(el: HTMLElement | undefined) => {
                this.warningInputEl = this.bindElementEvent(this.warningInputEl, el, 'sl-input', this.boundHandleWarningInput);
              }}
            ></sl-input>
          </div>
        </div>

        <div class="list-card">
          <div class="list-card-header">
            <div class="setting-info">
              <div class="setting-title">Model Pricing ($ / 1M tokens)</div>
              <div class="setting-description">
                {cloudPricingState.pricingFetchedAt
                  ? `Updated ${new Date(cloudPricingState.pricingFetchedAt).toLocaleString()} (${cloudPricingState.pricingSources.join(', ') || 'cache'})`
                  : 'Using bundled fallback rates'}
              </div>
            </div>
            <sl-button size="small" loading={cloudPricingState.pricingLoading} onClick={() => this.handleRefreshRates()}>
              <sl-icon slot="prefix" name="arrow-clockwise"></sl-icon>
              Refresh Rates
            </sl-button>
          </div>

          {displayRows.length > 0 ? (
            <div class="pricing-table">
              <div class="pricing-table-header">
                <span>Model</span>
                <span>Input</span>
                <span>Cached</span>
                <span>Output</span>
                <span class="source-column">Source</span>
              </div>
              {displayRows.map(row => (
                <div class="pricing-row">
                  <span class="pricing-model-name">{row.name}</span>
                  <span>{row.rate ? `$${row.rate.inputPerMillion}` : '—'}</span>
                  <span>{row.rate?.cachedInputPerMillion !== undefined ? `$${row.rate.cachedInputPerMillion}` : '—'}</span>
                  <span>{row.rate ? `$${row.rate.outputPerMillion}` : '—'}</span>
                  <span class="source-column">
                    <span class="source-badge">{row.rate?.source ?? 'missing'}</span>
                  </span>
                </div>
              ))}
            </div>
          ) : (
            <div class="empty-state">No cloud model rates loaded yet.</div>
          )}

          <div class="override-form">
            <div class="setting-title override-title">Custom Rate Override</div>
            <div class="override-grid">
              <sl-input
                filled
                size="small"
                placeholder="Model (e.g. beam)"
                value={this.customModelName}
                ref={(el: HTMLElement | undefined) => {
                  this.customModelInputEl = this.bindElementEvent(this.customModelInputEl, el, 'sl-input', this.boundHandleCustomModelInput);
                }}
              ></sl-input>
              <sl-input
                filled
                size="small"
                type="number"
                step="0.001"
                placeholder="Input $/1M"
                value={this.customInputRate}
                ref={(el: HTMLElement | undefined) => {
                  this.customInputRateEl = this.bindElementEvent(this.customInputRateEl, el, 'sl-input', this.boundHandleCustomInputRate);
                }}
              ></sl-input>
              <sl-input
                filled
                size="small"
                type="number"
                step="0.001"
                placeholder="Cached $/1M"
                value={this.customCachedRate}
                ref={(el: HTMLElement | undefined) => {
                  this.customCachedRateEl = this.bindElementEvent(this.customCachedRateEl, el, 'sl-input', this.boundHandleCustomCachedRate);
                }}
              ></sl-input>
              <sl-input
                filled
                size="small"
                type="number"
                step="0.001"
                placeholder="Output $/1M"
                value={this.customOutputRate}
                ref={(el: HTMLElement | undefined) => {
                  this.customOutputRateEl = this.bindElementEvent(this.customOutputRateEl, el, 'sl-input', this.boundHandleCustomOutputRate);
                }}
              ></sl-input>
              <sl-button size="small" variant="primary" onClick={() => this.handleSaveCustomOverride()}>
                Save
              </sl-button>
            </div>
            {Object.keys(customOverrides).length > 0 && (
              <div class="override-list">
                {Object.entries(customOverrides).map(([key, val]) => (
                  <div class="override-chip">
                    <span>
                      {key}: ${val.inputPerMillion} / {val.cachedInputPerMillion !== undefined ? `$${val.cachedInputPerMillion}` : '—'} / ${val.outputPerMillion}
                    </span>
                    <sl-icon-button name="x" label={`Remove ${key}`} onClick={() => this.handleRemoveCustomOverride(key)}></sl-icon-button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    );
  }
}
