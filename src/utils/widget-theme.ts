import type { EffectiveTheme } from '../services/theme.service';

export const WIDGET_THEME_CSS_VAR_NAMES = [
  '--lm-bg-recessed',
  '--lm-bg-canvas',
  '--lm-bg-surface',
  '--lm-bg-elevated',
  '--lm-bg-hover',
  '--lm-settings-card-bg',
  '--lm-settings-card-border',
  '--lm-settings-card-hover-bg',
  '--lm-settings-control-bg',
  '--lm-settings-control-hover-bg',
  '--lm-settings-control-border',
  '--lm-settings-control-border-hover',
  '--lm-settings-nested-bg',
  '--lm-settings-recessed-bg',
  '--lm-code-bg',
  '--lm-code-header-bg',
  '--lm-code-border',
  '--lm-border-subtle',
  '--lm-border-default',
  '--lm-border-strong',
  '--lm-border-accent',
  '--lm-text-primary',
  '--lm-text-secondary',
  '--lm-text-muted',
  '--lm-text-on-accent',
  '--lm-link-color',
  '--lm-accent-primary',
  '--lm-accent-primary-hover',
  '--lm-accent-primary-active',
  '--lm-accent-text',
  '--lm-accent-soft-bg',
  '--lm-accent-soft-hover',
  '--lm-focus-ring',
  '--lm-status-success',
  '--lm-status-success-text',
  '--lm-status-success-bg',
  '--lm-status-success-border',
  '--lm-status-danger',
  '--lm-status-danger-text',
  '--lm-status-danger-bg',
  '--lm-status-danger-border',
  '--lm-status-warning',
  '--lm-status-warning-text',
  '--lm-status-warning-bg',
  '--lm-status-warning-border',
  '--lm-status-info',
  '--lm-status-info-text',
  '--lm-status-info-bg',
  '--lm-status-info-border',
  '--lm-status-orange',
  '--lm-status-teal',
  '--lm-status-rose',
  '--lm-shadow-subtle',
  '--lm-shadow-card',
  '--lm-scrollbar-thumb',
  '--lm-scrollbar-thumb-hover',
] as const;

const FALLBACK_LIGHT_VARS: Record<string, string> = {
  '--lm-bg-recessed': '#f7f7f8',
  '--lm-bg-canvas': '#ffffff',
  '--lm-bg-surface': '#ffffff',
  '--lm-bg-elevated': '#ffffff',
  '--lm-bg-hover': '#f5f5f5',
  '--lm-settings-card-bg': '#ffffff',
  '--lm-settings-card-border': '#e6e6e9',
  '--lm-settings-control-bg': '#ffffff',
  '--lm-settings-control-hover-bg': '#f5f5f7',
  '--lm-settings-control-border': '#d6d6dc',
  '--lm-settings-recessed-bg': '#efeff2',
  '--lm-code-bg': '#f0f4fa7a',
  '--lm-border-subtle': '#f0f0f0',
  '--lm-border-default': '#e5e5e5',
  '--lm-border-strong': '#d1d1d1',
  '--lm-text-primary': '#1a1a1a',
  '--lm-text-secondary': '#4a4a4a',
  '--lm-text-muted': '#6b6b6b',
  '--lm-text-on-accent': '#ffffff',
  '--lm-accent-primary': '#633cff',
  '--lm-accent-text': '#6d28d9',
  '--lm-accent-soft-bg': '#f5f3ff',
  '--lm-scrollbar-thumb': '#d4d4d8',
  '--lm-scrollbar-thumb-hover': '#a1a1aa',
};

const FALLBACK_DARK_VARS: Record<string, string> = {
  '--lm-bg-recessed': '#151414',
  '--lm-bg-canvas': '#1e1d1c',
  '--lm-bg-surface': '#252423',
  '--lm-bg-elevated': '#2d2b2a',
  '--lm-bg-hover': '#312f2e',
  '--lm-settings-card-bg': '#22211f',
  '--lm-settings-card-border': '#2e2d2b',
  '--lm-settings-control-bg': '#2c2a28',
  '--lm-settings-control-hover-bg': '#34312f',
  '--lm-settings-control-border': '#3d3936',
  '--lm-settings-recessed-bg': '#171615',
  '--lm-code-bg': '#151414',
  '--lm-border-subtle': '#2e2d2b',
  '--lm-border-default': '#3a3836',
  '--lm-border-strong': '#4c4946',
  '--lm-text-primary': '#d4d0ca',
  '--lm-text-secondary': '#a6a19b',
  '--lm-text-muted': '#948f89',
  '--lm-text-on-accent': '#f2f0f7',
  '--lm-accent-primary': '#6e58b5',
  '--lm-accent-text': '#b2a1e8',
  '--lm-accent-soft-bg': 'rgba(178, 161, 232, 0.12)',
  '--lm-scrollbar-thumb': '#3c3a3c',
  '--lm-scrollbar-thumb-hover': '#524f52',
};

export function collectWidgetThemeCssVars(theme: EffectiveTheme): Record<string, string> {
  const fallbacks = theme === 'dark' ? FALLBACK_DARK_VARS : FALLBACK_LIGHT_VARS;
  const result: Record<string, string> = { ...fallbacks };

  if (typeof window === 'undefined' || typeof document === 'undefined' || typeof window.getComputedStyle !== 'function') {
    return result;
  }

  const computed = window.getComputedStyle(document.documentElement);
  for (const name of WIDGET_THEME_CSS_VAR_NAMES) {
    const value = computed.getPropertyValue(name)?.trim();
    if (value) {
      result[name] = value;
    }
  }

  return result;
}
