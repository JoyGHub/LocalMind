import { Component, Element, Event, EventEmitter, h, Listen, Prop, State, Watch } from '@stencil/core';
import type { PdfAttachment } from '../../../types/interfaces';
import { downloadPdfAttachment, fetchPdfBytes, loadPdfJs, openPdfInNewTab } from '../../../utils/pdf-viewer';

@Component({
  tag: 'localmind-fullscreen-pdf',
  styleUrl: 'localmind-fullscreen-pdf.css',
  shadow: true,
})
export class LocalMindFullscreenPdf {
  @Element() el!: HTMLElement;
  @Prop() pdf!: PdfAttachment;

  @Event() closeFullscreen!: EventEmitter<void>;

  @State() loading = true;
  @State() errorMessage = '';
  @State() numPages = 0;
  @State() currentPage = 1;
  @State() zoom = 1.25;
  @State() busyAction = false;

  private pagesContainerEl?: HTMLDivElement;
  private scrollerEl?: HTMLDivElement;
  private pdfDoc: any = null;
  private pdfjsLib: any = null;
  private abortController?: AbortController;
  private loadToken = 0;
  private renderToken = 0;

  private readonly minZoom = 0.5;
  private readonly maxZoom = 3.0;
  private readonly zoomStep = 0.25;

  componentDidLoad() {
    void this.loadDocument();
  }

  disconnectedCallback() {
    this.loadToken++;
    this.renderToken++;
    this.abortController?.abort();
    this.abortController = undefined;
    if (this.pdfDoc) {
      void this.pdfDoc.destroy();
      this.pdfDoc = null;
    }
  }

  @Watch('pdf')
  handlePdfChange(next?: PdfAttachment, prev?: PdfAttachment) {
    if (next?.url !== prev?.url) {
      void this.loadDocument();
    }
  }

  @Listen('keydown', { target: 'window' })
  handleKeyDown(event: KeyboardEvent) {
    if (event.key === 'Escape' && !event.defaultPrevented) {
      event.preventDefault();
      this.closeFullscreen.emit();
      return;
    }
    if (event.key === 'ArrowRight' || event.key === 'PageDown') {
      if (this.currentPage < this.numPages) {
        event.preventDefault();
        this.scrollToPage(this.currentPage + 1);
      }
    } else if (event.key === 'ArrowLeft' || event.key === 'PageUp') {
      if (this.currentPage > 1) {
        event.preventDefault();
        this.scrollToPage(this.currentPage - 1);
      }
    } else if ((event.ctrlKey || event.metaKey) && (event.key === '+' || event.key === '=')) {
      event.preventDefault();
      this.adjustZoom(this.zoomStep);
    } else if ((event.ctrlKey || event.metaKey) && event.key === '-') {
      event.preventDefault();
      this.adjustZoom(-this.zoomStep);
    } else if ((event.ctrlKey || event.metaKey) && event.key === '0') {
      event.preventDefault();
      this.setZoom(1.25);
    }
  }

  private async loadDocument() {
    if (!this.pdf?.url) {
      this.loading = false;
      this.errorMessage = 'PDF file unavailable.';
      return;
    }

    const token = ++this.loadToken;
    this.abortController?.abort();
    this.abortController = new AbortController();
    if (this.pdfDoc) {
      void this.pdfDoc.destroy();
      this.pdfDoc = null;
    }

    this.loading = true;
    this.errorMessage = '';
    this.numPages = 0;
    this.currentPage = 1;

    try {
      const bytes = await fetchPdfBytes(this.pdf.url, this.abortController.signal);
      if (token !== this.loadToken) return;

      const pdfjsLib = await loadPdfJs();
      if (token !== this.loadToken) return;

      const doc = await pdfjsLib.getDocument({ data: bytes }).promise;
      if (token !== this.loadToken) {
        void doc.destroy();
        return;
      }

      this.pdfjsLib = pdfjsLib;
      this.pdfDoc = doc;
      this.numPages = doc.numPages;
      this.loading = false;

      await this.renderAllPages();
    } catch (error: any) {
      if (error?.name === 'AbortError' || token !== this.loadToken) return;
      this.loading = false;
      this.errorMessage = error?.message || 'Unable to load PDF.';
    }
  }

