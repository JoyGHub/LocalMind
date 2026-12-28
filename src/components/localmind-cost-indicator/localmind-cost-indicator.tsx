import { Component, Event, EventEmitter, h, Prop, State } from '@stencil/core';
import { cloudPricingService, cloudPricingState } from '../../services/cloud-pricing.service';
import { settingsState } from '../../services/settings.service';
import { buildDeferredToolsCatalog, getActiveOllamaToolsSchema, getOllamaToolsSchema } from '../../services/tools';
import type { Message, OllamaModel, ProjectSource } from '../../types/interfaces';
import {
  calculateConversationCostSummary,
  estimateNextInputCost,
  formatUsd,
  isCloudModelName,
} from '../../utils/cloud-cost';
import { calculateContextUsage } from '../../utils/context-window';
import { hasFileAnalysisTools } from '../../utils/conversation-files';
import { buildChatSystemPrompt, getExpandedToolNamesFromMessages } from '../../utils/system-prompt';

@Component({
  tag: 'localmind-cost-indicator',
  styleUrl: 'localmind-cost-indicator.css',
  shadow: true,
})
export class LocalMindCostIndicator {
  @Prop() messages: Message[] = [];
  @Prop() selectedModel?: OllamaModel;
  @Prop() contextWindow?: number | null = 32768;
  @Prop() draftText: string = '';
  @Prop() attachedFiles: File[] = [];
  @Prop() projectSources: ProjectSource[] = [];

  @State() isDropdownOpen: boolean = false;

  @Event({ bubbles: true, composed: true }) openCloudSettingsRequested!: EventEmitter<void>;

  private dropdownEl?: HTMLElement & { hide?: () => void };
  private boundHandleDropdownShow = (event: Event) => {
    if (event.target === this.dropdownEl) this.isDropdownOpen = true;
  };
  private boundHandleDropdownHide = (event: Event) => {
    if (event.target === this.dropdownEl) this.isDropdownOpen = false;
  };

  disconnectedCallback() {
    this.dropdownEl?.removeEventListener('sl-show', this.boundHandleDropdownShow);
    this.dropdownEl?.removeEventListener('sl-hide', this.boundHandleDropdownHide);
  }

  private setDropdownElement(el: (HTMLElement & { hide?: () => void }) | undefined) {
    if (this.dropdownEl === el) return;

    this.dropdownEl?.removeEventListener('sl-show', this.boundHandleDropdownShow);
    this.dropdownEl?.removeEventListener('sl-hide', this.boundHandleDropdownHide);
    this.dropdownEl = el;
    this.dropdownEl?.addEventListener('sl-show', this.boundHandleDropdownShow);
    this.dropdownEl?.addEventListener('sl-hide', this.boundHandleDropdownHide);
  }

  private formatPillUsd(amount?: number): string {
    if (amount === undefined || !Number.isFinite(amount)) return '—';
    const rounded = Math.abs(Math.round(amount * 10) / 10);
    const sign = amount < 0 && rounded > 0 ? '-' : '';
    return `${sign}${rounded.toFixed(1)}`;
  }

  private handleOpenCloudSettings = () => {
    this.dropdownEl?.hide?.();
    this.openCloudSettingsRequested.emit();
  };

