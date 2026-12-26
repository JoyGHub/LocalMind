import { Component, Element, Event, EventEmitter, h, Prop, State, Watch } from '@stencil/core';
import type { PdfAttachment } from '../../../types/interfaces';
import { downloadPdfAttachment, fetchPdfBytes, loadPdfJs, openPdfInNewTab } from '../../../utils/pdf-viewer';
import { formatBytes } from '../../../utils/utils';

@Component({
  tag: 'localmind-pdf-card',
  styleUrl: 'localmind-pdf-card.css',
  shadow: true,
})
export class LocalMindPdfCard {
  @Element() el!: HTMLElement;
  @Prop() pdf!: PdfAttachment;

  @State() loading = true;
  @State() errorMessage = '';
  @State() detectedPages?: number;
  @State() previewDataUrl = '';
  @State() busyAction = false;

  @Event({ bubbles: true, composed: true }) fullscreenPdfRequested!: EventEmitter<{ pdf: PdfAttachment }>;

  private renderToken = 0;
  private abortController?: AbortController;

  componentDidLoad() {
    void this.renderPreview();
  }

  disconnectedCallback() {
    this.renderToken++;
    this.abortController?.abort();
    this.abortController = undefined;
  }

  @Watch('pdf')
  handlePdfChange(next?: PdfAttachment, prev?: PdfAttachment) {
    if (next?.url !== prev?.url) {
      void this.renderPreview();
    }
  }

  private async renderPreview() {
    if (!this.pdf?.url) {
      this.loading = false;
      this.errorMessage = 'PDF file unavailable.';
      return;
    }

    const token = ++this.renderToken;
    this.abortController?.abort();
    this.abortController = new AbortController();

    this.loading = true;
    this.errorMessage = '';
    this.previewDataUrl = '';

    try {
      const bytes = await fetchPdfBytes(this.pdf.url, this.abortController.signal);
      if (token !== this.renderToken) return;

      const pdfjsLib = await loadPdfJs();
      if (token !== this.renderToken) return;

      const loadingTask = pdfjsLib.getDocument({ data: bytes });
      const doc = await loadingTask.promise;
      if (token !== this.renderToken) {
        void doc.destroy();
        return;
      }

      this.detectedPages = doc.numPages;

      const page = await doc.getPage(1);
      if (token !== this.renderToken) {
        void doc.destroy();
        return;
      }

      const baseViewport = page.getViewport({ scale: 1 });
      const targetWidth = 420;
      const dpr = typeof window !== 'undefined' ? Math.min(window.devicePixelRatio || 1, 2) : 1;
      const scale = (targetWidth / baseViewport.width) * dpr;
      const viewport = page.getViewport({ scale });

      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.floor(viewport.width));
      canvas.height = Math.max(1, Math.floor(viewport.height));
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        await page.render({ canvasContext: ctx, viewport }).promise;
        if (token === this.renderToken) {
          this.previewDataUrl = canvas.toDataURL('image/png');
        }
      }

      void doc.destroy();
      if (token === this.renderToken) {
        this.loading = false;
      }
    } catch (error: any) {
      if (error?.name === 'AbortError' || token !== this.renderToken) return;
      this.loading = false;
      this.errorMessage = error?.message || 'Unable to preview PDF.';
    }
  }

  private handleOpenFullscreen = () => {
    if (!this.pdf) return;
    this.fullscreenPdfRequested.emit({
      pdf: {
        ...this.pdf,
        pageCount: this.pdf.pageCount ?? this.detectedPages,
      },
    });
  };

  private handleDownload = async () => {
    if (!this.pdf || this.busyAction) return;
    this.busyAction = true;
    try {
      await downloadPdfAttachment(this.pdf);
    } finally {
      this.busyAction = false;
    }
  };

  private handleOpenTab = async () => {
    if (!this.pdf || this.busyAction) return;
    this.busyAction = true;
    try {
      await openPdfInNewTab(this.pdf);
    } finally {
      this.busyAction = false;
    }
  };

  private formatMeta(): string {
    const parts: string[] = ['PDF'];
    const pages = this.pdf.pageCount ?? this.detectedPages;
    if (typeof pages === 'number' && pages > 0) {
      parts.push(`${pages} ${pages === 1 ? 'page' : 'pages'}`);
    }
    if (this.pdf.size) {
      parts.push(this.pdf.size);
    } else if (typeof this.pdf.sizeBytes === 'number' && this.pdf.sizeBytes > 0) {
      parts.push(formatBytes(this.pdf.sizeBytes));
    }
    return parts.join(' · ');
  }

  render() {
    if (!this.pdf) return null;

    return (
      <section class="pdf-card" aria-label={this.pdf.name || 'Generated PDF'}>
        <div class="pdf-header">
          <div class="pdf-title-group">
            <div class="pdf-icon-badge" aria-hidden="true">
              <sl-icon name="file-earmark-pdf-fill"></sl-icon>
            </div>
            <div class="pdf-meta">
              <h3 class="pdf-name" title={this.pdf.name}>
                {this.pdf.name || 'document.pdf'}
              </h3>
              <span class="pdf-subtitle">{this.formatMeta()}</span>
            </div>
          </div>

          <div class="pdf-actions">
            <sl-tooltip content="View fullscreen" placement="top">
              <button
                class="pdf-action-button"
                type="button"
                aria-label="View PDF fullscreen"
                onClick={this.handleOpenFullscreen}
              >
                <sl-icon name="arrows-fullscreen"></sl-icon>
              </button>
            </sl-tooltip>
            <sl-tooltip content="Open in new tab" placement="top">
              <button
                class="pdf-action-button"
                type="button"
                aria-label="Open PDF in new tab"
                disabled={this.busyAction}
                onClick={this.handleOpenTab}
              >
                <sl-icon name="box-arrow-up-right"></sl-icon>
              </button>
            </sl-tooltip>
            <sl-tooltip content="Download PDF" placement="top">
              <button
                class="pdf-action-button"
                type="button"
                aria-label="Download PDF"
                disabled={this.busyAction}
                onClick={this.handleDownload}
              >
                <sl-icon name="download"></sl-icon>
              </button>
            </sl-tooltip>
          </div>
        </div>

        <button
          type="button"
          class="pdf-preview-stage"
          onClick={this.handleOpenFullscreen}
          aria-label={`Open ${this.pdf.name || 'PDF'} in fullscreen viewer`}
        >
          {this.loading ? (
            <div class="pdf-preview-state">
              <sl-spinner></sl-spinner>
              <span>Rendering preview…</span>
            </div>
          ) : this.errorMessage ? (
            <div class="pdf-preview-state is-error">
              <sl-icon name="exclamation-triangle" aria-hidden="true"></sl-icon>
              <span>{this.errorMessage}</span>
            </div>
          ) : this.previewDataUrl ? (
            <div class="pdf-page-frame">
              <img class="pdf-preview-image" src={this.previewDataUrl} alt={`Page 1 preview of ${this.pdf.name}`} />
              {(this.pdf.pageCount ?? this.detectedPages ?? 1) > 1 && (
                <span class="pdf-page-pill">Page 1 of {this.pdf.pageCount ?? this.detectedPages}</span>
              )}
            </div>
          ) : null}
        </button>
      </section>
    );
  }
}