  private async renderAllPages() {
    const container = this.pagesContainerEl;
    const doc = this.pdfDoc;
    const pdfjsLib = this.pdfjsLib;
    if (!container || !doc || !pdfjsLib) return;

    const token = ++this.renderToken;
    container.innerHTML = '';

    const dpr = typeof window !== 'undefined' ? Math.min(window.devicePixelRatio || 1, 2) : 1;

    for (let pageNumber = 1; pageNumber <= doc.numPages; pageNumber++) {
      if (token !== this.renderToken) return;

      const page = await doc.getPage(pageNumber);
      if (token !== this.renderToken) return;

      const viewport = page.getViewport({ scale: this.zoom });

      const pageWrapper = document.createElement('div');
      pageWrapper.className = 'pdf-page';
      pageWrapper.dataset.pageNumber = String(pageNumber);
      pageWrapper.style.width = `${viewport.width}px`;
      pageWrapper.style.height = `${viewport.height}px`;
      pageWrapper.style.setProperty('--scale-factor', String(viewport.scale));

      const canvas = document.createElement('canvas');
      canvas.className = 'pdf-page-canvas';
      canvas.width = Math.max(1, Math.floor(viewport.width * dpr));
      canvas.height = Math.max(1, Math.floor(viewport.height * dpr));
      canvas.style.width = `${viewport.width}px`;
      canvas.style.height = `${viewport.height}px`;
      pageWrapper.appendChild(canvas);

      const textLayerDiv = document.createElement('div');
      textLayerDiv.className = 'textLayer';
      pageWrapper.appendChild(textLayerDiv);

      const linkLayerDiv = document.createElement('div');
      linkLayerDiv.className = 'linkLayer';
      pageWrapper.appendChild(linkLayerDiv);

      container.appendChild(pageWrapper);

      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.save();
        ctx.scale(dpr, dpr);
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, viewport.width, viewport.height);
        await page.render({ canvasContext: ctx, viewport }).promise;
        ctx.restore();
      }
      if (token !== this.renderToken) return;

      // Render selectable text layer
      try {
        const textContent = await page.getTextContent();
        if (token !== this.renderToken) return;
        const textRenderTask = pdfjsLib.renderTextLayer({
          textContentSource: textContent,
          container: textLayerDiv,
          viewport,
          textDivs: [],
        });
        await textRenderTask.promise;
      } catch {
        // Blank pages or pages without text content can skip text layer cleanly.
      }
      if (token !== this.renderToken) return;

