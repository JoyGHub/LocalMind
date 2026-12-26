import { Component, h, Method, State } from '@stencil/core';
import { settingsService, settingsState } from '../../../services/settings.service';
import { t } from '../../../services/i18n.service';
import { normalizeThemeMode, type ThemeMode } from '../../../services/theme.service';
import { LocalMindSettings, SnowfallMode } from '../../../types/interfaces';
import {
  DEFAULT_SNOWFALL_DENSITY,
  isHolidaySeason,
  MAX_SNOWFALL_DENSITY,
  MIN_SNOWFALL_DENSITY,
  normalizeSnowfallDensity,
  normalizeSnowfallMode,
  SNOWFALL_DENSITY_STEP,
} from '../../../utils/holiday-season';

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

interface AccentColorPreset {
  name: string;
  value: string;
}

const DEFAULT_ACCENT_COLOR = '#4f46e5';

const ACCENT_COLOR_PRESETS: AccentColorPreset[] = [
  { name: 'Red', value: '#ef4444' },
  { name: 'Orange', value: '#f97316' },
  { name: 'Amber', value: '#f59e0b' },
  { name: 'Yellow', value: '#eab308' },
  { name: 'Lime', value: '#84cc16' },
  { name: 'Green', value: '#22c55e' },
  { name: 'Teal', value: '#14b8a6' },
  { name: 'Cyan', value: '#06b6d4' },
  { name: 'Sky', value: '#0ea5e9' },
  { name: 'Blue', value: '#3b82f6' },
  { name: 'Indigo', value: '#4f46e5' },
  { name: 'Purple', value: '#8b5cf6' },
  { name: 'Fuchsia', value: '#d946ef' },
  { name: 'Pink', value: '#ec4899' },
  { name: 'Rose', value: '#f43f5e' },
  { name: 'Slate', value: '#64748b' },
];

@Component({
  tag: 'localmind-settings-appearance',
  styleUrl: 'localmind-settings-appearance.css',
  shadow: true,
})
export class LocalMindSettingsAppearance {
  @State() formValues: Partial<LocalMindSettings> = {};

  private accentDropdownEl?: HTMLElement & { hide?: () => Promise<void> };
  private snowfallSelectEl?: HTMLSelectElement;
  private snowfallDensityRangeEl?: HTMLInputElement;

  private boundSnowfallChange = (event: any) => {
    this.handleSettingChange('snowfallMode', normalizeSnowfallMode(event.target?.value));
  };

  private boundSnowfallDensityChange = (event: any) => {
    this.handleSettingChange('snowfallDensity', normalizeSnowfallDensity(event.target?.value));
  };

  private bindElementEvents(
    current: HTMLElement | undefined,
    next: HTMLElement | undefined,
    bindings: ReadonlyArray<[string, EventListener]>,
  ): HTMLElement | undefined {
    if (current === next) return current;
    for (const [eventName, handler] of bindings) {
      current?.removeEventListener(eventName, handler);
      next?.addEventListener(eventName, handler);
    }
    return next;
  }

  componentWillLoad() {
    this.formValues = {
      theme: normalizeThemeMode(settingsState.theme),
      accentColor: settingsState.accentColor || DEFAULT_ACCENT_COLOR,
      snowfallMode: normalizeSnowfallMode(settingsState.snowfallMode),
      snowfallDensity: normalizeSnowfallDensity(settingsState.snowfallDensity),
    };
  }

  disconnectedCallback() {
    this.bindElementEvents(this.snowfallSelectEl, undefined, [['sl-change', this.boundSnowfallChange]]);
    this.bindElementEvents(this.snowfallDensityRangeEl, undefined, [
      ['sl-input', this.boundSnowfallDensityChange],
      ['sl-change', this.boundSnowfallDensityChange],
    ]);
  }

