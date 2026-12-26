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
});
