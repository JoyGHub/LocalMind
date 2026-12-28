import { Component, Event, EventEmitter, h, Prop, State } from '@stencil/core';
import { settingsState } from '../../services/settings.service';
import { buildDeferredToolsCatalog, getActiveOllamaToolsSchema, getOllamaToolsSchema } from '../../services/tools';
import type { Message, OllamaModel, ProjectSource } from '../../types/interfaces';
import { isCloudModelName } from '../../utils/cloud-cost';
import { planCompactionSplit } from '../../utils/compaction';
import { calculateContextUsage, formatCompactTokens } from '../../utils/context-window';
import { hasFileAnalysisTools } from '../../utils/conversation-files';
import { buildChatSystemPrompt, getExpandedToolNamesFromMessages } from '../../utils/system-prompt';

const RING_RADIUS = 6.5;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

@Component({
  tag: 'localmind-context-indicator',
  styleUrl: 'localmind-context-indicator.css',
  shadow: true,
})
export class LocalMindContextIndicator {
  @Prop() messages: Message[] = [];
  @Prop() selectedModel?: OllamaModel;
  @Prop() contextWindow?: number | null = 32768;
  @Prop() draftText: string = '';
  @Prop() attachedFiles: File[] = [];
  @Prop() projectSources: ProjectSource[] = [];
  @Prop() isBusy: boolean = false;
  @Prop() isCompacting: boolean = false;

  @State() isDropdownOpen: boolean = false;

  @Event({ bubbles: true, composed: true }) newChatRequested!: EventEmitter<void>;
  @Event({ bubbles: true, composed: true }) openModelSettingsRequested!: EventEmitter<void>;
  @Event({ bubbles: true, composed: true }) compactConversationRequested!: EventEmitter<void>;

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

  private handleNewChatClick = () => {
    this.dropdownEl?.hide?.();
    this.newChatRequested.emit();
  };

  private handleOpenSettingsClick = () => {
    this.dropdownEl?.hide?.();
    this.openModelSettingsRequested.emit();
  };

  private handleCompactClick = () => {
    if (this.isBusy || this.isCompacting) return;
    this.dropdownEl?.hide?.();
    this.compactConversationRequested.emit();
  };

