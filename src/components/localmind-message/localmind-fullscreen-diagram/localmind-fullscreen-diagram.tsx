import { Component, Event, EventEmitter, h, Listen, Prop, State, Watch } from '@stencil/core';
import { sanitizeDiagramSvg } from '../../../services/diagram.service';
import { downloadSvg } from '../../../utils/diagram-download';

@Component({
  tag: 'localmind-fullscreen-diagram',
  styleUrl: 'localmind-fullscreen-diagram.css',
  shadow: true,
})
export class LocalMindFullscreenDiagram {
  @Prop() svg!: string;
  @Prop() diagramTitle = 'Fullscreen diagram';
  @Prop() fileName?: string;

  @Event() closeFullscreen!: EventEmitter<void>;

  @State() scale = 1;
  @State() panX = 0;
  @State() panY = 0;
  @State() isDragging = false;

  stageEl!: HTMLElement;
  diagramEl!: HTMLDivElement;
  minScale = 0.25;
  maxScale = 5;
  scaleStep = 0.15;
  private dragStart?: { pointerId: number; x: number; y: number; panX: number; panY: number };

  componentDidLoad() {
    this.renderSvg();
  }

  @Watch('svg')
  handleSvgChange() {
    this.renderSvg();
  }

  private renderSvg() {
    if (this.diagramEl) this.diagramEl.innerHTML = sanitizeDiagramSvg(this.svg);
  }

  handleWheel = (event: WheelEvent) => {
    event.preventDefault();
    const delta = event.deltaY < 0 ? this.scaleStep : -this.scaleStep;
    const nextScale = Math.min(this.maxScale, Math.max(this.minScale, Number((this.scale + delta).toFixed(2))));
    if (nextScale === this.scale) return;

    const rect = this.stageEl.getBoundingClientRect();
    const cursorX = event.clientX - rect.left - rect.width / 2;
    const cursorY = event.clientY - rect.top - rect.height / 2;
    const zoomRatio = nextScale / this.scale;
    this.panX = cursorX - (cursorX - this.panX) * zoomRatio;
    this.panY = cursorY - (cursorY - this.panY) * zoomRatio;
    this.scale = nextScale;
  };

  handlePointerDown = (event: PointerEvent) => {
    if (event.button !== 0) return;
    event.preventDefault();
    this.dragStart = { pointerId: event.pointerId, x: event.clientX, y: event.clientY, panX: this.panX, panY: this.panY };
    this.isDragging = true;
    this.stageEl.setPointerCapture?.(event.pointerId);
  };

  handlePointerMove = (event: PointerEvent) => {
    if (!this.dragStart || event.pointerId !== this.dragStart.pointerId) return;
    this.panX = this.dragStart.panX + event.clientX - this.dragStart.x;
    this.panY = this.dragStart.panY + event.clientY - this.dragStart.y;
  };

  handlePointerUp = (event: PointerEvent) => {
    if (!this.dragStart || event.pointerId !== this.dragStart.pointerId) return;
    this.dragStart = undefined;
    this.isDragging = false;
  };

  @Listen('keydown', { target: 'window' })
  handleKeyDown(event: KeyboardEvent) {
    if (event.key === 'Escape' && !event.defaultPrevented) {
      event.preventDefault();
      this.closeFullscreen.emit();
    }
  }

  handleBackdropClick = (event: MouseEvent) => {
    if (event.target === event.currentTarget) this.closeFullscreen.emit();
  };

  handleActionsClick = (event: MouseEvent) => {
    event.stopPropagation();
  };

  handleDownload = () => {
    downloadSvg(sanitizeDiagramSvg(this.svg), this.fileName || this.diagramTitle);
  };

  render() {
    const zoomPercent = Math.round(this.scale * 100);

    return (
      <div class="fullscreen-backdrop" onClick={this.handleBackdropClick} onWheel={this.handleWheel}>
        <div
          class={{ 'fullscreen-stage': true, 'is-dragging': this.isDragging }}
          ref={el => (this.stageEl = el as HTMLElement)}
          onPointerDown={this.handlePointerDown}
          onPointerMove={this.handlePointerMove}
          onPointerUp={this.handlePointerUp}
          onPointerCancel={this.handlePointerUp}
        >
          <div
            class="fullscreen-diagram"
            ref={el => (this.diagramEl = el as HTMLDivElement)}
            role="img"
            aria-label={this.diagramTitle}
            style={{ transform: `translate(${this.panX}px, ${this.panY}px) scale(${this.scale})` }}
          ></div>
        </div>

        <div class="zoom-indicator">{zoomPercent}%</div>

        <div class="fullscreen-top-actions" onClick={this.handleActionsClick}>
          <button class="fullscreen-download-button" type="button" aria-label="Download diagram as SVG" onClick={this.handleDownload}>
            <sl-icon name="download"></sl-icon>
          </button>

          <button class="fullscreen-close-button" type="button" aria-label="Close fullscreen" onClick={() => this.closeFullscreen.emit()}>
            <sl-icon name="x"></sl-icon>
          </button>
        </div>
      </div>
    );
  }
}
