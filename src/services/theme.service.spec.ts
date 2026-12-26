import { readFileSync } from 'fs';
import { resolve } from 'path';
import { afterEach, describe, expect, it, jest } from '@jest/globals';
import { normalizeThemeMode, resolveEffectiveTheme, themeService } from './theme.service';

const themeInitScript = readFileSync(resolve(__dirname, '../assets/theme-init.js'), 'utf8');

describe('theme.service', () => {
  const originalMatchMedia = window.matchMedia;
  const originalLocalStorage = globalThis.localStorage;

  afterEach(() => {
    themeService.destroy();
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      configurable: true,
      value: originalMatchMedia,
    });
    Object.defineProperty(globalThis, 'localStorage', {
      writable: true,
      configurable: true,
      value: originalLocalStorage,
    });
    document.documentElement.className = '';
    document.documentElement.removeAttribute('data-theme');
    document.documentElement.style.colorScheme = '';
    document.body.className = '';
  });

  it('normalizes mixed-case and invalid theme values', () => {
    expect(normalizeThemeMode('dark')).toBe('Dark');
    expect(normalizeThemeMode(' DARK ')).toBe('Dark');
    expect(normalizeThemeMode('light')).toBe('Light');
    expect(normalizeThemeMode('system')).toBe('System');
    expect(normalizeThemeMode('unknown')).toBe('Dark');
    expect(normalizeThemeMode(undefined)).toBe('Dark');
  });

  it('resolves effective theme using prefers-color-scheme when set to System', () => {
    const mockMql = {
      matches: true,
      addEventListener: jest.fn(),
      removeEventListener: jest.fn(),
    };
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      configurable: true,
      value: jest.fn(() => mockMql),
    });

    expect(resolveEffectiveTheme('System')).toBe('dark');
    expect(resolveEffectiveTheme('Light')).toBe('light');
    expect(resolveEffectiveTheme('Dark')).toBe('dark');

    mockMql.matches = false;
    expect(resolveEffectiveTheme('System')).toBe('light');
  });

  it('applies sl-theme-dark, data-theme, and color-scheme on documentElement and clears stale body classes', () => {
    document.body.classList.add('sl-theme-light');

    themeService.applyTheme('dark');
    expect(document.documentElement.classList.contains('sl-theme-dark')).toBe(true);
    expect(document.documentElement.classList.contains('sl-theme-light')).toBe(false);
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
    expect(document.documentElement.style.colorScheme).toBe('dark');
    expect(document.body.classList.contains('sl-theme-light')).toBe(false);

    themeService.applyTheme('Light');
    expect(document.documentElement.classList.contains('sl-theme-dark')).toBe(false);
    expect(document.documentElement.classList.contains('sl-theme-light')).toBe(true);
    expect(document.documentElement.getAttribute('data-theme')).toBe('light');
    expect(document.documentElement.style.colorScheme).toBe('light');
  });

  it('syncs live when OS color scheme changes while mode is System', () => {
    let changeHandler: (() => void) | undefined;
    const mockMql = {
      matches: false,
      addEventListener: jest.fn((event: string, cb: () => void) => {
        if (event === 'change') changeHandler = cb;
      }),
      removeEventListener: jest.fn(),
    };
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      configurable: true,
      value: jest.fn(() => mockMql),
    });

    themeService.init('System');
    expect(document.documentElement.getAttribute('data-theme')).toBe('light');

    mockMql.matches = true;
    changeHandler?.();
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
    expect(document.documentElement.classList.contains('sl-theme-dark')).toBe(true);

    // Explicit Light mode should ignore OS changes
    themeService.applyTheme('Light');
    expect(document.documentElement.getAttribute('data-theme')).toBe('light');
    mockMql.matches = true;
    changeHandler?.();
    expect(document.documentElement.getAttribute('data-theme')).toBe('light');
  });

  it('initializes dark theme on first launch via theme-init.js even when OS prefers light', () => {
    const storage = new Map<string, string>();
    Object.defineProperty(globalThis, 'localStorage', {
      writable: true,
      configurable: true,
      value: {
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
      },
    });
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      configurable: true,
      value: jest.fn(() => ({ matches: false })),
    });

    new Function(themeInitScript)();
    expect(document.documentElement.classList.contains('sl-theme-dark')).toBe(true);
    expect(document.documentElement.classList.contains('sl-theme-light')).toBe(false);
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
    expect(document.documentElement.style.colorScheme).toBe('dark');

    storage.set('localmind_user_settings', JSON.stringify({ theme: 'Light' }));
    new Function(themeInitScript)();
    expect(document.documentElement.classList.contains('sl-theme-light')).toBe(true);
    expect(document.documentElement.getAttribute('data-theme')).toBe('light');

    storage.set('localmind_user_settings', JSON.stringify({ theme: 'System' }));
    new Function(themeInitScript)();
    expect(document.documentElement.classList.contains('sl-theme-light')).toBe(true);
    expect(document.documentElement.getAttribute('data-theme')).toBe('light');

    storage.set('localmind_user_settings', '{invalid-json');
    new Function(themeInitScript)();
    expect(document.documentElement.classList.contains('sl-theme-dark')).toBe(true);
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');

    Object.defineProperty(globalThis, 'localStorage', {
      writable: true,
      configurable: true,
      value: {
        getItem: () => {
          throw new Error('storage blocked');
        },
      },
    });
    new Function(themeInitScript)();
    expect(document.documentElement.classList.contains('sl-theme-dark')).toBe(true);
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
  });
});
