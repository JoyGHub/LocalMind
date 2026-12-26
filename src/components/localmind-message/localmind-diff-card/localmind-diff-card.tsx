import { Component, Event, EventEmitter, h, Prop, State, Watch } from '@stencil/core';
import type { DiffAttachment } from '../../../types/interfaces';
import {
  computeDiffModel,
  DiffHunk,
  DiffModel,
  DiffSegment,
  formatUnifiedDiff,
  SplitDiffRow,
  UnifiedDiffRow,
} from '../../../utils/diff';

function sanitizePatchFileName(title: string): string {
  const slug = String(title || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  return `${slug || 'diff'}.patch`;
}

function renderSegments(segments: DiffSegment[], kind: 'add' | 'remove' | 'context') {
  if (segments.length === 0) return '\u00a0';
  return segments.map((seg, idx) =>
    seg.changed ? (
      <mark key={idx} class={{ 'diff-inline-mark': true, 'is-add': kind === 'add', 'is-remove': kind === 'remove' }}>
        {seg.text}
      </mark>
    ) : (
      <span key={idx}>{seg.text}</span>
    ),
  );
}

@Component({
  tag: 'localmind-diff-card',
  styleUrl: 'localmind-diff-card.css',
  shadow: true,
})
export class LocalMindDiffCard {
  @Prop() diff!: DiffAttachment;
  @Prop() fullscreen: boolean = false;
  @Prop() initialViewMode?: 'split' | 'unified';

  @State() viewMode: 'split' | 'unified' = 'split';
  @State() showAllLines: boolean = false;
  @State() expandedGaps: Set<string> = new Set();
  @State() copied: boolean = false;

  @Event({ bubbles: true, composed: true }) fullscreenDiffRequested!: EventEmitter<{
    diff: DiffAttachment;
    viewMode: 'split' | 'unified';
  }>;
  @Event() closeFullscreen!: EventEmitter<void>;

  private cachedKey = '';
  private cachedModel: DiffModel | null = null;
  private copyTimer: ReturnType<typeof setTimeout> | null = null;
  private isDisconnected = false;

  componentWillLoad() {
    this.isDisconnected = false;
    this.viewMode = this.initialViewMode ?? this.diff?.viewMode ?? 'split';
    this.expandedGaps = new Set();
  }

  disconnectedCallback() {
    this.isDisconnected = true;
    if (this.copyTimer !== null) {
      clearTimeout(this.copyTimer);
      this.copyTimer = null;
    }
  }

  @Watch('diff')
  handleDiffChange(next: DiffAttachment | undefined, prev: DiffAttachment | undefined) {
    if (!next) return;
    if (!prev || next.id !== prev.id) {
      this.viewMode = this.initialViewMode ?? next.viewMode ?? 'split';
      this.showAllLines = false;
      this.expandedGaps = new Set();
    }
  }

  private getModel(): DiffModel {
    const key = `${this.diff.id}:${this.diff.before.length}:${this.diff.after.length}:${this.diff.before.slice(0, 64)}:${this.diff.after.slice(0, 64)}`;
    if (this.cachedModel && this.cachedKey === key) {
      return this.cachedModel;
    }
    const model = computeDiffModel(this.diff.before, this.diff.after, { contextLines: 3 });
    this.cachedKey = key;
    this.cachedModel = model;
    return model;
  }

  private getPatchText(): string {
    return formatUnifiedDiff(this.diff.before, this.diff.after, {
      beforeLabel: this.diff.beforeLabel,
      afterLabel: this.diff.afterLabel,
    });
  }

  private handleCopyPatch = async () => {
    const patch = this.getPatchText();
    try {
      await navigator.clipboard.writeText(patch);
      if (this.isDisconnected) return;
      this.copied = true;
      if (this.copyTimer !== null) clearTimeout(this.copyTimer);
      this.copyTimer = setTimeout(() => {
        this.copyTimer = null;
        if (!this.isDisconnected) this.copied = false;
      }, 1800);
    } catch {
      // Ignore clipboard permission errors in restricted contexts
    }
  };

  private handleDownloadPatch = () => {
    const patch = this.getPatchText();
    const blob = new Blob([patch], { type: 'text/x-diff;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = sanitizePatchFileName(this.diff.title);
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  private handleOpenFullscreen = () => {
    this.fullscreenDiffRequested.emit({ diff: this.diff, viewMode: this.viewMode });
  };

  private toggleGap = (gapKey: string) => {
    const next = new Set(this.expandedGaps);
    if (next.has(gapKey)) {
      next.delete(gapKey);
    } else {
      next.add(gapKey);
    }
    this.expandedGaps = next;
  };

  private renderUnifiedRow(row: UnifiedDiffRow, key: string) {
    const marker = row.type === 'add' ? '+' : row.type === 'remove' ? '-' : ' ';
    return (
      <tr key={key} class={{ 'diff-row': true, [`is-${row.type}`]: true }}>
        <td class="diff-ln">{row.oldLineNumber ?? ''}</td>
        <td class="diff-ln">{row.newLineNumber ?? ''}</td>
        <td class="diff-marker" aria-hidden="true">
          {marker}
        </td>
        <td class="diff-code">
          <code>{renderSegments(row.segments, row.type)}</code>
        </td>
      </tr>
    );
  }

  private renderSplitRow(row: SplitDiffRow, key: string) {
    const leftMarker = row.leftType === 'remove' ? '-' : '';
    const rightMarker = row.rightType === 'add' ? '+' : '';
    return (
      <tr key={key} class="diff-split-row">
        <td class={{ 'diff-ln': true, [`is-${row.leftType}`]: true }}>{row.leftLineNumber ?? ''}</td>
        <td class={{ 'diff-marker': true, [`is-${row.leftType}`]: true }} aria-hidden="true">
          {leftMarker}
        </td>
        <td class={{ 'diff-code': true, 'diff-split-left': true, [`is-${row.leftType}`]: true }}>
          <code>{row.leftType === 'empty' ? '\u00a0' : renderSegments(row.leftSegments, row.leftType === 'remove' ? 'remove' : 'context')}</code>
        </td>
        <td class={{ 'diff-ln': true, 'diff-split-divider': true, [`is-${row.rightType}`]: true }}>{row.rightLineNumber ?? ''}</td>
        <td class={{ 'diff-marker': true, [`is-${row.rightType}`]: true }} aria-hidden="true">
          {rightMarker}
        </td>
        <td class={{ 'diff-code': true, 'diff-split-right': true, [`is-${row.rightType}`]: true }}>
          <code>{row.rightType === 'empty' ? '\u00a0' : renderSegments(row.rightSegments, row.rightType === 'add' ? 'add' : 'context')}</code>
        </td>
      </tr>
    );
  }

  private renderCollapsedRow(gapKey: string, count: number, colSpan: number, hunkHeader?: string) {
    return (
      <tr key={`gap-${gapKey}`} class="diff-gap-row">
        <td colSpan={colSpan}>
          <div class="diff-gap-bar">
            <button type="button" class="diff-gap-btn" onClick={() => this.toggleGap(gapKey)}>
              <sl-icon name="arrows-expand" aria-hidden="true"></sl-icon>
              <span>
                Show {count} unchanged line{count === 1 ? '' : 's'}
              </span>
            </button>
            {hunkHeader && <span class="diff-hunk-header">{hunkHeader}</span>}
          </div>
        </td>
      </tr>
    );
  }

  private renderHunkHeaderRow(hunk: DiffHunk, colSpan: number) {
    return (
      <tr key={`hdr-${hunk.id}`} class="diff-hunk-row">
        <td colSpan={colSpan}>
          <span class="diff-hunk-header">{hunk.header}</span>
        </td>
      </tr>
    );
  }

  private renderDiffTable(model: DiffModel) {
    if (model.isIdentical) {
      return (
        <div class="diff-empty-state">
          <sl-icon name="check-circle" aria-hidden="true"></sl-icon>
          <span>No differences between {this.diff.beforeLabel} and {this.diff.afterLabel}.</span>
        </div>
      );
    }

    const isSplit = this.viewMode === 'split';
    const colSpan = isSplit ? 6 : 4;

    if (this.showAllLines) {
      return (
        <table class={{ 'diff-table': true, 'is-split': isSplit, 'is-unified': !isSplit }}>
          <tbody>
            {isSplit
              ? model.splitRows.map((row, idx) => this.renderSplitRow(row, `all-s-${idx}`))
              : model.unifiedRows.map((row, idx) => this.renderUnifiedRow(row, `all-u-${idx}`))}
          </tbody>
        </table>
      );
    }

    const tableRows: unknown[] = [];
    model.hunks.forEach((hunk, hunkIdx) => {
      const gapKey = `before-${hunk.id}`;
      if (hunk.skippedBeforeCount > 0) {
        if (this.expandedGaps.has(gapKey)) {
          if (isSplit) {
            hunk.skippedBeforeSplit.forEach((row, idx) =>
              tableRows.push(this.renderSplitRow(row, `${gapKey}-s-${idx}`)),
            );
          } else {
            hunk.skippedBeforeUnified.forEach((row, idx) =>
              tableRows.push(this.renderUnifiedRow(row, `${gapKey}-u-${idx}`)),
            );
          }
        } else {
          tableRows.push(this.renderCollapsedRow(gapKey, hunk.skippedBeforeCount, colSpan, hunk.header));
        }
      } else if (hunkIdx > 0 || hunk.oldStart > 1 || hunk.newStart > 1) {
        tableRows.push(this.renderHunkHeaderRow(hunk, colSpan));
      }

      if (isSplit) {
        hunk.splitRows.forEach((row, idx) => tableRows.push(this.renderSplitRow(row, `${hunk.id}-s-${idx}`)));
      } else {
        hunk.unifiedRows.forEach((row, idx) => tableRows.push(this.renderUnifiedRow(row, `${hunk.id}-u-${idx}`)));
      }
    });

    if (model.trailingUnchangedCount > 0) {
      const trailingKey = 'trailing';
      if (this.expandedGaps.has(trailingKey)) {
        if (isSplit) {
          model.trailingUnchangedSplit.forEach((row, idx) =>
            tableRows.push(this.renderSplitRow(row, `trail-s-${idx}`)),
          );
        } else {
          model.trailingUnchangedUnified.forEach((row, idx) =>
            tableRows.push(this.renderUnifiedRow(row, `trail-u-${idx}`)),
          );
        }
      } else {
        tableRows.push(this.renderCollapsedRow(trailingKey, model.trailingUnchangedCount, colSpan));
      }
    }

    return (
      <table class={{ 'diff-table': true, 'is-split': isSplit, 'is-unified': !isSplit }}>
        <tbody>{tableRows}</tbody>
      </table>
    );
  }

  render() {
    if (!this.diff) return null;
    const model = this.getModel();
    const hasCollapsedContext =
      !model.isIdentical &&
      (model.trailingUnchangedCount > 0 || model.hunks.some(hunk => hunk.skippedBeforeCount > 0));

    return (
      <section class={{ 'diff-card': true, 'is-fullscreen': this.fullscreen }} aria-label={this.diff.title}>
        <div class="diff-header">
          <div class="diff-heading">
            <div class="diff-title-row">
              <h3 class="diff-title">{this.diff.title}</h3>
              {this.diff.language && <span class="diff-lang-badge">{this.diff.language}</span>}
              {this.diff.truncated && <span class="diff-warn-badge">Truncated</span>}
            </div>
            <div class="diff-stats-row">
              {model.isIdentical ? (
                <span class="diff-stat-pill is-neutral">No changes</span>
              ) : (
                [
                  <span key="add" class="diff-stat-pill is-add">
                    +{model.additions}
                  </span>,
                  <span key="del" class="diff-stat-pill is-remove">
                    -{model.deletions}
                  </span>,
                ]
              )}
              <span class="diff-labels-inline">
                {this.diff.beforeLabel} → {this.diff.afterLabel}
              </span>
            </div>
          </div>

          <div class="diff-controls">
            {!model.isIdentical && (
              <div class="diff-view-toggle" role="group" aria-label="Diff layout">
                <button
                  type="button"
                  class={{ 'diff-toggle-btn': true, 'is-active': this.viewMode === 'split' }}
                  aria-pressed={String(this.viewMode === 'split')}
                  onClick={() => (this.viewMode = 'split')}
                >
                  Split
                </button>
                <button
                  type="button"
                  class={{ 'diff-toggle-btn': true, 'is-active': this.viewMode === 'unified' }}
                  aria-pressed={String(this.viewMode === 'unified')}
                  onClick={() => (this.viewMode = 'unified')}
                >
                  Unified
                </button>
              </div>
            )}

            {hasCollapsedContext && (
              <sl-tooltip content={this.showAllLines ? 'Show only changed hunks' : 'Show full file'} placement="top">
                <button
                  type="button"
                  class={{ 'diff-pill-btn': true, 'is-active': this.showAllLines }}
                  aria-pressed={String(this.showAllLines)}
                  onClick={() => (this.showAllLines = !this.showAllLines)}
                >
                  {this.showAllLines ? 'Hunks' : 'All'}
                </button>
              </sl-tooltip>
            )}

            <sl-tooltip content={this.copied ? 'Copied patch' : 'Copy unified patch'} placement="top">
              <button
                type="button"
                class="diff-icon-btn"
                aria-label="Copy unified patch"
                onClick={this.handleCopyPatch}
              >
                <sl-icon name={this.copied ? 'check-lg' : 'copy'}></sl-icon>
              </button>
            </sl-tooltip>

            <sl-tooltip content="Download .patch" placement="top">
              <button
                type="button"
                class="diff-icon-btn"
                aria-label="Download diff as patch file"
                onClick={this.handleDownloadPatch}
              >
                <sl-icon name="download"></sl-icon>
              </button>
            </sl-tooltip>

            {this.fullscreen ? (
              <button
                type="button"
                class="diff-close-btn"
                aria-label="Close fullscreen diff"
                onClick={() => this.closeFullscreen.emit()}
              >
                <sl-icon name="x-lg"></sl-icon>
              </button>
            ) : (
              <sl-tooltip content="Expand fullscreen" placement="top">
                <button
                  type="button"
                  class="diff-icon-btn"
                  aria-label="View diff fullscreen"
                  onClick={this.handleOpenFullscreen}
                >
                  <sl-icon name="arrows-fullscreen"></sl-icon>
                </button>
              </sl-tooltip>
            )}
          </div>
        </div>

        {!model.isIdentical && this.viewMode === 'split' && (
          <div class="diff-column-headers">
            <div class="diff-col-label">{this.diff.beforeLabel}</div>
            <div class="diff-col-label diff-col-right">{this.diff.afterLabel}</div>
          </div>
        )}

        <div class="diff-scroll">{this.renderDiffTable(model)}</div>
      </section>
    );
  }
}
