import { describe, expect, it } from '@jest/globals';
import { newSpecPage } from '@stencil/core/testing';
import { LocalMindSettingsWebSearch } from './localmind-settings-web-search';

describe('localmind-settings-web-search', () => {
  it('renders Tavily by default and updates API key and provider fields via sl-change and sl-input', async () => {
    const page = await newSpecPage({
      components: [LocalMindSettingsWebSearch],
      html: '<localmind-settings-web-search></localmind-settings-web-search>',
    });

    expect(page.root!.shadowRoot!.textContent).toContain('Tavily');
    expect(page.root!.shadowRoot!.textContent).toContain('Active Provider');

    const keyInput = page.root!.shadowRoot!.querySelector('sl-input[type="password"]') as HTMLInputElement;
    expect(keyInput).not.toBeNull();
    keyInput.value = 'tvly-test-123';
    keyInput.dispatchEvent(new CustomEvent('sl-input', { bubbles: true }));
    await page.waitForChanges();

    expect(page.rootInstance.apiKeys.tavily).toBe('tvly-test-123');
    expect(page.root!.shadowRoot!.textContent).toContain('Key entered');

    const providerSelect = page.root!.shadowRoot!.querySelector('.provider-controls-grid sl-select') as HTMLSelectElement;
    providerSelect.value = 'searxng';
    providerSelect.dispatchEvent(new CustomEvent('sl-change', { bubbles: true }));
    await page.waitForChanges();

    expect(page.rootInstance.selectedProvider).toBe('searxng');
    expect(page.root!.shadowRoot!.textContent).toContain('Instance URL');

    providerSelect.value = 'duckduckgo';
    providerSelect.dispatchEvent(new CustomEvent('sl-change', { bubbles: true }));
    await page.waitForChanges();

    expect(page.root!.shadowRoot!.textContent).toContain('does not require an API key');
  });
});