      // Render clickable hyperlink annotations
      try {
        const annotations = await page.getAnnotations();
        if (token !== this.renderToken) return;
        for (const annot of annotations) {
          if (annot?.subtype !== 'Link' || !Array.isArray(annot.rect)) continue;
          const href: string | undefined = annot.url || annot.unsafeUrl;
          if (!href || (!href.startsWith('http://') && !href.startsWith('https://') && !href.startsWith('mailto:'))) {
            continue;
          }
          const rect = viewport.convertToViewportRectangle(annot.rect);
          const left = Math.min(rect[0], rect[2]);
          const top = Math.min(rect[1], rect[3]);
          const width = Math.abs(rect[2] - rect[0]);
          const height = Math.abs(rect[3] - rect[1]);
          if (width <= 0 || height <= 0) continue;

          const link = document.createElement('a');
          link.className = 'pdf-link-annotation';
          link.href = href;
          link.target = '_blank';
          link.rel = 'noopener noreferrer';
          link.title = href;
          link.style.left = `${left}px`;
          link.style.top = `${top}px`;
          link.style.width = `${width}px`;
          link.style.height = `${height}px`;
          linkLayerDiv.appendChild(link);
        }
      } catch {
        // Ignore annotation errors on minimal PDFs.
      }
    }
  }

  private adjustZoom(delta: number) {
    this.setZoom(this.zoom + delta);
  }

  private setZoom(nextZoom: number) {
    const clamped = Math.min(this.maxZoom, Math.max(this.minZoom, Number(nextZoom.toFixed(2))));
    if (clamped === this.zoom) return;
    this.zoom = clamped;
    void this.renderAllPages();
  }

  private scrollToPage(pageNumber: number) {
    const clamped = Math.max(1, Math.min(this.numPages || 1, pageNumber));
    this.currentPage = clamped;
    const pageEl = this.pagesContainerEl?.querySelector<HTMLElement>(`.pdf-page[data-page-number="${clamped}"]`);
    pageEl?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  private handleScroll = () => {
    const scroller = this.scrollerEl;
    const container = this.pagesContainerEl;
    if (!scroller || !container) return;

    const scrollerTop = scroller.getBoundingClientRect().top;
    const pages = Array.from(container.querySelectorAll<HTMLElement>('.pdf-page'));
    let bestPage = 1;
    let bestDist = Infinity;
    for (const pageEl of pages) {
      const dist = Math.abs(pageEl.getBoundingClientRect().top - scrollerTop - 24);
      if (dist < bestDist) {
        bestDist = dist;
        bestPage = Number(pageEl.dataset.pageNumber) || 1;
      }
    }
    if (bestPage !== this.currentPage) {
      this.currentPage = bestPage;
    }
  };

  private handleWheel = (event: WheelEvent) => {
    if (event.ctrlKey || event.metaKey) {
      event.preventDefault();
      this.adjustZoom(event.deltaY < 0 ? this.zoomStep : -this.zoomStep);
    }
  };

  private handleBackdropClick = (event: MouseEvent) => {
    if (event.target === event.currentTarget) {
      this.closeFullscreen.emit();
    }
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

  render() {
    const zoomPercent = Math.round(this.zoom * 100);

    return (
      <div class="fullscreen-backdrop" onClick={this.handleBackdropClick} onWheel={this.handleWheel}>
        <div class="viewer-shell" onClick={e => e.stopPropagation()}>
          <header class="viewer-toolbar">
            <div class="toolbar-left">
              <sl-icon name="file-earmark-pdf-fill" class="toolbar-pdf-icon" aria-hidden="true"></sl-icon>
              <span class="toolbar-title" title={this.pdf?.name}>
                {this.pdf?.name || 'document.pdf'}
              </span>
            </div>

            <div class="toolbar-center">
              {this.numPages > 0 && (
                <div class="toolbar-group">
                  <button
                    class="toolbar-btn"
                    type="button"
                    aria-label="Previous page"
                    disabled={this.currentPage <= 1}
                    onClick={() => this.scrollToPage(this.currentPage - 1)}
                  >
                    <sl-icon name="chevron-left"></sl-icon>
                  </button>
                  <span class="page-counter">
                    Page {this.currentPage} / {this.numPages}
                  </span>
                  <button
                    class="toolbar-btn"
                    type="button"
                    aria-label="Next page"
                    disabled={this.currentPage >= this.numPages}
                    onClick={() => this.scrollToPage(this.currentPage + 1)}
                  >
                    <sl-icon name="chevron-right"></sl-icon>
                  </button>
                </div>
              )}

              <div class="toolbar-group">
                <button
                  class="toolbar-btn"
                  type="button"
                  aria-label="Zoom out"
                  disabled={this.zoom <= this.minZoom}
                  onClick={() => this.adjustZoom(-this.zoomStep)}
                >
                  <sl-icon name="dash-lg"></sl-icon>
                </button>
                <button
                  class="toolbar-zoom-label"
                  type="button"
                  title="Reset zoom"
                  onClick={() => this.setZoom(1.25)}
                >
                  {zoomPercent}%
                </button>
                <button
                  class="toolbar-btn"
                  type="button"
                  aria-label="Zoom in"
                  disabled={this.zoom >= this.maxZoom}
                  onClick={() => this.adjustZoom(this.zoomStep)}
                >
                  <sl-icon name="plus-lg"></sl-icon>
                </button>
              </div>
            </div>

            <div class="toolbar-right">
              <sl-tooltip content="Open in new tab" placement="bottom">
                <button
                  class="toolbar-btn"
                  type="button"
                  aria-label="Open PDF in new tab"
                  disabled={this.busyAction}
                  onClick={this.handleOpenTab}
                >
                  <sl-icon name="box-arrow-up-right"></sl-icon>
                </button>
              </sl-tooltip>
              <sl-tooltip content="Download PDF" placement="bottom">
                <button
                  class="toolbar-btn"
                  type="button"
                  aria-label="Download PDF"
                  disabled={this.busyAction}
                  onClick={this.handleDownload}
                >
                  <sl-icon name="download"></sl-icon>
                </button>
              </sl-tooltip>
              <button
                class="toolbar-btn close-btn"
                type="button"
                aria-label="Close PDF viewer"
                onClick={() => this.closeFullscreen.emit()}
              >
                <sl-icon name="x-lg"></sl-icon>
              </button>
            </div>
          </header>

          <div
            class="viewer-scroller"
            ref={el => (this.scrollerEl = el as HTMLDivElement)}
            onScroll={this.handleScroll}
          >
            {this.loading && (
              <div class="viewer-state">
                <sl-spinner></sl-spinner>
                <span>Loading PDF…</span>
              </div>
            )}
            {!this.loading && this.errorMessage && (
              <div class="viewer-state is-error">
                <sl-icon name="exclamation-triangle" aria-hidden="true"></sl-icon>
                <span>{this.errorMessage}</span>
              </div>
            )}
            <div class="pages-container" ref={el => (this.pagesContainerEl = el as HTMLDivElement)}></div>
          </div>
        </div>
      </div>
    );
  }
}
