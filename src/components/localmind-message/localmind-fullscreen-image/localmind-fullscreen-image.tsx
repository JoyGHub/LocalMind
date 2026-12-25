import { Component, Event, EventEmitter, h, Listen, Prop, State } from '@stencil/core';
import { downloadImageAsFormat, ImageDownloadFormat } from '../../../utils/image-download';

@Component({
  tag: 'localmind-fullscreen-image',
  styleUrl: 'localmind-fullscreen-image.css',
  shadow: true,
})
export class LocalMindFullscreenImage {
  @Prop() src!: string;
  @Prop() alt = 'Fullscreen image';
  @Prop() fileName?: string;

  @Event() closeFullscreen!: EventEmitter<void>;

  @State() scale = 1;
  @State() panX = 0;
  @State() panY = 0;
  @State() isDragging = false;

  menuEl!: HTMLElement;
  stageEl!: HTMLElement;
  minScale = 0.25;
  maxScale = 5;
  scaleStep = 0.15;
  private dragStart?: { pointerId: number; x: number; y: number; panX: number; panY: number };

  componentDidLoad() {
    if (this.menuEl) {
      this.menuEl.addEventListener('sl-select', this.boundHandleMenuSelect);
    }
  }

  disconnectedCallback() {
    if (this.menuEl) {
      this.menuEl.removeEventListener('sl-select', this.boundHandleMenuSelect);
    }
  }

  boundHandleMenuSelect = (event: Event) => {
    const customEvent = event as CustomEvent<{ item: { value?: string } }>;
    const format = customEvent.detail?.item?.value as ImageDownloadFormat | undefined;
    if (!format) return;
    downloadImageAsFormat(this.src, format, this.fileName);
  };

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
    if (event.target === event.currentTarget) {
      this.closeFullscreen.emit();
    }
  };

  handleDownloadTriggerClick = (event: MouseEvent) => {
    event.stopPropagation();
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
          <img
            src={this.src}
            alt={this.alt}
            class="fullscreen-image"
            draggable={false}
            style={{ transform: `translate(${this.panX}px, ${this.panY}px) scale(${this.scale})` }}
          />
        </div>

        <div class="zoom-indicator">{zoomPercent}%</div>

        <button class="fullscreen-close-button" type="button" aria-label="Close fullscreen" onClick={() => this.closeFullscreen.emit()}>
          <sl-icon name="x"></sl-icon>
        </button>

        <div class="fullscreen-download-control" onClick={this.handleDownloadTriggerClick}>
          <sl-dropdown placement="top-end" hoist>
            <span slot="trigger" class="download-icon-trigger" role="button" tabindex={0} aria-label="Download image">
              <sl-icon name="download"></sl-icon>
            </span>
            <sl-menu ref={(el: any) => (this.menuEl = el as any)}>
              <sl-menu-item value="png">PNG</sl-menu-item>
              <sl-menu-item value="jpg">JPG</sl-menu-item>
              <sl-menu-item value="webp">WEBP</sl-menu-item>
              <sl-menu-item value="bmp">BMP</sl-menu-item>
              <sl-menu-item value="gif">GIF</sl-menu-item>
              <sl-menu-item value="ico">ICO</sl-menu-item>
            </sl-menu>
          </sl-dropdown>
        </div>
      </div>
    );
  }
}
