import { beforeEach, describe, expect, it, jest } from '@jest/globals';

const storage = new Map<string, string>();
const mockLocalStorage = {
  getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => {
    storage.set(key, String(value));
  },
  removeItem: (key: string) => {
    storage.delete(key);
  },
  clear: () => {
    storage.clear();
  },
};

Object.defineProperty(globalThis, 'localStorage', {
  configurable: true,
  value: mockLocalStorage,
});

jest.mock('./theme.service', () => ({
  normalizeThemeMode: (value: unknown) => (value === 'Light' || value === 'System' ? value : 'Dark'),
  themeService: {
    init: jest.fn(),
    applyTheme: jest.fn(),
  },
}));

const { settingsService, settingsState } = require('./settings.service') as typeof import('./settings.service');

describe('settingsService', () => {
  beforeEach(() => {
    storage.clear();
    settingsState.instructions = [];
  });

  it('defaults theme to Dark when no settings are stored', () => {
    settingsService.loadSettings();

    expect(settingsState.theme).toBe('Dark');
  });

  it('trims instructions and drops whitespace-only entries when saving', () => {
    settingsState.instructions = ['  Be concise  ', '   ', '\nUse bullet points\t'];

    settingsService.saveSettings();

    expect(settingsState.instructions).toEqual(['Be concise', 'Use bullet points']);
    const saved = JSON.parse(storage.get(settingsService.storageKey) || '{}');
    expect(saved.instructions).toEqual(['Be concise', 'Use bullet points']);
  });

  it('never writes imageGenApiKeys into localStorage', () => {
    settingsState.imageGenProvider = 'openrouter';
    settingsState.imageGenApiKeys = {
      openrouter: 'sk-or-secret-never-store',
      openai: 'sk-oa-secret',
      gemini: 'gm-secret',
    };

    settingsService.saveSettings();

    const raw = storage.get(settingsService.storageKey) || '{}';
    expect(raw).not.toContain('sk-or-secret-never-store');
    expect(raw).not.toContain('sk-oa-secret');
    expect(raw).not.toContain('gm-secret');
    const saved = JSON.parse(raw);
    expect(saved.imageGenApiKeys).toBeUndefined();
    expect(saved.imageGenProvider).toBe('openrouter');
  });
});
