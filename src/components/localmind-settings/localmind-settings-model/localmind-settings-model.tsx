import { Component, h, Method, Prop, State } from '@stencil/core';
import { settingsService, settingsState } from '../../../services/settings.service';
import { t } from '../../../services/i18n.service';
import { LocalMindSettings } from '../../../types/interfaces';
import { formatCompactTokens } from '../../../utils/context-window';
import { cloudPricingService, cloudPricingState } from '../../../services/cloud-pricing.service';
import { formatRateCompact, isCloudModelName } from '../../../utils/cloud-cost';

@Component({
  tag: 'localmind-settings-model',
  styleUrl: 'localmind-settings-model.css',
  shadow: true,
})
export class LocalMindSettingsModel {
  @Prop() models!: any[];
  @Prop() ollamaRunning!: boolean;

  @State() formValues: Partial<LocalMindSettings> = {};

  modelsSelectEl?: HTMLSelectElement;
  contextSelectEl?: HTMLSelectElement;
  temperatureInputEl!: HTMLInputElement;
  topPInputEl!: HTMLInputElement;
  topKInputEl!: HTMLInputElement;
  maxTokensInputEl!: HTMLInputElement;

  private boundHandleModelChange = (event: any) => this.handleSettingChange('defaultModel', event.target?.value ?? '');
  private boundHandleContextChange = (event: any) => this.handleSettingChange('contextWindow', Number(event.target?.value ?? 32000));

  private bindElementEvent(current: HTMLSelectElement | undefined, next: HTMLSelectElement | undefined, eventName: string, handler: EventListener) {
    if (current === next) return current;
    current?.removeEventListener(eventName, handler);
    next?.addEventListener(eventName, handler);
    return next;
  }

  disconnectedCallback() {
    this.modelsSelectEl?.removeEventListener('sl-change', this.boundHandleModelChange);
    this.contextSelectEl?.removeEventListener('sl-change', this.boundHandleContextChange);
  }

  componentWillLoad() {
    if (!settingsState.defaultModel && this.models?.length) {
      settingsService.updateSetting('defaultModel', this.models[0].model);
    }
    this.formValues = {
      defaultModel: settingsState.defaultModel || '',
      contextWindow: settingsState.contextWindow ?? 32000,
      temperature: settingsState.temperature ?? 1,
      top_p: settingsState.top_p ?? 0.95,
      top_k: settingsState.top_k ?? 64,
      maxTokens: settingsState.maxTokens ?? 2048,
    };
  }

  private getModelMeta(model: any): string {
    if (isCloudModelName(model.model, model)) {
      void cloudPricingState.pricingMap;
      const rate = cloudPricingService.resolvePricingForModel(model.model);
      return rate ? `Cloud · ${formatRateCompact(rate)}` : 'Cloud';
    }
    return model.formattedSize || '';
  }

  handleSettingChange(key: keyof LocalMindSettings, value: string | number) {
    this.formValues = { ...this.formValues, [key]: value };
    settingsService.updateSetting(key, value as never);
  }

  @Method()
  async commitCurrentValues() {
    const values: Partial<LocalMindSettings> = {
      defaultModel: this.modelsSelectEl?.value ?? this.formValues.defaultModel ?? settingsState.defaultModel ?? '',
      contextWindow: Number(this.contextSelectEl?.value ?? this.formValues.contextWindow ?? 32000),
      temperature: Number(this.temperatureInputEl?.value ?? this.formValues.temperature ?? 1),
      top_p: Number(this.topPInputEl?.value ?? this.formValues.top_p ?? 0.95),
      top_k: Number(this.topKInputEl?.value ?? this.formValues.top_k ?? 64),
      maxTokens: Number(this.maxTokensInputEl?.value ?? this.formValues.maxTokens ?? 2048),
    };
    this.formValues = values;
    Object.entries(values).forEach(([key, value]) => {
      settingsService.updateSetting(key as keyof LocalMindSettings, value as never);
    });
    return values;
  }

