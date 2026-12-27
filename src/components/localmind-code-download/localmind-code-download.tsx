import { Component, h, Prop } from '@stencil/core';
import { resolveExtensionForLanguage, sanitizeCodeFileName } from '../../utils/code-filename';

@Component({
  tag: 'localmind-code-download',
  styleUrl: 'localmind-code-download.css',
  shadow: true,
})
export class LocalMindCodeDownload {
  @Prop() code!: string;
  @Prop() extension: string = 'txt';
  @Prop() filename?: string;

  private getDownloadFileName(): string {
    const sanitized = this.filename ? sanitizeCodeFileName(this.filename) : null;
    if (sanitized) {
      return sanitized;
    }

    const finalExt = resolveExtensionForLanguage(this.extension || 'txt');
    return `snippet.${finalExt}`;
  }

  downloadCode() {
    const text = decodeURIComponent(this.code);
    const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);

    const a = document.createElement('a');
    a.href = url;
    a.download = this.getDownloadFileName();

    document.body.appendChild(a);
    a.click();

    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }

  render() {
    const downloadName = this.getDownloadFileName();
    return (
      <sl-tooltip content={`Download ${downloadName}`} placement="top" hoist>
        <button
          type="button"
          class="download-btn"
          part="button"
          aria-label={`Download ${downloadName}`}
          onClick={() => this.downloadCode()}
        >
          <sl-icon name="download" aria-hidden="true"></sl-icon>
        </button>
      </sl-tooltip>
    );
  }
}
