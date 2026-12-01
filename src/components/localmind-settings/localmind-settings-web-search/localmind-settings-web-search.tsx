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
        <div class="section-header">
          <div>
            <div class="settings-header">Web Search</div>
            <div class="settings-subtext">Choose a search provider and configure credentials and default search behavior.</div>
          </div>
        </div>
        <localmind-settings-web-search-provider></localmind-settings-web-search-provider>
        <localmind-settings-web-search-defaults></localmind-settings-web-search-defaults>
      </div>
    );
  }
}
