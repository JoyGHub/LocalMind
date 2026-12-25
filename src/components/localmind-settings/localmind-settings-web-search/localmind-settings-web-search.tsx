import { Component, h } from '@stencil/core';

@Component({
  tag: 'localmind-settings-web-search',
  styleUrl: 'localmind-settings-web-search.css',
  shadow: true,
})
export class LocalMindSettingsWebSearch {
  render() {
    return (
      <div class="settings-section">
        <div class="settings-header">Web Search</div>
        <localmind-settings-web-search-provider></localmind-settings-web-search-provider>
        <localmind-settings-web-search-defaults></localmind-settings-web-search-defaults>
      </div>
    );
  }
}
