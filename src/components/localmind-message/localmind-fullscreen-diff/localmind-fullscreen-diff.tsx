import { Component, Event, EventEmitter, h, Listen, Prop } from '@stencil/core';
import type { DiffAttachment } from '../../../types/interfaces';

@Component({
  tag: 'localmind-fullscreen-diff',
  styleUrl: 'localmind-fullscreen-diff.css',
  shadow: true,
})
export class LocalMindFullscreenDiff {
  @Prop() diff!: DiffAttachment;
  @Prop() initialViewMode?: 'split' | 'unified';

  @Event() closeFullscreen!: EventEmitter<void>;

  @Listen('keydown', { target: 'window' })
  handleKeyDown(event: KeyboardEvent) {
    if (event.key === 'Escape' && !event.defaultPrevented) {
      event.preventDefault();
      this.closeFullscreen.emit();
    }
  }

  private handleBackdropClick = (event: MouseEvent) => {
    if (event.target === event.currentTarget) {
      this.closeFullscreen.emit();
    }
  };

  render() {
    if (!this.diff) return null;

    return (
      <div class="fullscreen-backdrop modal-backdrop-enter" onClick={this.handleBackdropClick}>
        <div
          class="fullscreen-shell modal-surface-enter"
          role="dialog"
          aria-modal="true"
          aria-label={this.diff.title}
        >
          <localmind-diff-card
            diff={this.diff}
            fullscreen={true}
            initialViewMode={this.initialViewMode}
            onCloseFullscreen={() => this.closeFullscreen.emit()}
          ></localmind-diff-card>
        </div>
      </div>
    );
  }
}
