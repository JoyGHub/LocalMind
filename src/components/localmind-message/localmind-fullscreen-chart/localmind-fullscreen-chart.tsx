import { Component, Event, EventEmitter, h, Listen, Prop } from '@stencil/core';
import type { ChartAttachment } from '../../../types/interfaces';

@Component({
  tag: 'localmind-fullscreen-chart',
  styleUrl: 'localmind-fullscreen-chart.css',
  shadow: true,
})
export class LocalMindFullscreenChart {
  @Prop() chart!: ChartAttachment;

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
    if (!this.chart) return null;

    return (
      <div class="fullscreen-backdrop modal-backdrop-enter" onClick={this.handleBackdropClick}>
        <div
          class="fullscreen-shell modal-surface-enter"
          role="dialog"
          aria-modal="true"
          aria-label={this.chart.title}
        >
          <localmind-chart-card
            chart={this.chart}
            fullscreen={true}
            onCloseFullscreen={() => this.closeFullscreen.emit()}
          ></localmind-chart-card>
        </div>
      </div>
    );
  }
}
