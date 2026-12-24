import { Component, h, Listen, Method, Prop } from '@stencil/core';

@Component({
  tag: 'localmind-search-conversations-modal',
  styleUrl: 'localmind-search-conversations-modal.css',
  shadow: true,
})
export class LocalMindSearchConversationsModal {
  @Prop({ mutable: true, reflect: true }) open: boolean = false;

  isMouseDownOnBackdrop: boolean = false;

  @Method()
  async show() {
    this.open = true;
  }

  @Method()
  async hide() {
    this.open = false;
  }

  @Listen('keydown', { target: 'window' })
  handleKeyDown(event: KeyboardEvent) {
    if (this.open && event.key === 'Escape') {
      event.preventDefault();
      this.hide();
    }
  }

  handleMouseDown(event: MouseEvent) {
    this.isMouseDownOnBackdrop = (event.target as HTMLElement).classList.contains('backdrop');
  }

  handleMouseUp(event: MouseEvent) {
    if (this.isMouseDownOnBackdrop && (event.target as HTMLElement).classList.contains('backdrop')) {
      this.hide();
    }
    this.isMouseDownOnBackdrop = false;
  }

  render() {
    if (!this.open) return null;

    return (
      <div class="backdrop modal-backdrop-enter" onMouseDown={event => this.handleMouseDown(event)} onMouseUp={event => this.handleMouseUp(event)}>
        <section class="modal-card modal-surface-enter" role="dialog" aria-modal="true" aria-labelledby="search-conversations-title">
          <div class="modal-header">
            <h2 id="search-conversations-title">Search Conversations</h2>
            <sl-icon-button name="x-lg" label="Close" onClick={() => this.hide()}></sl-icon-button>
          </div>
          <div class="modal-body"></div>
        </section>
      </div>
    );
  }
}
