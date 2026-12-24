import { Component, Event, EventEmitter, h, Prop, State, Watch } from '@stencil/core';

@Component({
  tag: 'localmind-user-message-edit',
  styleUrl: 'localmind-user-message-edit.css',
  shadow: true,
})
export class LocalMindUserMessageEdit {
  @Prop() initialContent = '';
  @Prop() hasAttachments = false;

  @State() draft = '';

  @Event() saveEdit!: EventEmitter<string>;
  @Event() cancelEdit!: EventEmitter<void>;

  private textareaEl?: HTMLElement & { value?: string };

  componentWillLoad() {
    this.draft = this.initialContent;
  }

  @Watch('initialContent')
  handleInitialContentChange(value: string) {
    this.draft = value;
  }

  disconnectedCallback() {
    if (this.textareaEl) {
      this.textareaEl.removeEventListener('sl-input', this.handleInput);
      this.textareaEl = undefined;
    }
  }

  private registerTextarea = (el: Element | undefined) => {
    const textarea = el as (HTMLElement & { value?: string }) | undefined;
    if (this.textareaEl === textarea) return;
    if (this.textareaEl) {
      this.textareaEl.removeEventListener('sl-input', this.handleInput);
    }
    this.textareaEl = textarea;
    if (this.textareaEl) {
      this.textareaEl.addEventListener('sl-input', this.handleInput);
    }
  };

  private handleInput = (event: Event) => {
    const target = event.target as HTMLTextAreaElement & { value?: string };
    this.draft = target?.value ?? '';
  };

  private handleCancel = () => {
    this.cancelEdit.emit();
  };

  private handleSave = () => {
    const rawValue = this.textareaEl?.value ?? this.draft;
    const trimmed = rawValue.trim();
    if (!trimmed && !this.hasAttachments) return;
    this.saveEdit.emit(trimmed);
  };

  private handleKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      this.handleCancel();
    } else if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      this.handleSave();
    }
  };

  render() {
    const canSave = Boolean(this.draft.trim() || this.hasAttachments);

    return (
      <div class="user-edit-container">
        <sl-textarea
          class="user-edit-textarea"
          resize="auto"
          rows={2}
          value={this.draft}
          ref={this.registerTextarea}
          onKeyDown={this.handleKeyDown}
        ></sl-textarea>
        <div class="user-edit-actions">
          <sl-button size="small" variant="default" onClick={this.handleCancel}>
            Cancel
          </sl-button>
          <sl-button size="small" variant="primary" disabled={!canSave} onClick={this.handleSave}>
            Save &amp; Regenerate
          </sl-button>
        </div>
      </div>
    );
  }
}
