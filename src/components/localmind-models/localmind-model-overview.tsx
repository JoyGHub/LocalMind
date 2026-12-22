import { Component, Event, EventEmitter, h } from '@stencil/core';

@Component({
  tag: 'localmind-model-overview',
  styleUrl: 'localmind-model-overview.css',
  shadow: true,
})
export class LocalmindModelOverview {
  @Event({ bubbles: true, composed: true }) closeEvent!: EventEmitter<void>;
  @Event({ bubbles: true, composed: true }) addModelEvent!: EventEmitter<void>;

  render() {
    return (
      <div class="model-overview">
        <div class="header">
          <div class="header-left">
            <div class="icon-box primary">
              <sl-icon name="box"></sl-icon>
            </div>
            <div>
              <div class="main-title">Installed Models</div>
              <div class="sub-title">Manage your Ollama models</div>
            </div>
          </div>
          <sl-icon-button name="x" class="close-btn" onClick={() => this.closeEvent.emit()}></sl-icon-button>
        </div>

        <div class="actions-bar">
          <sl-button variant="primary" class="add-model-btn" onClick={() => this.addModelEvent.emit()}>
            <sl-icon name="plus-lg" slot="prefix"></sl-icon>
            Add model
          </sl-button>
        </div>
      </div>
    );
  }
}