  render() {
    // Access reactive pricingMap so this re-renders when rates finish loading.
    void cloudPricingState.pricingMap;

    const summary = calculateConversationCostSummary(this.messages);
    const activeIsCloud = isCloudModelName(this.selectedModel?.model, this.selectedModel);
    if (summary.cloudResponseCount === 0 && !activeIsCloud) {
      return null;
    }

    const activePricing = activeIsCloud && this.selectedModel
      ? cloudPricingService.resolvePricingForModel(this.selectedModel.model)
      : null;

    let nextInputEst: { coldUsd: number; cachedUsd: number } | null = null;
    if (activePricing) {
      const hasTools = Boolean(this.selectedModel?.capabilities?.includes('tools'));
      const expandedToolNames = hasTools ? getExpandedToolNamesFromMessages(this.messages) : [];
      const activeToolSchemas = hasTools
        ? getActiveOllamaToolsSchema({ isCloudModel: activeIsCloud, expandedToolNames })
        : [];
      const enabledToolSchemas = hasTools ? getOllamaToolsSchema({ isCloudModel: activeIsCloud }) : [];
      const deferredToolsCatalog = hasTools ? buildDeferredToolsCatalog({ isCloudModel: activeIsCloud }) : '';
      const systemPromptText = buildChatSystemPrompt({
        hasTools,
        isCloudModel: activeIsCloud,
        customInstructions: settingsState.instructions,
        readMemories: settingsState.readMemories,
        saveMemories: settingsState.saveMemories,
        blockLocalToolsOnCloud: settingsState.blockLocalToolsOnCloud,
        defaultUnitSystem: settingsState.defaultUnitSystem,
        deferredToolsCatalog,
        printingEnabled: settingsState.printingEnabled,
      });
      const ctx = calculateContextUsage({
        messages: this.messages,
        selectedModel: this.selectedModel,
        contextWindow: this.contextWindow,
        draftText: this.draftText,
        attachedFiles: this.attachedFiles,
        projectSources: this.projectSources,
        customInstructions: settingsState.instructions,
        systemPromptText,
        toolSchemas: activeToolSchemas,
        hasFileTools: hasTools && hasFileAnalysisTools(enabledToolSchemas),
      });
      nextInputEst = estimateNextInputCost(ctx.usedTokens + ctx.draftEstimateTokens, activePricing);
    }

    const warningThreshold = settingsState.conversationCostWarningUsd || 0;
    const isOverWarning = warningThreshold > 0 && summary.totalUsd >= warningThreshold;
    const pillLabel = this.formatPillUsd(summary.totalUsd);

    const balance = cloudPricingState.balance;
    const includedUsd = balance?.included?.balance_usd;
    const allowanceUsd = balance?.included?.allowance_usd;

    return (
      <sl-dropdown
        class="cost-dropdown"
        placement="top-end"
        hoist
        ref={(el: any) => this.setDropdownElement(el)}
      >
        <sl-tooltip slot="trigger" content="Conversation Cloud Cost" placement="top" disabled={this.isDropdownOpen}>
          <button
            type="button"
            class={{
              'cost-pill': true,
              'is-warning': isOverWarning,
            }}
            aria-label={`Conversation cloud cost: ${pillLabel === '—' ? pillLabel : `$${pillLabel}`}`}
          >
            <sl-icon name="currency-dollar" aria-hidden="true"></sl-icon>
            <span class="cost-label">{pillLabel}</span>
          </button>
        </sl-tooltip>

        <div class="cost-popover" role="dialog" aria-label="Conversation cost details">
          <div class="popover-header">
            <span class="popover-title">Cloud Cost</span>
            <span class={{ 'popover-total': true, 'is-warning': isOverWarning }}>
              {summary.hasEstimatedEntries ? '≈' : ''}
              {formatUsd(summary.totalUsd)}
            </span>
          </div>

          <div class="stats-section">
            <div class="stats-row">
              <span>Cloud responses</span>
              <span>{summary.cloudResponseCount}</span>
            </div>
            <div class="stats-row">
              <span>Uncached input</span>
              <span>{summary.totalUncachedInputTokens.toLocaleString('en-US')} tok</span>
            </div>
            <div class="stats-row">
              <span>Cached input</span>
              <span>{summary.totalCachedInputTokens.toLocaleString('en-US')} tok</span>
            </div>
            <div class="stats-row">
              <span>Output</span>
              <span>{summary.totalOutputTokens.toLocaleString('en-US')} tok</span>
            </div>
            {summary.totalCacheSavingsUsd > 0 && (
              <div class="stats-row savings-row">
                <span>Saved via cache</span>
                <span>-{formatUsd(summary.totalCacheSavingsUsd)}</span>
              </div>
            )}
          </div>

          {summary.byModel.length > 0 && [
            <div class="divider"></div>,
            <div class="section-label">By Model</div>,
            <div class="stats-section">
              {summary.byModel.map(item => (
                <div class="stats-row">
                  <span class="model-name" title={item.model}>
                    {item.model} ({item.responses})
                  </span>
                  <span>{formatUsd(item.totalUsd)}</span>
                </div>
              ))}
            </div>,
          ]}

          {nextInputEst && [
            <div class="divider"></div>,
            <div class="section-label">Next Turn Input Estimate</div>,
            <div class="stats-section">
              <div class="stats-row">
                <span>Cached → Cold</span>
                <span>
                  {formatUsd(nextInputEst.cachedUsd)} – {formatUsd(nextInputEst.coldUsd)}
                </span>
              </div>
            </div>,
          ]}

          {includedUsd !== undefined && allowanceUsd !== undefined && [
            <div class="divider"></div>,
            <div class="stats-row balance-row">
              <span>Credits left</span>
              <span>
                {formatUsd(includedUsd)} / {formatUsd(allowanceUsd)}
              </span>
            </div>,
          ]}

          {isOverWarning && (
            <div class="warning-banner">
              <sl-icon name="exclamation-triangle-fill"></sl-icon>
              <span>Conversation exceeded your {formatUsd(warningThreshold)} alert threshold.</span>
            </div>
          )}

          <div class="divider"></div>
          <div class="popover-footer">
            <button type="button" class="link-btn" onClick={this.handleOpenCloudSettings}>
              <sl-icon name="gear"></sl-icon>
              {cloudPricingState.balanceConfigured ? 'Manage Cloud & Credits' : 'Connect API key for live balance'}
            </button>
          </div>
        </div>
      </sl-dropdown>
    );
  }
}
