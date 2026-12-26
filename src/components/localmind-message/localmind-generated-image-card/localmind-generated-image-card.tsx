import { Component, Event, EventEmitter, h, Prop, State, Watch } from '@stencil/core';
import { MessageAttachment } from '../../../types/interfaces';
import { downloadImageAsFormat, ImageDownloadFormat } from '../../../utils/image-download';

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
    const format = customEvent.detail?.item?.value as ImageDownloadFormat | undefined;
    if (!format || !this.image) return;
    downloadImageAsFormat(this.image.url, format, this.image.name);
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

    const isImg2Img = this.image.mode === 'img2img' || this.image.mode === 'ref_edit';
    const hasResolution = this.image.width !== undefined && this.image.height !== undefined;
    const hasSeed = this.image.seed !== undefined && this.image.seed !== null;
    const hasSteps = this.image.steps !== undefined && this.image.steps !== null;
    const hasDetails = Boolean(this.image.modelName) || isImg2Img || hasResolution || hasSeed || hasSteps;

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
                        {isImg2Img && <span class="generated-image-badge generated-image-mode-badge">Image-to-Image</span>}
                      </dd>
                    </div>
                  )}
                  {!this.image.modelName && isImg2Img && (
                    <div class="generated-image-detail-row">
                      <dt class="generated-image-detail-label">Mode:</dt>
                      <dd class="generated-image-detail-value">
                        <span class="generated-image-badge generated-image-mode-badge">Image-to-Image</span>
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
      </div>
    );
  }
}
