import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { newSpecPage } from '@stencil/core/testing';

jest.mock('../../../services/settings.service', () => {
  const state = {
    webSearchProvider: 'tavily',
    webSearchApiKeys: { tavily: '', brave: '', serper: '', searxng: '', duckduckgo: '' },
    webSearchSearxngEndpoint: 'http://localhost:8080',
    webSearchEnabledByDefault: false,
    webSearchIncludeAiAnswer: true,
    webSearchDepth: 'basic',
    webSearchMaxResults: 5,
    webSearchTimeRange: 'any',
    webSearchIncludeDomains: '',
    webSearchExcludeDomains: '',
  };
  return {
    settingsState: state,
    settingsService: {
      updateSetting: jest.fn((key: string, value: unknown) => {
        (state as Record<string, unknown>)[key] = value;
      }),
      discardUnsavedChanges: jest.fn(),
    },
  };
});

import { settingsState } from '../../../services/settings.service';
import { LocalMindSettingsWebSearch } from './localmind-settings-web-search';
import { LocalMindSettingsWebSearchDefaults } from './localmind-settings-web-search-defaults';
import { LocalMindSettingsWebSearchProvider } from './localmind-settings-web-search-provider';

describe('localmind-settings-web-search', () => {
  beforeEach(() => {
    Object.assign(settingsState, {
      webSearchProvider: 'tavily',
      webSearchApiKeys: { tavily: '', brave: '', serper: '', searxng: '', duckduckgo: '' },
      webSearchSearxngEndpoint: 'http://localhost:8080',
      webSearchEnabledByDefault: false,
      webSearchIncludeAiAnswer: true,
      webSearchDepth: 'basic',
      webSearchMaxResults: 5,
      webSearchTimeRange: 'any',
      webSearchIncludeDomains: '',
      webSearchExcludeDomains: '',
    });
    jest.clearAllMocks();
  });

  it('renders every available provider and persists provider credentials in settings state', async () => {
    const page = await newSpecPage({
      components: [LocalMindSettingsWebSearch, LocalMindSettingsWebSearchProvider, LocalMindSettingsWebSearchDefaults],
      html: '<localmind-settings-web-search></localmind-settings-web-search>',
    });

    const providerPanel = page.root!.shadowRoot!.querySelector('localmind-settings-web-search-provider')!.shadowRoot!;
    const options = Array.from(providerPanel.querySelectorAll('sl-option'));
    expect(options).toHaveLength(5);
    expect(providerPanel.textContent).toContain('DuckDuckGo');

    const keyInput = providerPanel.querySelector('sl-input[type="password"]') as HTMLInputElement;
    keyInput.value = 'tvly-test-123';
    keyInput.dispatchEvent(new CustomEvent('sl-input', { bubbles: true }));
    await page.waitForChanges();

    expect(settingsState.webSearchApiKeys.tavily).toBe('tvly-test-123');
    expect(providerPanel.textContent).toContain('Key entered');

    const providerSelect = providerPanel.querySelector('sl-select') as HTMLElement & { value: string };
    providerSelect.value = 'searxng';
    providerSelect.dispatchEvent(new CustomEvent('sl-change', { bubbles: true }));
    await page.waitForChanges();

    expect(settingsState.webSearchProvider).toBe('searxng');
    expect(providerPanel.textContent).toContain('Instance URL');
    expect(providerPanel.textContent).toContain('Optional Auth / Bearer Token');
  });

  it('persists default search controls and makes them available to new chats', async () => {
    const page = await newSpecPage({
      components: [LocalMindSettingsWebSearch, LocalMindSettingsWebSearchProvider, LocalMindSettingsWebSearchDefaults],
      html: '<localmind-settings-web-search></localmind-settings-web-search>',
    });

    const defaultsPanel = page.root!.shadowRoot!.querySelector('localmind-settings-web-search-defaults')!.shadowRoot!;
    const switches = defaultsPanel.querySelectorAll('sl-switch');
    (switches[0] as HTMLElement & { checked: boolean }).checked = true;
    switches[0].dispatchEvent(new CustomEvent('sl-change', { bubbles: true }));

    const selects = defaultsPanel.querySelectorAll('sl-select');
    (selects[1] as HTMLElement & { value: string }).value = '8';
    selects[1].dispatchEvent(new CustomEvent('sl-change', { bubbles: true }));
    await page.waitForChanges();

    expect(settingsState.webSearchEnabledByDefault).toBe(true);
    expect(settingsState.webSearchMaxResults).toBe(8);
  });
});
