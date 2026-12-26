import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { normalizeSearxngEndpoint, settingsService, settingsState } from './settings.service';
import { secretsService } from './secrets.service';

describe('Settings secret storage & SearXNG endpoint validation (Reports 07 & 10)', () => {
  const store: Record<string, string> = {};
  const originalLocalStorage = globalThis.localStorage;

  beforeEach(() => {
    for (const key of Object.keys(store)) delete store[key];
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: {
        getItem: (k: string) => (k in store ? store[k] : null),
        setItem: (k: string, v: string) => {
          store[k] = String(v);
        },
        removeItem: (k: string) => {
          delete store[k];
        },
      },
    });
  });

  afterEach(() => {
    jest.restoreAllMocks();
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: originalLocalStorage,
    });
  });

  it('never writes raw API keys into localStorage when saving settings', () => {
    const saveSecretsSpy = jest.spyOn(secretsService, 'saveSecrets').mockResolvedValue(true);

    settingsService.updateSetting('ollamaCloudApiKey', 'olc-secret-1234');
    settingsService.updateSetting('serpapiApiKey', 'serp-secret-5678');
    settingsService.updateSetting('webSearchApiKeys', {
      tavily: 'tvly-secret-9999',
      brave: '',
      serper: '',
      searxng: '',
      duckduckgo: '',
    });

    settingsService.saveSettings();

    const persisted = store['localmind_user_settings'] || '';
    expect(persisted).toBeTruthy();
    expect(persisted).not.toContain('olc-secret-1234');
    expect(persisted).not.toContain('serp-secret-5678');
    expect(persisted).not.toContain('tvly-secret-9999');

    const parsed = JSON.parse(persisted);
    expect(parsed.ollamaCloudApiKey).toBeUndefined();
    expect(parsed.serpapiApiKey).toBeUndefined();
    expect(parsed.webSearchApiKeys).toBeUndefined();

    expect(saveSecretsSpy).toHaveBeenCalledWith({
      ollama_cloud_api_key: 'olc-secret-1234',
      serpapi_api_key: 'serp-secret-5678',
      web_search_tavily: 'tvly-secret-9999',
    });
  });

  it('migrates legacy plaintext keys out of localStorage on loadSettings', async () => {
    const saveSecretsSpy = jest.spyOn(secretsService, 'saveSecrets').mockResolvedValue(true);
    store['localmind_user_settings'] = JSON.stringify({
      theme: 'Dark',
      ollamaCloudApiKey: 'legacy-ollama-key',
      serpapiApiKey: 'legacy-serp-key',
      webSearchApiKeys: { brave: 'legacy-brave-key' },
    });

    settingsService.loadSettings();
    await Promise.resolve();

    expect(settingsState.ollamaCloudApiKey).toBe('');
    expect(settingsState.serpapiApiKey).toBe('');
    expect(settingsState.webSearchApiKeys.brave).toBe('');
    expect(saveSecretsSpy).toHaveBeenCalledWith({
      ollama_cloud_api_key: 'legacy-ollama-key',
      serpapi_api_key: 'legacy-serp-key',
      web_search_brave: 'legacy-brave-key',
    });
    expect(store['localmind_user_settings']).not.toContain('legacy-ollama-key');
    expect(store['localmind_user_settings']).not.toContain('legacy-serp-key');
    expect(store['localmind_user_settings']).not.toContain('legacy-brave-key');
  });

  it('validates webSearchSearxngEndpoint and falls back on unsafe schemes or credentials', () => {
    expect(normalizeSearxngEndpoint('http://127.0.0.1:8888/')).toBe('http://127.0.0.1:8888');
    expect(normalizeSearxngEndpoint('https://searx.example.com')).toBe('https://searx.example.com');
    expect(normalizeSearxngEndpoint('javascript:alert(1)')).toBe('http://localhost:8080');
    expect(normalizeSearxngEndpoint('http://user:pass@localhost:8888')).toBe('http://localhost:8080');
    expect(normalizeSearxngEndpoint('http://localhost:8888/search?q=1')).toBe('http://localhost:8080');
    expect(normalizeSearxngEndpoint('not a url')).toBe('http://localhost:8080');
  });
});
