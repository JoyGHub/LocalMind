import { Component, Event, EventEmitter, h, Listen, Prop } from '@stencil/core';
import type { MathPlotAttachment } from '../../../types/interfaces';

@Component({
  tag: 'localmind-fullscreen-math-plot',
  styleUrl: 'localmind-fullscreen-math-plot.css',
  shadow: true,
})
export class LocalMindFullscreenMathPlot {
  @Prop() plot!: MathPlotAttachment;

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
    if (!this.plot) return null;

    return (
      <div class="fullscreen-backdrop modal-backdrop-enter" onClick={this.handleBackdropClick}>
        <div
          class="fullscreen-shell modal-surface-enter"
          role="dialog"
          aria-modal="true"
          aria-label={this.plot.title}
        >
          <localmind-math-plot-card
            plot={this.plot}
            fullscreen={true}
            onCloseFullscreen={() => this.closeFullscreen.emit()}
          ></localmind-math-plot-card>
        </div>
      </div>
    );
  }
}
