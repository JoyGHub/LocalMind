import { Component, Event, EventEmitter, h, Prop, State } from '@stencil/core';
import { MarkdownService } from '../../../services/markdown.service';
import type { Message } from '../../../types/interfaces';
import { formatUsd } from '../../../utils/cloud-cost';
import { formatCompactTokens } from '../../../utils/context-window';

@Component({
  tag: 'localmind-compaction-divider',
  styleUrl: 'localmind-compaction-divider.css',
  shadow: true,
})
export class LocalMindCompactionDivider {
  @Prop() message!: Message;
  @Prop() disabled: boolean = false;

  @State() expanded: boolean = false;

  @Event({ bubbles: true, composed: true }) undoCompactionRequested!: EventEmitter<string>;

  private toggleExpanded = () => {
    this.expanded = !this.expanded;
  };

  private handleUndoClick = () => {
    if (!this.message?.id || this.disabled) return;
    this.undoCompactionRequested.emit(this.message.id);
  };

  render() {
    const meta = this.message?.compaction;
    if (!this.message || !meta) return null;

    const triggerLabel = meta.trigger === 'auto' ? 'Auto-compacted' : 'Conversation compacted';
    const messageCountLabel = `${meta.compactedMessageCount} message${meta.compactedMessageCount === 1 ? '' : 's'} summarized`;
    const savedPercent =
      meta.originalTokens > 0 ? Math.max(0, Math.round(((meta.originalTokens - meta.summaryTokens) / meta.originalTokens) * 100)) : 0;

    return (
      <div class="compaction-divider" role="region" aria-label={triggerLabel}>
        <div class="divider-row">
          <div class="divider-line" aria-hidden="true"></div>
          <button
            type="button"
            class={{ 'divider-pill': true, expanded: this.expanded }}
            aria-expanded={this.expanded ? 'true' : 'false'}
            onClick={this.toggleExpanded}
          >
            <sl-icon name="arrows-collapse" aria-hidden="true"></sl-icon>
            <span class="pill-title">{triggerLabel}</span>
            <span class="pill-sep" aria-hidden="true">·</span>
            <span class="pill-count">{messageCountLabel}</span>
            <sl-icon class="pill-chevron" name={this.expanded ? 'chevron-up' : 'chevron-down'} aria-hidden="true"></sl-icon>
          </button>
          <div class="divider-line" aria-hidden="true"></div>
        </div>

        {this.expanded && (
          <div class="summary-card">
            <link rel="stylesheet" href="/assets/katex/katex.min.css" />
            <div class="summary-header">
              <div class="summary-meta">
                <span class="meta-badge">{meta.trigger === 'auto' ? 'Auto' : 'Manual'}</span>
                <span class="meta-item" title="Summarization model">
                  {meta.model}
                </span>
                <span class="meta-item meta-tokens">
                  ~{formatCompactTokens(meta.originalTokens)} → ~{formatCompactTokens(meta.summaryTokens)} tokens
                  {savedPercent > 0 ? ` (−${savedPercent}%)` : ''}
                </span>
                {meta.cost && (
                  <span class="meta-item meta-cost" title="Compaction API cost">
                    {meta.cost.isEstimated ? '≈' : ''}
                    {formatUsd(meta.cost.totalUsd)}
                  </span>
                )}
              </div>
              <sl-button
                class="undo-btn"
                size="small"
                variant="default"
                disabled={this.disabled}
                onClick={this.handleUndoClick}
              >
                <sl-icon slot="prefix" name="arrow-counterclockwise" aria-hidden="true"></sl-icon>
                Undo compaction
              </sl-button>
            </div>
            <div class="summary-body" innerHTML={MarkdownService.render(this.message.content)}></div>
            <div class="summary-note">
              Original messages above are preserved in chat history and remain searchable. Future replies use this summary instead of those older messages.
            </div>
          </div>
        )}
      </div>
    );
  }
}
