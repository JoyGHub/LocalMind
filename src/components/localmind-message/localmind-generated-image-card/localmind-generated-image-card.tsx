import { Component, Event, EventEmitter, h, Prop, State, Watch } from '@stencil/core';
import { MessageAttachment } from '../../../types/interfaces';
import { formatUsd } from '../../../utils/cloud-cost';
import { downloadImageAsFormat, downloadOriginalImage, ImageDownloadFormat } from '../../../utils/image-download';
import { formatBytes } from '../../../utils/utils';

type GeneratedImageAttachment = Extract<MessageAttachment, { type: 'generated-image' }>;

@Component({
  tag: 'localmind-generated-image-card',
  styleUrl: 'localmind-generated-image-card.css',
  shadow: true,
})
export class LocalMindGeneratedImageCard {
  @Prop() image!: GeneratedImageAttachment;

  @Event() imageClick!: EventEmitter<GeneratedImageAttachment>;

  @State() private backdropFailed = false;

  private downloadMenuEl?: HTMLElement;

  @Watch('image')
  handleImageChange(newImage: GeneratedImageAttachment | undefined, oldImage: GeneratedImageAttachment | undefined) {
    if (newImage?.url !== oldImage?.url) {
      this.backdropFailed = false;
    }
  }

  componentDidLoad() {
    this.downloadMenuEl?.addEventListener('sl-select', this.handleDownloadSelect);
  }

  disconnectedCallback() {
    this.downloadMenuEl?.removeEventListener('sl-select', this.handleDownloadSelect);
    this.downloadMenuEl = undefined;
  }

  private setDownloadMenuRef = (el: Element | undefined) => {
    const menu = el as HTMLElement | undefined;
    if (this.downloadMenuEl === menu) return;
    this.downloadMenuEl?.removeEventListener('sl-select', this.handleDownloadSelect);
    this.downloadMenuEl = menu;
    this.downloadMenuEl?.addEventListener('sl-select', this.handleDownloadSelect);
  };

  private handleDownloadSelect = (event: Event) => {
    const customEvent = event as CustomEvent<{ item: { value?: string } }>;
    const value = customEvent.detail?.item?.value;
    if (!value || !this.image) return;
    if (value === 'original') {
      void downloadOriginalImage(this.image.url, this.image.name);
      return;
    }
    void downloadImageAsFormat(this.image.url, value as ImageDownloadFormat, this.image.name);
  };

  private handleDirectCompressedDownload = (event: MouseEvent) => {
    event.stopPropagation();
    if (!this.image) return;
    void downloadOriginalImage(this.image.url, this.image.name);
  };

  private handleImageClick = () => {
    if (!this.image) return;
    this.imageClick.emit(this.image);
  };

  private handleBackdropError = () => {
    this.backdropFailed = true;
  };

  private handleOverlayControlClick = (event: MouseEvent) => {
    event.stopPropagation();
  };

