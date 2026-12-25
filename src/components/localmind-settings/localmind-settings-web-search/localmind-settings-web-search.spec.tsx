import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { newSpecPage } from '@stencil/core/testing';

jest.mock('../../../services/settings.service', () => {
  const state = {
    webSearchProvider: 'tavily',
    webSearchApiKeys: { tavily: '', brave: '', serper: '', searxng: '', duckduckgo: '' },
    webSearchSearxngEndpoint: 'http://localhost:8080',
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

jest.mock('../../../services/searxng.service', () => ({
  searxngService: {
    getStatus: () =>
      Promise.resolve({
        installed: false,
        running: false,
        instanceUrl: 'http://127.0.0.1:8888',
        port: 8888,
        installPath: 'modules/searxng',
        version: null,
        installedAt: null,
        installState: { status: 'idle', stage: 'idle', percent: 0, message: '' },
      }),
    install: async () => ({ installed: true, running: true }),
    uninstall: async () => {},
    start: async () => ({ installed: true, running: true }),
    stop: async () => ({ installed: true, running: false }),
  },
}));

import { settingsService, settingsState } from '../../../services/settings.service';
import { webSearchService } from '../../../services/web-search.service';
import { LocalMindSettingsWebSearch } from './localmind-settings-web-search';
import { LocalMindSettingsWebSearchDefaults } from './localmind-settings-web-search-defaults';
import { LocalMindSettingsWebSearchProvider } from './localmind-settings-web-search-provider';

describe('localmind-settings-web-search', () => {
  beforeEach(() => {
    Object.assign(settingsState, {
      webSearchProvider: 'tavily',
      webSearchApiKeys: { tavily: '', brave: '', serper: '', searxng: '', duckduckgo: '' },
      webSearchSearxngEndpoint: 'http://localhost:8080',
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
    expect(providerPanel.textContent).toContain('Managed Local SearXNG');
    expect(providerPanel.textContent).toContain('Install & Start');
  });

  it('renders keyless connection row for DuckDuckGo without API key or SearXNG manager', async () => {
    settingsState.webSearchProvider = 'duckduckgo';
    const page = await newSpecPage({
      components: [LocalMindSettingsWebSearch, LocalMindSettingsWebSearchProvider, LocalMindSettingsWebSearchDefaults],
      html: '<localmind-settings-web-search></localmind-settings-web-search>',
    });

    const providerPanel = page.root!.shadowRoot!.querySelector('localmind-settings-web-search-provider')!.shadowRoot!;
    expect(providerPanel.querySelector('sl-input[type="password"]')).toBeNull();
    expect(providerPanel.querySelector('.engine-card')).toBeNull();
    expect(providerPanel.textContent).toContain('requires no API key');

    jest.spyOn(webSearchService, 'search').mockResolvedValue({
      query: 'LocalMind web search connection test',
      source: 'DuckDuckGo',
      results: [{ title: 'OK', url: 'https://duckduckgo.com', snippet: '' }],
    } as any);
    (providerPanel.querySelector('.connection-control sl-button') as HTMLElement).click();
    await page.waitForChanges();
    await page.waitForChanges();

    const connectionControl = providerPanel.querySelector('.connection-control')!;
    expect(connectionControl.querySelector('.setting-feedback.success')?.textContent).toContain('DuckDuckGo connection succeeded.');
    expect(connectionControl.querySelector('sl-button')).not.toBeNull();
  });

  it('persists search defaults and resets all default controls', async () => {
    const page = await newSpecPage({
      components: [LocalMindSettingsWebSearch, LocalMindSettingsWebSearchProvider, LocalMindSettingsWebSearchDefaults],
      html: '<localmind-settings-web-search></localmind-settings-web-search>',
    });

    const defaultsPanel = page.root!.shadowRoot!.querySelector('localmind-settings-web-search-defaults')!.shadowRoot!;
    const switches = defaultsPanel.querySelectorAll('sl-switch');
    (switches[0] as HTMLElement & { checked: boolean }).checked = false;
    switches[0].dispatchEvent(new CustomEvent('sl-change', { bubbles: true }));

    const selects = defaultsPanel.querySelectorAll('sl-select');
    (selects[1] as HTMLElement & { value: string }).value = '8';
    selects[1].dispatchEvent(new CustomEvent('sl-change', { bubbles: true }));
    await page.waitForChanges();

    expect(settingsState.webSearchIncludeAiAnswer).toBe(false);
    expect(settingsState.webSearchMaxResults).toBe(8);

    const resetButtons = Array.from(defaultsPanel.querySelectorAll<HTMLElement>('sl-icon-button.reset-default-btn'));
    expect(resetButtons).toHaveLength(6);
    resetButtons.forEach(btn => btn.click());

    expect(settingsService.updateSetting).toHaveBeenCalledWith('webSearchIncludeAiAnswer', true);
    expect(settingsService.updateSetting).toHaveBeenCalledWith('webSearchDepth', 'basic');
    expect(settingsService.updateSetting).toHaveBeenCalledWith('webSearchMaxResults', 5);
    expect(settingsService.updateSetting).toHaveBeenCalledWith('webSearchTimeRange', 'any');
    expect(settingsService.updateSetting).toHaveBeenCalledWith('webSearchIncludeDomains', '');
    expect(settingsService.updateSetting).toHaveBeenCalledWith('webSearchExcludeDomains', '');
  });
});
