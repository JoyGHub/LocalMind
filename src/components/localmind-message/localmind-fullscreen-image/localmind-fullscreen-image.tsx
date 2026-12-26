import { Component, Event, EventEmitter, h, Listen, Prop, State } from '@stencil/core';
import { copyImageToClipboard, downloadImageAsFormat, downloadOriginalImage, ImageDownloadFormat } from '../../../utils/image-download';

const IMAGE_DOWNLOAD_FORMATS: ImageDownloadFormat[] = ['png', 'jpg', 'webp', 'bmp', 'gif', 'ico'];

type ToastVariant = 'success' | 'error';

interface FullscreenToast {
  variant: ToastVariant;
  message: string;
}

@Component({
  tag: 'localmind-fullscreen-image',
  styleUrl: 'localmind-fullscreen-image.css',
  shadow: true,
})
export class LocalMindFullscreenImage {
  @Prop() src!: string;
  @Prop() alt = 'Fullscreen image';
  @Prop() fileName?: string;
  @Prop() originalDownloadLabel?: string;

  @Event() closeFullscreen!: EventEmitter<void>;

  @State() scale = 1;
  @State() panX = 0;
  @State() panY = 0;
  @State() isDragging = false;
  @State() toast: FullscreenToast | null = null;

  dropdownEl?: HTMLElement & { open?: boolean; hide?: () => Promise<void> | void };
  menuEl!: HTMLElement;
  stageEl!: HTMLElement;
  minScale = 0.25;
  maxScale = 5;
  scaleStep = 0.15;
  private dragStart?: { pointerId: number; x: number; y: number; panX: number; panY: number };
  private toastTimer?: ReturnType<typeof setTimeout>;
  private isDisconnected = false;

  componentDidLoad() {
    if (this.menuEl) {
      this.menuEl.addEventListener('sl-select', this.boundHandleMenuSelect);
    }
  }

  disconnectedCallback() {
    this.isDisconnected = true;
    if (this.toastTimer) {
      clearTimeout(this.toastTimer);
      this.toastTimer = undefined;
    }
    if (this.menuEl) {
      this.menuEl.removeEventListener('sl-select', this.boundHandleMenuSelect);
    }
  }

  private showToast(variant: ToastVariant, message: string, durationMs = 2500) {
    if (this.isDisconnected) return;
    if (this.toastTimer) {
      clearTimeout(this.toastTimer);
    }
    this.toast = { variant, message };
    this.toastTimer = setTimeout(() => {
      this.toastTimer = undefined;
      if (!this.isDisconnected) {
        this.toast = null;
      }
    }, durationMs);
  }

  private async handleCopyImage() {
    this.dropdownEl?.hide?.();
    try {
      await copyImageToClipboard(this.src);
      this.showToast('success', 'Image copied to clipboard');
    } catch {
      this.showToast('error', 'Failed to copy image', 3000);
    }
  }

  boundHandleMenuSelect = (event: Event) => {
    const customEvent = event as CustomEvent<{ item?: { value?: string; disabled?: boolean } }>;
    const item = customEvent.detail?.item;
    if (!item || item.disabled) return;

    const value = item.value;
    if (!value) return;

    if (value === 'copy') {
      void this.handleCopyImage();
      return;
    }

    if (value === 'original') {
      this.dropdownEl?.hide?.();
      void downloadOriginalImage(this.src, this.fileName);
      return;
    }

    if (IMAGE_DOWNLOAD_FORMATS.includes(value as ImageDownloadFormat)) {
      this.dropdownEl?.hide?.();
      void downloadImageAsFormat(this.src, value as ImageDownloadFormat, this.fileName);
    }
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
      if (this.dropdownEl?.open) {
        this.dropdownEl.hide?.();
        return;
      }
      this.closeFullscreen.emit();
    }
  }

  handleBackdropClick = (event: MouseEvent) => {
    if (event.target === event.currentTarget) {
      this.closeFullscreen.emit();
    }
  };

  handleActionsClick = (event: MouseEvent) => {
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

        <div class="fullscreen-top-actions" onClick={this.handleActionsClick}>
          <sl-dropdown
            class="fullscreen-actions-dropdown"
            placement="bottom-end"
            hoist
            ref={(el: any) => (this.dropdownEl = el)}
          >
            <button
              slot="trigger"
              type="button"
              class="fullscreen-action-button"
              aria-label="Image options"
            >
              <sl-icon name="three-dots-vertical"></sl-icon>
            </button>
            <sl-menu ref={(el: any) => (this.menuEl = el as any)}>
              <sl-menu-item value="share" disabled>
                <sl-icon slot="prefix" name="share"></sl-icon>
                Share
              </sl-menu-item>
              <sl-menu-item value="copy">
                <sl-icon slot="prefix" name="copy"></sl-icon>
                Copy
              </sl-menu-item>
              <sl-menu-item>
                <sl-icon slot="prefix" name="download"></sl-icon>
                Download
                <sl-menu slot="submenu">
                  {this.originalDownloadLabel && (
                    <sl-menu-item value="original">{this.originalDownloadLabel}</sl-menu-item>
                  )}
                  {IMAGE_DOWNLOAD_FORMATS.map(format => (
                    <sl-menu-item value={format}>{format.toUpperCase()}</sl-menu-item>
                  ))}
                </sl-menu>
              </sl-menu-item>
            </sl-menu>
          </sl-dropdown>

          <button class="fullscreen-close-button" type="button" aria-label="Close fullscreen" onClick={() => this.closeFullscreen.emit()}>
            <sl-icon name="x"></sl-icon>
          </button>
        </div>

        {this.toast && (
          <div
            class={{
              'fullscreen-toast': true,
              'is-success': this.toast.variant === 'success',
              'is-error': this.toast.variant === 'error',
            }}
            role="status"
            aria-live="polite"
          >
            <sl-icon name={this.toast.variant === 'success' ? 'check-circle' : 'exclamation-triangle'}></sl-icon>
            <span>{this.toast.message}</span>
          </div>
        )}
      </div>
    );
  }
}