  handleAccentColorSelect(color: string) {
    if (color.toLowerCase() !== (this.formValues.accentColor || '').toLowerCase()) {
      this.handleSettingChange('accentColor', color);
    }
    this.accentDropdownEl?.hide?.();
  }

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
    const snowfallValue = normalizeSnowfallMode(this.snowfallSelectEl?.value ?? this.formValues.snowfallMode) as SnowfallMode;
    const snowfallDensityValue = normalizeSnowfallDensity(this.snowfallDensityRangeEl?.value ?? this.formValues.snowfallDensity);
    const values: Partial<LocalMindSettings> = {
      theme: normalizeThemeMode(this.formValues.theme ?? settingsState.theme),
      accentColor: this.formValues.accentColor ?? settingsState.accentColor ?? DEFAULT_ACCENT_COLOR,
      snowfallMode: snowfallValue,
      snowfallDensity: snowfallDensityValue,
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
    const accentColor = this.formValues.accentColor || DEFAULT_ACCENT_COLOR;
    const selectedPreset = ACCENT_COLOR_PRESETS.find(preset => preset.value.toLowerCase() === accentColor.toLowerCase());
    const snowfallMode = normalizeSnowfallMode(this.formValues.snowfallMode);
    const snowfallDensity = normalizeSnowfallDensity(this.formValues.snowfallDensity ?? DEFAULT_SNOWFALL_DENSITY);
    const inHolidaySeason = isHolidaySeason();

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

          <div class="setting-card setting-card-inline">
            <div class="setting-info">
              <div class="setting-title">{t('settingTitleAccentColor', locale)}</div>
              <div class="setting-description">{t('settingDescriptionAccentColor', locale)}</div>
            </div>

            <div class="setting-control accent-control">
              <sl-dropdown
                class="accent-dropdown"
                placement="bottom-end"
                distance={8}
                ref={(el: any) => (this.accentDropdownEl = el)}
              >
                <button slot="trigger" type="button" class="accent-trigger" aria-label={t('settingTitleAccentColor', locale)}>
                  <span class="accent-swatch-dot" style={{ backgroundColor: accentColor }} aria-hidden="true"></span>
                  {selectedPreset && <span class="accent-trigger-label">{selectedPreset.name}</span>}
                  <span class="accent-trigger-hex">{accentColor.toUpperCase()}</span>
                  <sl-icon class="accent-trigger-chevron" name="chevron-down" aria-hidden="true"></sl-icon>
                </button>

                <div class="accent-palette-card" role="listbox" aria-label={t('settingTitleAccentColor', locale)}>
                  <div class="accent-palette-grid">
                    {ACCENT_COLOR_PRESETS.map(preset => {
                      const isActive = accentColor.toLowerCase() === preset.value.toLowerCase();
                      return (
                        <button
                          type="button"
                          role="option"
                          aria-selected={isActive ? 'true' : 'false'}
                          aria-label={`${preset.name} (${preset.value.toUpperCase()})`}
                          class={{ 'accent-swatch-option': true, active: isActive }}
                          onClick={() => this.handleAccentColorSelect(preset.value)}
                        >
                          <span class="accent-swatch-circle" style={{ backgroundColor: preset.value }} aria-hidden="true"></span>
                          <span class="accent-swatch-name">{preset.name}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              </sl-dropdown>
            </div>
          </div>

          <div class="setting-card setting-card-inline">
            <div class="setting-info">
              <div class="setting-title">{t('settingTitleSnowfall', locale)}</div>
              <div class="setting-description">{t('settingDescriptionSnowfall', locale)}</div>
            </div>

            <div class="setting-control snowfall-control">
              <sl-select
                class="param-select"
                placement="bottom"
                ref={(el: any) =>
                  (this.snowfallSelectEl = this.bindElementEvents(this.snowfallSelectEl, el as HTMLElement | undefined, [
                    ['sl-change', this.boundSnowfallChange],
                  ]) as HTMLSelectElement | undefined)
                }
                value={snowfallMode}
              >
                <sl-option value="seasonal">{t('snowfallModeSeasonal', locale)}</sl-option>
                <sl-option value="always">{t('snowfallModeAlways', locale)}</sl-option>
                <sl-option value="off">{t('snowfallModeOff', locale)}</sl-option>
              </sl-select>
              {snowfallMode === 'seasonal' && !inHolidaySeason && (
                <div class="permission-row">
                  <span class="permission-badge status-seasonal-inactive">
                    <sl-icon name="snow" aria-hidden="true"></sl-icon>
                    <span>{t('snowfallStatusInactive', locale)}</span>
                  </span>
                </div>
              )}
              {snowfallMode !== 'off' && (
                <div class="snowfall-density-control">
                  <div class="snowfall-density-header">
                    <span class="snowfall-density-label">{t('snowfallAmountLabel', locale)}</span>
                    <span class="snowfall-density-value">{snowfallDensity}%</span>
                  </div>
                  <sl-range
                    class="param-range snowfall-density-range"
                    min={MIN_SNOWFALL_DENSITY}
                    max={MAX_SNOWFALL_DENSITY}
                    step={SNOWFALL_DENSITY_STEP}
                    value={snowfallDensity}
                    tooltip="none"
                    aria-label={t('snowfallAmountLabel', locale)}
                    ref={(el: any) =>
                      (this.snowfallDensityRangeEl = this.bindElementEvents(this.snowfallDensityRangeEl, el as HTMLElement | undefined, [
                        ['sl-input', this.boundSnowfallDensityChange],
                        ['sl-change', this.boundSnowfallDensityChange],
                      ]) as HTMLInputElement | undefined)
                    }
                  ></sl-range>
                  <div class="slider-bounds" aria-hidden="true">
                    <span>{MIN_SNOWFALL_DENSITY}%</span>
                    <span>{MAX_SNOWFALL_DENSITY}%</span>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    );
  }
}
