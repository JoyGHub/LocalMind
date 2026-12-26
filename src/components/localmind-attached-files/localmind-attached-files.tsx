import { Component, Prop, Event, EventEmitter, Watch, h } from '@stencil/core';
import { getIconForFile, formatBytes } from '../../utils/utils';

@Component({
  tag: 'localmind-attached-files',
  styleUrl: 'localmind-attached-files.css',
  shadow: true,
})
export class LocalMindAttachedFiles {
  @Prop() files: File[] = [];
  @Event() removeFileEvent!: EventEmitter<File>;

  private previewUrls = new Map<File, string>();

  componentWillLoad() {
    this.syncPreviewUrls(this.files);
  }

  @Watch('files')
  handleFilesChange(nextFiles: File[]) {
    this.syncPreviewUrls(nextFiles);
  }

  disconnectedCallback() {
    this.revokeAllPreviewUrls();
  }

  private syncPreviewUrls(files?: File[]) {
    const activeFiles = new Set(files ?? []);

    for (const [file, url] of this.previewUrls.entries()) {
      if (!activeFiles.has(file)) {
        if (typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
          URL.revokeObjectURL(url);
        }
        this.previewUrls.delete(file);
      }
    }

    if (typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
      return;
    }

    for (const file of activeFiles) {
      if (file.type?.startsWith('image/') && !this.previewUrls.has(file)) {
        this.previewUrls.set(file, URL.createObjectURL(file));
      }
    }
  }

  private revokeAllPreviewUrls() {
    if (typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
      for (const url of this.previewUrls.values()) {
        URL.revokeObjectURL(url);
      }
    }
    this.previewUrls.clear();
  }

  private getFileExtensionLabel(fileName: string): string | null {
    const trimmed = fileName.trim();
    const lastDot = trimmed.lastIndexOf('.');
    if (lastDot <= 0 || lastDot === trimmed.length - 1) return null;
    const ext = trimmed.slice(lastDot + 1).trim();
    if (!ext || ext.length > 6 || !/^[A-Za-z0-9]+$/.test(ext)) return null;
    return ext.toUpperCase();
  }

  private formatAttachmentMeta(fileName: string, sizeBytes?: number): string {
    const ext = this.getFileExtensionLabel(fileName);
    const sizeText = typeof sizeBytes === 'number' && sizeBytes > 0 ? formatBytes(sizeBytes) : null;
    if (ext && sizeText) return `${ext} · ${sizeText}`;
    if (sizeText) return sizeText;
    if (ext) return ext;
    return 'File';
  }

  handleRemove(file: File) {
    this.removeFileEvent.emit(file);
  }

  render() {
    if (!this.files || this.files.length === 0) return null;

    this.syncPreviewUrls(this.files);

    return (
      <div class="attached-files-container">
        {this.files.map((file, idx) => {
          const isImage = file.type?.startsWith('image/');
          const previewUrl = isImage ? this.previewUrls.get(file) : undefined;

          return (
            <div key={`${file.name}-${file.size}-${file.lastModified}-${idx}`} class="file-card" title={file.name}>
              <div class={{ 'file-icon-container': true, 'image-preview-container': Boolean(previewUrl) }}>
                {previewUrl ? (
                  <img src={previewUrl} alt={file.name} class="image-preview" />
                ) : (
                  <sl-icon name={getIconForFile(file)} class="icon-preview"></sl-icon>
                )}
              </div>

              <div class="file-details">
                <span class="file-name">{file.name}</span>
                <span class="file-size">{this.formatAttachmentMeta(file.name, file.size)}</span>
              </div>

              <sl-tooltip content="Remove" placement="right">
                <button
                  type="button"
                  class="remove-action"
                  aria-label={`Remove ${file.name}`}
                  onClick={() => this.handleRemove(file)}
                >
                  <sl-icon name="x-lg" aria-hidden="true"></sl-icon>
                </button>
              </sl-tooltip>
            </div>
          );
        })}
      </div>
    );
  }
}
