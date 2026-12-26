export type ThemeMode = 'System' | 'Light' | 'Dark';
export type EffectiveTheme = 'light' | 'dark';

type ThemeChangeListener = (effectiveTheme: EffectiveTheme, mode: ThemeMode) => void;

const DARK_MEDIA_QUERY = '(prefers-color-scheme: dark)';

export function normalizeThemeMode(value: unknown): ThemeMode {
  if (typeof value !== 'string') return 'Dark';
  const normalized = value.trim().toLowerCase();
  if (normalized === 'dark') return 'Dark';
  if (normalized === 'light') return 'Light';
  if (normalized === 'system') return 'System';
  return 'Dark';
}

export function resolveEffectiveTheme(mode: ThemeMode): EffectiveTheme {
  if (mode === 'Dark') return 'dark';
  if (mode === 'Light') return 'light';
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    return window.matchMedia(DARK_MEDIA_QUERY).matches ? 'dark' : 'light';
  }
  return 'light';
}

export function getActiveEffectiveTheme(): EffectiveTheme {
  if (typeof document !== 'undefined') {
    const attr = document.documentElement?.getAttribute('data-theme');
    if (attr === 'dark' || attr === 'light') {
      return attr;
    }
    if (document.documentElement?.classList.contains('sl-theme-dark')) {
      return 'dark';
    }
  }
  return 'light';
}

class ThemeService {
  private currentMode: ThemeMode = 'Dark';
  private mediaQueryList: MediaQueryList | null = null;
  private listeners = new Set<ThemeChangeListener>();

  private handleMediaChange = () => {
    if (this.currentMode === 'System') {
      this.applyTheme('System');
    }
  };

  init(initialMode: unknown) {
    this.ensureMediaListener();
    this.applyTheme(initialMode);
  }

  private ensureMediaListener() {
    if (this.mediaQueryList || typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return;
    }
    const mql = window.matchMedia(DARK_MEDIA_QUERY);
    this.mediaQueryList = mql;
    if (typeof mql.addEventListener === 'function') {
      mql.addEventListener('change', this.handleMediaChange);
    } else if (typeof mql.addListener === 'function') {
      mql.addListener(this.handleMediaChange);
    }
  }

  applyTheme(modeInput: unknown): EffectiveTheme {
    const mode = normalizeThemeMode(modeInput);
    this.currentMode = mode;
    const effective = resolveEffectiveTheme(mode);

    if (typeof document !== 'undefined' && document.documentElement) {
      const root = document.documentElement;
      const isDark = effective === 'dark';
      if (isDark) {
        root.classList.add('sl-theme-dark');
        root.classList.remove('sl-theme-light');
      } else {
        root.classList.remove('sl-theme-dark');
        root.classList.add('sl-theme-light');
      }
      root.setAttribute('data-theme', effective);
      root.style.colorScheme = effective;

      // Clear any stale theme class from body so html remains the single source of truth
      if (document.body) {
        document.body.classList.remove('sl-theme-dark', 'sl-theme-light');
      }
    }

    this.listeners.forEach(listener => listener(effective, mode));
    return effective;
  }

  subscribe(listener: ThemeChangeListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  destroy() {
    if (!this.mediaQueryList) return;
    if (typeof this.mediaQueryList.removeEventListener === 'function') {
      this.mediaQueryList.removeEventListener('change', this.handleMediaChange);
    } else if (typeof this.mediaQueryList.removeListener === 'function') {
      this.mediaQueryList.removeListener(this.handleMediaChange);
    }
    this.mediaQueryList = null;
  }
}

export const themeService = new ThemeService();
