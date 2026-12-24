import { Component, h, Method, State } from '@stencil/core';
import { settingsService, settingsState } from '../../../services/settings.service';
import { t } from '../../../services/i18n.service';
import { normalizeThemeMode, type ThemeMode } from '../../../services/theme.service';
import { LocalMindSettings } from '../../../types/interfaces';

interface ThemeOption {
  value: ThemeMode;
  labelKey: 'themeModeSystem' | 'themeModeLight' | 'themeModeDark';
  descriptionKey: 'themeModeSystemDesc' | 'themeModeLightDesc' | 'themeModeDarkDesc';
  previewClass: string;
}

const THEME_OPTIONS: ThemeOption[] = [
  {
    value: 'System',
    labelKey: 'themeModeSystem',
    descriptionKey: 'themeModeSystemDesc',
    previewClass: 'preview-system',
  },
  {
    value: 'Light',
    labelKey: 'themeModeLight',
    descriptionKey: 'themeModeLightDesc',
    previewClass: 'preview-light',
  },
  {
    value: 'Dark',
    labelKey: 'themeModeDark',
    descriptionKey: 'themeModeDarkDesc',
    previewClass: 'preview-dark',
  },
];

@Component({
  tag: 'localmind-settings-appearance',
  styleUrl: 'localmind-settings-appearance.css',
  shadow: true,
})
export class LocalMindSettingsAppearance {
  @State() formValues: Partial<LocalMindSettings> = {};

  accentColorPickerEl?: HTMLElement & { value: string };

  componentWillLoad() {
    this.formValues = {
      theme: normalizeThemeMode(settingsState.theme),
      accentColor: settingsState.accentColor || '#4f46e5',
    };
  }

  componentDidLoad() {
    this.accentColorPickerEl?.addEventListener('sl-input', this.handleAccentColorEvent);
    this.accentColorPickerEl?.addEventListener('sl-change', this.handleAccentColorEvent);
  }

  disconnectedCallback() {
    this.accentColorPickerEl?.removeEventListener('sl-input', this.handleAccentColorEvent);
    this.accentColorPickerEl?.removeEventListener('sl-change', this.handleAccentColorEvent);
  }

  handleAccentColorEvent = () => {
    const color = this.accentColorPickerEl?.value;

    if (!color || color === this.formValues.accentColor) {
      return;
    }

    this.handleSettingChange('accentColor', color);
  };

  handleThemeSelect(theme: ThemeMode) {
    this.handleSettingChange('theme', theme);
  }

  handleThemeKeyDown(event: KeyboardEvent, index: number) {
    let nextIndex = index;
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
      nextIndex = (index + 1) % THEME_OPTIONS.length;
    } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
      nextIndex = (index - 1 + THEME_OPTIONS.length) % THEME_OPTIONS.length;
    } else {
      return;
    }

    event.preventDefault();
    const nextOption = THEME_OPTIONS[nextIndex];
    this.handleThemeSelect(nextOption.value);
    const group = (event.currentTarget as HTMLElement).parentElement;
    const buttons = group?.querySelectorAll<HTMLButtonElement>('.theme-card');
    buttons?.[nextIndex]?.focus();
  }

  handleSettingChange<K extends keyof LocalMindSettings>(key: K, value: LocalMindSettings[K]) {
    this.formValues = { ...this.formValues, [key]: value };
    settingsService.updateSetting(key, value);
  }

  @Method()
  async commitCurrentValues() {
    const values: Partial<LocalMindSettings> = {
      theme: normalizeThemeMode(this.formValues.theme ?? settingsState.theme),
      accentColor: this.accentColorPickerEl?.value ?? this.formValues.accentColor ?? '#4f46e5',
    };

    this.formValues = values;

    Object.entries(values).forEach(([key, value]) => {
      settingsService.updateSetting(key as keyof LocalMindSettings, value as never);
    });

    return values;
  }

  renderPreviewHalf(variant: 'light' | 'dark') {
    return (
      <div class={`preview-pane ${variant}`} aria-hidden="true">
        <div class="preview-sidebar">
          <span class="preview-accent-btn"></span>
          <span class="preview-nav-line"></span>
          <span class="preview-nav-line short"></span>
          <span class="preview-nav-line"></span>
        </div>
        <div class="preview-canvas">
          <span class="preview-bubble user"></span>
          <span class="preview-bubble assistant"></span>
          <span class="preview-bubble assistant short"></span>
          <div class="preview-composer">
            <span class="preview-composer-line"></span>
            <span class="preview-composer-dot"></span>
          </div>
        </div>
      </div>
    );
  }

  renderThemePreview(option: ThemeOption) {
    if (option.value === 'System') {
      return (
        <div class={`theme-preview ${option.previewClass}`}>
          {this.renderPreviewHalf('light')}
          <div class="preview-split-dark">{this.renderPreviewHalf('dark')}</div>
        </div>
      );
    }

    return (
      <div class={`theme-preview ${option.previewClass}`}>
        {this.renderPreviewHalf(option.value === 'Dark' ? 'dark' : 'light')}
      </div>
    );
  }

  render() {
    const locale = settingsState.language || 'English';
    const selectedTheme = normalizeThemeMode(this.formValues.theme ?? settingsState.theme);
    const accentColor = this.formValues.accentColor || '#4f46e5';

    return (
      <div class="settings-section">
        <div class="settings-header">{t('tabAppearance', locale)}</div>

        <div class="settings-grid">
          <div class="setting-card">
            <div class="setting-info">
              <div class="setting-title">{t('settingTitleTheme', locale)}</div>
              <div class="setting-description">{t('settingDescriptionTheme', locale)}</div>
            </div>

            <div class="setting-control">
              <div class="theme-cards" role="radiogroup" aria-label={t('settingTitleTheme', locale)}>
                {THEME_OPTIONS.map((option, index) => {
                  const isActive = selectedTheme === option.value;
                  return (
                    <button
                      type="button"
                      role="radio"
                      aria-checked={isActive ? 'true' : 'false'}
                      tabIndex={isActive ? 0 : -1}
                      class={{ 'theme-card': true, active: isActive }}
                      onClick={() => this.handleThemeSelect(option.value)}
                      onKeyDown={event => this.handleThemeKeyDown(event, index)}
                    >
                      {this.renderThemePreview(option)}
                      <div class="theme-card-footer">
                        <div class="theme-card-copy">
                          <span class="theme-card-title">{t(option.labelKey, locale)}</span>
                          <span class="theme-card-description">{t(option.descriptionKey, locale)}</span>
                        </div>
                        <span class="theme-check" aria-hidden="true">
                          <sl-icon name={isActive ? 'check-circle-fill' : 'circle'}></sl-icon>
                        </span>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          <div class="setting-card">
            <div class="setting-info">
              <div class="setting-title">{t('settingTitleAccentColor', locale)}</div>
              <div class="setting-description">{t('settingDescriptionAccentColor', locale)}</div>
            </div>

            <div class="setting-control wide-control">
              <div class="accent-color-card">
                <sl-color-picker ref={(el: any) => (this.accentColorPickerEl = el)} value={accentColor} format="hex"></sl-color-picker>

                <div class="accent-color-hex">{accentColor.toUpperCase()}</div>
              </div>
            </div>
          </div>
        </div>
      </div>
    );
  }
}
