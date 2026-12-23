import { Component, h, Prop, Host, Event, EventEmitter } from '@stencil/core';
import { cloudPricingState } from '../../services/cloud-pricing.service';
import { formatUsd } from '../../utils/cloud-cost';

@Component({
  tag: 'localmind-ollama-status',
  styleUrl: 'localmind-ollama-status.css',
  shadow: true,
  assetsDirs: ['assets'],
})
export class LocalMindOllamaStatus {
  @Prop() ollamaRunning!: boolean;
  @Prop() collapsed: boolean = false;

  @Event({ bubbles: true, composed: true }) ollamaStatusClickEvent!: EventEmitter<void>;

  private handleOpen() {
    this.ollamaStatusClickEvent.emit();
  }

  private handleKeyDown(event: KeyboardEvent) {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      this.handleOpen();
    }
  }

  private renderCreditsBar() {
    const balance = cloudPricingState.balance;
    if (!cloudPricingState.balanceConfigured || !balance) return null;

    const includedUsd = balance.included?.balance_usd;
    const allowanceUsd = balance.included?.allowance_usd;
    const purchasedUsd = balance.purchased?.balance_usd ?? 0;

    if (includedUsd !== undefined && allowanceUsd !== undefined && allowanceUsd > 0) {
      const pct = Math.max(0, Math.min(100, Math.round((includedUsd / allowanceUsd) * 100)));
      const severity = pct < 10 ? 'danger' : pct < 30 ? 'warning' : 'normal';
      return (
        <div class="credits-bar" title={`Ollama Cloud credits remaining: ${formatUsd(includedUsd)} of ${formatUsd(allowanceUsd)}`}>
          <div class="credits-row">
            <span class="credits-label">Cloud Credits</span>
            <span class={`credits-value ${severity}`}>
              {formatUsd(includedUsd)} / {formatUsd(allowanceUsd)}
              {purchasedUsd > 0 ? ` (+${formatUsd(purchasedUsd)})` : ''}
            </span>
          </div>
          <div class="credits-track">
            <div class={`credits-fill ${severity}`} style={{ width: `${pct}%` }}></div>
          </div>
        </div>
      );
    }

    const sessionPct = balance.included?.session?.remaining_percent;
    const weeklyPct = balance.included?.weekly?.remaining_percent;
    if (sessionPct !== undefined || weeklyPct !== undefined) {
      return (
        <div class="credits-bar">
          <div class="credits-row">
            <span class="credits-label">Cloud Quota</span>
            <span class="credits-value normal">
              {sessionPct !== undefined ? `Session ${Math.round(sessionPct)}%` : ''}
              {sessionPct !== undefined && weeklyPct !== undefined ? ' · ' : ''}
              {weeklyPct !== undefined ? `Weekly ${Math.round(weeklyPct)}%` : ''}
            </span>
          </div>
        </div>
      );
    }

    return null;
  }

  render() {
    const statusLabel = this.ollamaRunning ? 'Connected' : 'Disconnected';
    const cardTitle = this.ollamaRunning
      ? 'Ollama: Connected — Click to view status and details'
      : 'Ollama: Disconnected — Click for setup and diagnostics';

    return (
      <Host>
        <div
          class={{ 'status-card': true, collapsed: this.collapsed }}
          role="button"
          tabindex="0"
          title={cardTitle}
          aria-label={`Ollama status: ${statusLabel}. Open details modal`}
          onClick={() => this.handleOpen()}
          onKeyDown={event => this.handleKeyDown(event)}
        >
          <div class="status-top">
            <div class="status-left">
              <div class="pulse-container">
                <span class={`pulse-ring ${this.ollamaRunning ? 'connected' : 'disconnected'}`}></span>
                <span class={`pulse-dot ${this.ollamaRunning ? 'connected' : 'disconnected'}`}></span>
              </div>

              <div class="status-text">
                <div class="primary-text">
                  <span class="label">Ollama:</span>
                  <span class={`status ${this.ollamaRunning ? 'connected' : 'disconnected'}`}>{statusLabel}</span>
                </div>
                <div class="sub-text">127.0.0.1:11434</div>
              </div>
            </div>

            <sl-icon class="chevron" name="chevron-right"></sl-icon>
          </div>
          {!this.collapsed && this.renderCreditsBar()}
        </div>
      </Host>
    );
  }
}
