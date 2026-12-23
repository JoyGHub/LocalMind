import { Component, h, Method, State } from '@stencil/core';
import { settingsService, settingsState } from '../../../services/settings.service';
import { t } from '../../../services/i18n.service';
import { LocalMindSettings } from '../../../types/interfaces';

@Component({
  tag: 'localmind-settings-general',
  styleUrl: 'localmind-settings-general.css',
  shadow: true,
})
export class LocalMindSettingsGeneral {
  @State() formValues: Partial<LocalMindSettings> = {};

  languageSelectEl!: HTMLSelectElement;

  componentWillLoad() {
    this.formValues = {
      language: settingsState.language || 'English',
    };
  }

  handleSettingChange(key: keyof LocalMindSettings, value: string) {
    this.formValues = { ...this.formValues, [key]: value };
    settingsService.updateSetting(key, value as never);
  }

  @Method()
  async commitCurrentValues() {
    const values: Partial<LocalMindSettings> = {
      language: this.languageSelectEl?.value ?? this.formValues.language ?? 'English',
    };
    this.formValues = values;
    Object.entries(values).forEach(([key, value]) => {
      settingsService.updateSetting(key as keyof LocalMindSettings, value as never);
    });
    return values;
  }

  render() {
    const locale = this.formValues.language || settingsState.language || 'English';

    return (
      <div class="settings-section">
        <div class="settings-header">{t('tabGeneral', locale)}</div>
        <div class="settings-grid">
          <div class="setting-card">
            <div class="setting-info">
              <div class="setting-title">{t('settingTitleLanguage', locale)}</div>
              <div class="setting-description">{t('settingDescriptionLanguage', locale)}</div>
            </div>
            <div class="setting-control">
              <sl-select
                ref={(el: any) => (this.languageSelectEl = el as any)}
                value={this.formValues.language || 'English'}
                onSlChange={(event: any) => this.handleSettingChange('language', event.target?.value ?? 'English')}
              >
                <sl-option value="English">English</sl-option>
                <sl-option value="Romanian">Română</sl-option>
              </sl-select>
            </div>
          </div>
        </div>
      </div>
    );
  }
}