  render() {
    const locale = settingsState.language || 'English';
    const currentModel = this.formValues.defaultModel || settingsState.defaultModel || '';
    const selectedModelObj = this.models?.find((model: any) => model.model === currentModel);
    const modelMaxContext = typeof selectedModelObj?.contextLength === 'number' && selectedModelObj.contextLength > 0 ? selectedModelObj.contextLength : undefined;

    return (
      <div class="settings-section">
        <div class="settings-header">{t('tabModel', locale)}</div>
        <div class="settings-grid">
          <div class="setting-card">
            <div class="setting-info">
              <div class="setting-title">{t('settingTitleDefaultModel', locale)}</div>
              <div class="setting-description">{t('settingDescriptionDefaultModel', locale)}</div>
            </div>
            <div class="setting-control">
              <sl-select
                class="models-dropdown"
                value={currentModel}
                ref={(el: any) => (this.modelsSelectEl = this.bindElementEvent(this.modelsSelectEl, el as HTMLSelectElement | undefined, 'sl-change', this.boundHandleModelChange))}
                placement="bottom"
                disabled={!this.models || !this.ollamaRunning}
              >
                <div slot="prefix" class="selected-value-display">
                  <span class="selected-name">{selectedModelObj?.model || currentModel || 'Choose a model'}</span>
                  {selectedModelObj && <span class="selected-divider">|</span>}
                  {selectedModelObj && <span class="selected-size">{this.getModelMeta(selectedModelObj)}</span>}
                </div>

                {this.models?.map((model: any) => (
                  <sl-option key={model.model} value={model.model}>
                    <div class="dropdown-option">
                      <span class="dropdown-option-label">{model.model}</span>
                      <span class="dropdown-option-size">{this.getModelMeta(model)}</span>
                    </div>
                  </sl-option>
                ))}
              </sl-select>
            </div>
          </div>

          <div class="setting-card">
            <div class="setting-info">
              <div class="setting-title">
                {t('settingTitleContextLength', locale)}
                <code class="setting-param">num_ctx</code>
              </div>
              <div class="setting-description">
                {t('settingDescriptionContextLength', locale)}
                {modelMaxContext && ` Selected model supports up to ${formatCompactTokens(modelMaxContext)} tokens. Higher values use more VRAM.`}
              </div>
            </div>
            <div class="setting-control">
              <sl-select
                ref={(el: any) =>
                  (this.contextSelectEl = this.bindElementEvent(this.contextSelectEl, el as HTMLSelectElement | undefined, 'sl-change', this.boundHandleContextChange))
                }
                value={this.formValues.contextWindow?.toString() ?? '32000'}
              >
                <sl-option value="4096">4k</sl-option>
                <sl-option value="8192">8k</sl-option>
                <sl-option value="16384">16k</sl-option>
                <sl-option value="32000">32k</sl-option>
                <sl-option value="65536">64k</sl-option>
                <sl-option value="131072">128k</sl-option>
                <sl-option value="262144">256k</sl-option>
              </sl-select>
            </div>
          </div>

          {(
            [
              {
                key: 'temperature',
                title: 'settingTitleTemperature',
                param: 'temperature',
                description: 'settingDescriptionTemperature',
                value: this.formValues.temperature ?? 1,
                min: '0',
                max: '2',
                step: '0.1',
                ref: (el: HTMLInputElement) => (this.temperatureInputEl = el),
              },
              {
                key: 'top_p',
                title: 'settingTitleTopP',
                param: 'top-p',
                description: 'settingDescriptionTopP',
                value: this.formValues.top_p ?? 0.95,
                min: '0',
                max: '1',
                step: '0.01',
                ref: (el: HTMLInputElement) => (this.topPInputEl = el),
              },
              {
                key: 'top_k',
                title: 'settingTitleTopK',
                param: 'top-k',
                description: 'settingDescriptionTopK',
                value: this.formValues.top_k ?? 64,
                min: '0',
                step: '1',
                ref: (el: HTMLInputElement) => (this.topKInputEl = el),
              },
              {
                key: 'maxTokens',
                title: 'settingTitleMaxTokens',
                param: 'num_predict',
                description: 'settingDescriptionMaxTokens',
                value: this.formValues.maxTokens ?? 2048,
                min: '-1',
                ref: (el: HTMLInputElement) => (this.maxTokensInputEl = el),
              },
            ] as const
          ).map(setting => (
            <div class="setting-card">
              <div class="setting-info">
                <div class="setting-title">
                  {t(setting.title, locale)}
                  <code class="setting-param">{setting.param}</code>
                </div>
                <div class="setting-description">{t(setting.description, locale)}</div>
              </div>
              <div class="setting-control">
                <sl-input
                  type="number"
                  ref={setting.ref as any}
                  value={setting.value}
                  min={setting.min}
                  max={'max' in setting ? setting.max : undefined}
                  step={'step' in setting ? setting.step : undefined}
                  onInput={(event: any) => this.handleSettingChange(setting.key, Number(event.target?.value ?? 0))}
                  onSlInput={(event: any) => this.handleSettingChange(setting.key, Number(event.target?.value ?? 0))}
                ></sl-input>
              </div>
            </div>
          ))}
        </div>
      </div>
    );
  }
}