  render() {
    const hasTools = Boolean(this.selectedModel?.capabilities?.includes('tools'));
    const isCloudModel = isCloudModelName(this.selectedModel?.model, this.selectedModel);
    const expandedToolNames = hasTools ? getExpandedToolNamesFromMessages(this.messages) : [];
    const activeToolSchemas = hasTools
      ? getActiveOllamaToolsSchema({ isCloudModel, expandedToolNames })
      : [];
    const enabledToolSchemas = hasTools ? getOllamaToolsSchema({ isCloudModel }) : [];
    const deferredToolsCatalog = hasTools ? buildDeferredToolsCatalog({ isCloudModel }) : '';
    const systemPromptText = buildChatSystemPrompt({
      hasTools,
      isCloudModel,
      customInstructions: settingsState.instructions,
      readMemories: settingsState.readMemories,
      saveMemories: settingsState.saveMemories,
      blockLocalToolsOnCloud: settingsState.blockLocalToolsOnCloud,
      defaultUnitSystem: settingsState.defaultUnitSystem,
      deferredToolsCatalog,
      printingEnabled: settingsState.printingEnabled,
    });

    const summary = calculateContextUsage({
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

    const dashOffset = RING_CIRCUMFERENCE * (1 - summary.clampedPercent / 100);
    const approxPrefix = summary.isEstimated && !summary.isEmpty ? '~' : '';
    const pillPercentLabel = `${summary.percent}%`;
    const usedFormatted = `${approxPrefix}${formatCompactTokens(summary.usedTokens)}`;
    const limitFormatted = formatCompactTokens(summary.limitTokens);
    const configuredFormatted = formatCompactTokens(summary.configuredLimit);
    const remainingFormatted = formatCompactTokens(summary.remainingTokens);
    const showWarningBanner = summary.severity === 'high' || summary.severity === 'danger';
    const compactionPlan = planCompactionSplit(this.messages, summary.limitTokens, { trigger: 'manual' });
    const compactDisabled = this.isBusy || this.isCompacting || !compactionPlan.canCompact;
    const compactLabel = this.isCompacting ? 'Compacting...' : 'Compact conversation';

    const ariaLabel = `Context window usage: ${summary.percent} percent (${usedFormatted} of ${limitFormatted} tokens)`;

    return (
      <sl-dropdown
        class="context-dropdown"
        placement="top-end"
        hoist
        ref={(el: any) => this.setDropdownElement(el)}
      >
        <sl-tooltip slot="trigger" content="Context Window" placement="top" disabled={this.isDropdownOpen}>
          <button
            type="button"
            class={{
              'context-pill': true,
              [`severity-${summary.severity}`]: true,
              'is-empty': summary.isEmpty,
            }}
            aria-label={ariaLabel}
          >
            <svg class="context-ring" viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
              <circle class="ring-track" cx="8" cy="8" r={RING_RADIUS} fill="none" stroke-width="2" />
              <circle
                class="ring-fill"
                cx="8"
                cy="8"
                r={RING_RADIUS}
                fill="none"
                stroke-width="2"
                stroke-linecap="round"
                stroke-dasharray={`${RING_CIRCUMFERENCE}`}
                stroke-dashoffset={`${dashOffset}`}
              />
            </svg>
            <span class="context-percent">{pillPercentLabel}</span>
          </button>
        </sl-tooltip>

        <div class="context-popover" role="dialog" aria-label="Context window details">
          <div class="popover-header">
            <span class="popover-title">Context Window</span>
            <span class={{ 'popover-percent-badge': true, [`severity-${summary.severity}`]: true }}>
              {pillPercentLabel}
            </span>
          </div>

          <div class="progress-track" aria-hidden="true">
            <div
              class={{ 'progress-fill': true, [`severity-${summary.severity}`]: true }}
              style={{ width: `${summary.clampedPercent}%` }}
            ></div>
            {summary.draftPercent > 0 && (
              <div
                class="progress-draft"
                style={{ width: `${summary.draftPercent}%` }}
              ></div>
            )}
          </div>

          <div class="usage-summary-row">
            <span class="usage-tokens">
              {usedFormatted} / {limitFormatted} tokens
            </span>
            <span class={{ 'usage-remaining': true, 'is-over': summary.isTruncatedRisk }}>
              {summary.overflowTokens > 0
                ? `${formatCompactTokens(summary.overflowTokens)} over limit`
                : `${remainingFormatted} remaining`}
            </span>
          </div>

          {summary.draftEstimateTokens > 0 && (
            <div class="draft-preview-row">
              <span>Current draft &amp; attachments</span>
              <span class="draft-preview-value">+~{formatCompactTokens(summary.draftEstimateTokens)}</span>
            </div>
          )}

          <div class="popover-divider"></div>

          <div class="detail-section">
            <div class="detail-row">
              <span>Active model</span>
              <span class="detail-value">{this.selectedModel?.model || 'None selected'}</span>
            </div>
            <div class="detail-row">
              <span>Configured limit</span>
              <span class="detail-value">
                {summary.isCappedByModel
                  ? `${configuredFormatted} (capped at ${limitFormatted} by model)`
                  : summary.modelMaxContext
                    ? `${configuredFormatted} (Model max: ${formatCompactTokens(summary.modelMaxContext)})`
                    : configuredFormatted}
              </span>
            </div>
            <div class="detail-row">
              <span>Source</span>
              <span class="detail-value">{summary.sourceLabel}</span>
            </div>
            {summary.isCompacted && (
              <div class="detail-row">
                <span>Compacted</span>
                <span class="detail-value">
                  {summary.compactedMessageCount} msg{summary.compactedMessageCount === 1 ? '' : 's'} summarized
                </span>
              </div>
            )}
          </div>

          <div class="popover-divider"></div>

          <div class="breakdown-section">
            <div class="breakdown-heading">Estimated breakdown</div>
            <div class="detail-row">
              <span>System &amp; tools</span>
              <span class="detail-value">~{formatCompactTokens(summary.baselineEstimateTokens)}</span>
            </div>
            {summary.projectSourcesEstimateTokens > 0 && (
              <div class="detail-row">
                <span>Project sources (turn 1)</span>
                <span class="detail-value">~{formatCompactTokens(summary.projectSourcesEstimateTokens)}</span>
              </div>
            )}
            {!summary.isEmpty && (
              <div class="detail-row">
                <span>Chat &amp; files</span>
                <span class="detail-value">~{formatCompactTokens(summary.chatEstimateTokens)}</span>
              </div>
            )}
          </div>

          {showWarningBanner && (
            <div class={{ 'warning-banner': true, [`severity-${summary.severity}`]: true }}>
              <div class="warning-header">
                <sl-icon name="exclamation-triangle-fill" aria-hidden="true"></sl-icon>
                <span>
                  {summary.severity === 'danger'
                    ? `Context limit reached (${summary.percent}%)`
                    : `Approaching context limit (${summary.percent}%)`}
                </span>
              </div>
              <p class="warning-text">
                {summary.severity === 'danger'
                  ? 'Older messages are being trimmed by Ollama so new messages can fit.'
                  : 'Older messages will soon be trimmed so new messages can fit.'}
              </p>
              <div class="warning-actions">
                <sl-button
                  class="compact-action-btn"
                  size="small"
                  variant="primary"
                  disabled={compactDisabled}
                  loading={this.isCompacting}
                  onClick={this.handleCompactClick}
                >
                  <sl-icon slot="prefix" name="arrows-collapse"></sl-icon>
                  {compactLabel}
                </sl-button>
                <sl-button size="small" variant="default" onClick={this.handleNewChatClick}>
                  <sl-icon slot="prefix" name="plus-lg"></sl-icon>
                  New chat
                </sl-button>
                <sl-button size="small" variant="default" onClick={this.handleOpenSettingsClick}>
                  Adjust in Settings
                </sl-button>
              </div>
            </div>
          )}

          {!showWarningBanner && (
            <div class="compact-action-row">
              <sl-button
                class="compact-action-btn"
                size="small"
                variant="default"
                disabled={compactDisabled}
                loading={this.isCompacting}
                title={compactionPlan.canCompact ? 'Summarize older messages to free context space' : compactionPlan.reason}
                onClick={this.handleCompactClick}
              >
                <sl-icon slot="prefix" name="arrows-collapse"></sl-icon>
                {compactLabel}
              </sl-button>
            </div>
          )}

          <p class="popover-explanation">
            Context is the model's working memory for this chat. Switching chats resets to that chat's own usage.
          </p>
        </div>
      </sl-dropdown>
    );
  }
}
