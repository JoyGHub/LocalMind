import { Component, Event, EventEmitter, h, Listen, Prop, State, Watch } from '@stencil/core';
import type { WidgetAttachment } from '../../../types/interfaces';

type SourceTab = 'html' | 'css' | 'js' | 'combined';

@Component({
  tag: 'localmind-widget-source-modal',
  styleUrl: 'localmind-widget-source-modal.css',
  shadow: true,
})
export class LocalMindWidgetSourceModal {
  @Prop() widget!: WidgetAttachment;

  @Event() closeSourceModal!: EventEmitter<void>;

  @State() activeTab: SourceTab = 'html';

  private isBackdropMouseDown = false;

  @Watch('widget')
  handleWidgetChange() {
    this.activeTab = 'html';
  }

  @Listen('keydown', { target: 'window' })
  handleKeyDown(event: KeyboardEvent) {
    if (event.key === 'Escape' && !event.defaultPrevented) {
      event.preventDefault();
      this.closeSourceModal.emit();
    }
  }

  private handleBackdropMouseDown = (event: MouseEvent) => {
    this.isBackdropMouseDown = event.target === event.currentTarget;
  };

  private handleBackdropMouseUp = (event: MouseEvent) => {
    if (this.isBackdropMouseDown && event.target === event.currentTarget) {
      this.closeSourceModal.emit();
    }
    this.isBackdropMouseDown = false;
  };

  private buildCombinedSource(widget: WidgetAttachment): string {
    const sections: string[] = [];
    if (widget.css?.trim()) {
      sections.push(`<style>\n${widget.css.trim()}\n</style>`);
    }
    if (widget.html?.trim()) {
      sections.push(widget.html.trim());
    }
    if (widget.js?.trim()) {
      sections.push(`<script>\n${widget.js.trim()}\n</script>`);
    }
    return sections.join('\n\n');
  }

  private getActiveCode(): string {
    if (!this.widget) return '';
    switch (this.activeTab) {
      case 'css':
        return this.widget.css ?? '';
      case 'js':
        return this.widget.js ?? '';
      case 'combined':
        return this.buildCombinedSource(this.widget);
      case 'html':
      default:
        return this.widget.html ?? '';
    }
  }

  render() {
    if (!this.widget) return null;

    const tabs: Array<{ id: SourceTab; label: string }> = [{ id: 'html', label: 'HTML' }];
    if (this.widget.css?.trim()) {
      tabs.push({ id: 'css', label: 'CSS' });
    }
    if (this.widget.js?.trim()) {
      tabs.push({ id: 'js', label: 'JavaScript' });
    }
    if (tabs.length > 1) {
      tabs.push({ id: 'combined', label: 'Combined' });
    }

    const activeCode = this.getActiveCode();

    return (
      <div
        class="source-backdrop modal-backdrop-enter"
        onMouseDown={this.handleBackdropMouseDown}
        onMouseUp={this.handleBackdropMouseUp}
      >
        <div
          class="source-dialog modal-surface-enter"
          role="dialog"
          aria-modal="true"
          aria-label={`Source code for ${this.widget.title}`}
        >
          <div class="source-header">
            <div class="source-header-main">
              <div class="source-icon-box" aria-hidden="true">
                <sl-icon name="code-slash"></sl-icon>
              </div>
              <div class="source-heading">
                <h2 class="source-title">Widget Source</h2>
                <p class="source-subtitle">{this.widget.title}</p>
              </div>
            </div>
            <button
              class="source-close-button"
              type="button"
              aria-label="Close source modal"
              onClick={() => this.closeSourceModal.emit()}
            >
              <sl-icon name="x-lg"></sl-icon>
            </button>
          </div>

          <div class="source-body">
            <div class="source-card">
              <div class="source-card-header">
                <div class="source-tabs" role="tablist" aria-label="Source code sections">
                  {tabs.map(tab => (
                    <button
                      key={tab.id}
                      type="button"
                      role="tab"
                      aria-selected={this.activeTab === tab.id ? 'true' : 'false'}
                      class={{ 'source-tab': true, active: this.activeTab === tab.id }}
                      onClick={() => (this.activeTab = tab.id)}
                    >
                      {tab.label}
                    </button>
                  ))}
                </div>
                <sl-copy-button
                  class="source-copy-button"
                  value={activeCode}
                  copy-label="Copy source"
                  success-label="Copied!"
                  tooltip-placement="bottom"
                ></sl-copy-button>
              </div>

              <div class="source-code-body">
                <pre><code>{activeCode}</code></pre>
              </div>
            </div>
          </div>
        </div>
      </div>
    );
  }
}
