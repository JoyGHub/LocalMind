import { Component, Element, Event, EventEmitter, h, Prop, State } from '@stencil/core';
import { MessageAttachment } from '../../../types/interfaces';
import { renderDiagram, sanitizeDiagramSvg } from '../../../services/diagram.service';
import { getActiveEffectiveTheme, themeService, type EffectiveTheme } from '../../../services/theme.service';
import { downloadSvg } from '../../../utils/diagram-download';

type DiagramAttachment = Extract<MessageAttachment, { type: 'diagram' }>;

let nextDiagramRenderId = 0;

@Component({
  tag: 'localmind-diagram-card',
  styleUrl: 'localmind-diagram-card.css',
  shadow: true,
})
export class LocalMindDiagramCard {
  @Element() el!: HTMLElement;
  @Prop() diagram!: DiagramAttachment;
  @Prop() messageId = '';

  @State() activeTheme: EffectiveTheme = getActiveEffectiveTheme();

  @Event() fullscreenDiagram!: EventEmitter<{ svg: string; title: string; fileName: string }>;

  private lastRenderKey?: string;
  private renderToken = 0;
  private unsubscribeTheme?: () => void;

  componentDidLoad() {
    this.unsubscribeTheme = themeService.subscribe(theme => {
      if (this.activeTheme !== theme) {
        this.activeTheme = theme;
      }
    });
  }

  disconnectedCallback() {
    this.unsubscribeTheme?.();
    this.unsubscribeTheme = undefined;
  }

  componentDidRender() {
    void this.renderSvg();
  }

  private async renderSvg() {
    const container = this.el.shadowRoot?.querySelector<HTMLElement>('.diagram-render');
    if (!container || !this.diagram) {
      this.lastRenderKey = undefined;
      return;
    }

    const renderKey = `${this.messageId}:${this.activeTheme}:${this.diagram.mermaidCode}`;
    if (this.lastRenderKey === renderKey) return;

    this.lastRenderKey = renderKey;
    const token = ++this.renderToken;
    container.textContent = 'Rendering diagram...';

    try {
      const svg = await renderDiagram(this.diagram.mermaidCode, `localmind-diagram-${++nextDiagramRenderId}`);
      if (token !== this.renderToken || !container.isConnected) return;
      container.innerHTML = sanitizeDiagramSvg(svg);
    } catch (error) {
      if (token !== this.renderToken || !container.isConnected) return;
      const message = error instanceof Error ? error.message : String(error);
      container.textContent = `Unable to render diagram: ${message}`;
    }
  }

  private handleOpenFullscreen = () => {
    const svg = this.el.shadowRoot?.querySelector<SVGElement>('.diagram-render svg');
    if (!svg || !this.diagram) return;
    this.fullscreenDiagram.emit({
      svg: svg.outerHTML,
      title: this.diagram.title,
      fileName: this.diagram.title,
    });
  };

  private handleDownload = () => {
    const svg = this.el.shadowRoot?.querySelector<SVGElement>('.diagram-render svg');
    if (!svg || !this.diagram) return;
    downloadSvg(svg.outerHTML, this.diagram.title);
  };

  render() {
    if (!this.diagram) return null;

    return (
      <section class="diagram-card" aria-label={this.diagram.title}>
        <div class="diagram-header">
          <h3 class="diagram-title">{this.diagram.title}</h3>
          <div class="diagram-actions">
            <button
              class="diagram-action-button"
              type="button"
              aria-label="View diagram fullscreen"
              onClick={this.handleOpenFullscreen}
            >
              <sl-icon name="arrows-fullscreen"></sl-icon>
            </button>
            <button
              class="diagram-action-button"
              type="button"
              aria-label="Download diagram as SVG"
              onClick={this.handleDownload}
            >
              <sl-icon name="download"></sl-icon>
            </button>
          </div>
        </div>
        <div class="diagram-render" role="img" aria-label={this.diagram.title}></div>
        <details class="diagram-source">
          <summary>Mermaid source</summary>
          <pre><code>{this.diagram.mermaidCode}</code></pre>
        </details>
      </section>
    );
  }
}