  render() {
    if (!this.image) return null;

    const compression = this.image.compression;
    const isRefEdit = this.image.mode === 'ref_edit';
    const isImg2Img = this.image.mode === 'img2img';
    const modeBadgeLabel = isRefEdit ? 'Reference Edit' : isImg2Img ? 'Image-to-Image' : '';
    const hasResolution = this.image.width !== undefined && this.image.height !== undefined;
    const hasSeed = this.image.seed !== undefined && this.image.seed !== null;
    const hasSteps = this.image.steps !== undefined && this.image.steps !== null;
    const hasCost = typeof this.image.costUsd === 'number' && Number.isFinite(this.image.costUsd);
    const hasDetails = Boolean(this.image.modelName) || Boolean(modeBadgeLabel) || hasResolution || hasSeed || hasSteps || hasCost;
    const wasResized = Boolean(
      compression &&
        hasResolution &&
        (compression.originalWidth !== this.image.width || compression.originalHeight !== this.image.height),
    );
    const savedPercentText = compression
      ? compression.savedBytes >= 0
        ? `-${Math.abs(compression.savedPercent).toFixed(1)}%`
        : `+${Math.abs(compression.savedPercent).toFixed(1)}%`
      : '';

    return (
      <div class="generated-image-card">
        <div class="generated-image-media" onClick={this.handleImageClick}>
          {!this.backdropFailed && (
            <img
              class="generated-image-backdrop"
              src={this.image.url}
              alt=""
              aria-hidden="true"
              draggable={false}
              onError={this.handleBackdropError}
            />
          )}
          <img class="generated-image-preview" src={this.image.url} alt={this.image.prompt || 'Generated image'} />
          <div class="generated-image-overlay">
            {hasDetails ? (
              <div class="generated-image-details-card" onClick={this.handleOverlayControlClick}>
                <dl class="generated-image-details">
                  {this.image.modelName && (
                    <div class="generated-image-detail-row">
                      <dt class="generated-image-detail-label">Model:</dt>
                      <dd class="generated-image-detail-value">
                        {this.image.modelName}
                        {modeBadgeLabel && <span class="generated-image-badge generated-image-mode-badge">{modeBadgeLabel}</span>}
                      </dd>
                    </div>
                  )}
                  {!this.image.modelName && modeBadgeLabel && (
                    <div class="generated-image-detail-row">
                      <dt class="generated-image-detail-label">Mode:</dt>
                      <dd class="generated-image-detail-value">
                        <span class="generated-image-badge generated-image-mode-badge">{modeBadgeLabel}</span>
                      </dd>
                    </div>
                  )}
                  {hasResolution && (
                    <div class="generated-image-detail-row">
                      <dt class="generated-image-detail-label">Resolution:</dt>
                      <dd class="generated-image-detail-value">
                        {this.image.width}x{this.image.height}
                      </dd>
                    </div>
                  )}
                  {hasSeed && (
                    <div class="generated-image-detail-row">
                      <dt class="generated-image-detail-label">Seed:</dt>
                      <dd class="generated-image-detail-value">{this.image.seed}</dd>
                    </div>
                  )}
                  {hasSteps && (
                    <div class="generated-image-detail-row">
                      <dt class="generated-image-detail-label">Steps:</dt>
                      <dd class="generated-image-detail-value">{this.image.steps}</dd>
                    </div>
                  )}
                  {hasCost && (
                    <div class="generated-image-detail-row">
                      <dt class="generated-image-detail-label">Cost:</dt>
                      <dd class="generated-image-detail-value">{formatUsd(this.image.costUsd)}</dd>
                    </div>
                  )}
                </dl>
              </div>
            ) : (
              <span></span>
            )}
            <div class="generated-image-download-overlay" onClick={this.handleOverlayControlClick}>
              <sl-dropdown placement="top-end" hoist>
                <span slot="trigger" class="image-download-icon-btn" role="button" tabindex={0} aria-label="Download image">
                  <sl-icon name="download"></sl-icon>
                </span>
                <sl-menu ref={this.setDownloadMenuRef}>
                  {compression && (
                    <sl-menu-item value="original">
                      Original ({compression.format.toUpperCase()} · {formatBytes(compression.compressedBytes)})
                    </sl-menu-item>
                  )}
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
        </div>
        {compression && (
          <div class="compression-footer">
            <div class="compression-stats">
              <span class="compression-format-pill">{compression.format.toUpperCase()}</span>
              <span class="compression-sizes">
                {formatBytes(compression.originalBytes)} → <strong>{formatBytes(compression.compressedBytes)}</strong>
              </span>
              <span
                class={{
                  'compression-delta-pill': true,
                  'is-saved': compression.savedBytes > 0,
                  'is-neutral': compression.savedBytes <= 0,
                }}
              >
                {savedPercentText}
              </span>
              {hasResolution && (
                <span class="compression-meta-item">
                  {wasResized
                    ? `${compression.originalWidth}×${compression.originalHeight} → ${this.image.width}×${this.image.height}`
                    : `${this.image.width}×${this.image.height}`}
                </span>
              )}
              {typeof compression.quality === 'number' && compression.format !== 'png' && (
                <span class="compression-meta-item">Q{compression.quality}</span>
              )}
              {compression.metadataStripped && <span class="compression-meta-item">EXIF stripped</span>}
              {compression.targetMet === false && compression.targetSizeKb !== undefined && (
                <span class="compression-warn-pill">Target {compression.targetSizeKb} KB not met</span>
              )}
            </div>
            <button
              type="button"
              class="compression-download-btn"
              onClick={this.handleDirectCompressedDownload}
              aria-label={`Download compressed ${compression.format.toUpperCase()} image`}
            >
              <sl-icon name="download" aria-hidden="true"></sl-icon>
              <span>Download {compression.format.toUpperCase()}</span>
            </button>
          </div>
        )}
      </div>
    );
  }
}
