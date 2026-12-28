import { Component, h, Method, State } from '@stencil/core';
import { secretsService, secretsState } from '../../../services/secrets.service';
import { settingsService, settingsState } from '../../../services/settings.service';

interface FilamentPreset {
  id: string;
  label: string;
  density: number;
}

const FILAMENT_PRESETS: readonly FilamentPreset[] = [
  { id: 'PLA', label: 'PLA (1.24 g/cm³)', density: 1.24 },
  { id: 'PETG', label: 'PETG (1.27 g/cm³)', density: 1.27 },
  { id: 'ABS', label: 'ABS (1.04 g/cm³)', density: 1.04 },
  { id: 'ASA', label: 'ASA (1.07 g/cm³)', density: 1.07 },
  { id: 'TPU', label: 'TPU (1.21 g/cm³)', density: 1.21 },
  { id: 'Resin', label: 'Resin (1.15 g/cm³)', density: 1.15 },
];

const NOZZLE_OPTIONS = [0.2, 0.4, 0.6, 0.8];

type ResettablePrintingSetting =
  | 'printingEnabled'
  | 'buildVolume'
  | 'printingNozzleDiameterMm'
  | 'printingDefaultFilament'
  | 'printingFilamentDensity';

const DEFAULT_ENABLED = false;
const DEFAULT_VOL_X = 220;
const DEFAULT_VOL_Y = 220;
const DEFAULT_VOL_Z = 250;
const DEFAULT_NOZZLE = 0.4;
const DEFAULT_FILAMENT = 'PLA';
const DEFAULT_DENSITY = 1.24;

@Component({
  tag: 'localmind-settings-printing',
  styleUrl: 'localmind-settings-printing.css',
  shadow: true,
})
export class LocalMindSettingsPrinting {
  @State() enabled: boolean = settingsState.printingEnabled;
  @State() buildVolumeX: number = settingsState.printingBuildVolumeX;
  @State() buildVolumeY: number = settingsState.printingBuildVolumeY;
  @State() buildVolumeZ: number = settingsState.printingBuildVolumeZ;
  @State() nozzleDiameterMm: number = settingsState.printingNozzleDiameterMm;
  @State() defaultFilament: string = settingsState.printingDefaultFilament;
  @State() filamentDensity: number = settingsState.printingFilamentDensity;
  @State() thingiverseApiKey: string = settingsState.printingThingiverseApiKey;
  @State() savingThingiverseKey = false;
  @State() thingiverseFeedback = '';
  @State() thingiverseFeedbackOk = false;

  private activeVerifyRequestId = 0;
  private isDisconnected = false;

  private enabledSwitchEl?: HTMLElement & { checked?: boolean };
  private volXInputEl?: HTMLElement & { value?: string };
  private volYInputEl?: HTMLElement & { value?: string };
  private volZInputEl?: HTMLElement & { value?: string };
  private nozzleSelectEl?: HTMLElement & { value?: string };
  private filamentSelectEl?: HTMLElement & { value?: string };
  private densityInputEl?: HTMLElement & { value?: string };
  private apiKeyInputEl?: HTMLElement & { value?: string };

  private clampDim(raw: string, fallback: number): number {
    const parsed = Number(raw);
    if (!Number.isFinite(parsed) || parsed < 10 || parsed > 2000) return fallback;
    return Math.round(parsed * 10) / 10;
  }

  private clampDensity(raw: string, fallback: number): number {
    const parsed = Number(raw);
    if (!Number.isFinite(parsed) || parsed < 0.1 || parsed > 25) return fallback;
    return Math.round(parsed * 1000) / 1000;
  }

  private boundHandleEnabledChange: EventListener = event => {
    const checked = Boolean((event.target as HTMLInputElement).checked);
    this.enabled = checked;
    settingsService.updateSetting('printingEnabled', checked);
  };

  private boundHandleVolXInput: EventListener = event => {
    const val = this.clampDim((event.target as HTMLInputElement).value ?? '', this.buildVolumeX);
    this.buildVolumeX = val;
    settingsService.updateSetting('printingBuildVolumeX', val);
  };

  private boundHandleVolYInput: EventListener = event => {
    const val = this.clampDim((event.target as HTMLInputElement).value ?? '', this.buildVolumeY);
    this.buildVolumeY = val;
    settingsService.updateSetting('printingBuildVolumeY', val);
  };

  private boundHandleVolZInput: EventListener = event => {
    const val = this.clampDim((event.target as HTMLInputElement).value ?? '', this.buildVolumeZ);
    this.buildVolumeZ = val;
    settingsService.updateSetting('printingBuildVolumeZ', val);
  };

  private boundHandleNozzleChange: EventListener = event => {
    const val = Number((event.target as HTMLSelectElement).value);
    if (NOZZLE_OPTIONS.includes(val)) {
      this.nozzleDiameterMm = val;
      settingsService.updateSetting('printingNozzleDiameterMm', val);
    }
  };

  private boundHandleFilamentChange: EventListener = event => {
    const val = (event.target as HTMLSelectElement).value;
    if (!val) return;
    this.defaultFilament = val;
    settingsService.updateSetting('printingDefaultFilament', val);
    const preset = FILAMENT_PRESETS.find(item => item.id === val);
    if (preset) {
      this.filamentDensity = preset.density;
      if (this.densityInputEl) this.densityInputEl.value = String(preset.density);
      settingsService.updateSetting('printingFilamentDensity', preset.density);
    }
  };

  private boundHandleDensityInput: EventListener = event => {
    const val = this.clampDensity((event.target as HTMLInputElement).value ?? '', this.filamentDensity);
    this.filamentDensity = val;
    settingsService.updateSetting('printingFilamentDensity', val);
  };

  private boundHandleApiKeyInput: EventListener = event => {
    const value = (event.target as HTMLInputElement).value ?? '';
    this.thingiverseApiKey = value;
    this.thingiverseFeedback = '';
    if (!value.trim()) {
      this.activeVerifyRequestId++;
      this.savingThingiverseKey = false;
    }
    settingsService.updateSetting('printingThingiverseApiKey', value);
  };

  componentWillLoad() {
    this.isDisconnected = false;
    this.syncFromSettings();
    void secretsService.loadStatus();
  }

  disconnectedCallback() {
    this.isDisconnected = true;
    this.activeVerifyRequestId++;
    this.bindElementEvents(this.enabledSwitchEl, undefined, [['sl-change', this.boundHandleEnabledChange]]);
    this.bindElementEvents(this.volXInputEl, undefined, [['sl-change', this.boundHandleVolXInput]]);
    this.bindElementEvents(this.volYInputEl, undefined, [['sl-change', this.boundHandleVolYInput]]);
    this.bindElementEvents(this.volZInputEl, undefined, [['sl-change', this.boundHandleVolZInput]]);
    this.bindElementEvents(this.nozzleSelectEl, undefined, [['sl-change', this.boundHandleNozzleChange]]);
    this.bindElementEvents(this.filamentSelectEl, undefined, [['sl-change', this.boundHandleFilamentChange]]);
    this.bindElementEvents(this.densityInputEl, undefined, [['sl-change', this.boundHandleDensityInput]]);
    this.bindElementEvents(this.apiKeyInputEl, undefined, [
      ['sl-input', this.boundHandleApiKeyInput],
      ['sl-change', this.boundHandleApiKeyInput],
      ['sl-clear', this.boundHandleApiKeyInput],
    ]);
  }

  @Method()
  async commitCurrentValues() {
    const trimmedKey = this.thingiverseApiKey.trim();
    const x = this.clampDim(this.volXInputEl?.value ?? String(this.buildVolumeX), DEFAULT_VOL_X);
    const y = this.clampDim(this.volYInputEl?.value ?? String(this.buildVolumeY), DEFAULT_VOL_Y);
    const z = this.clampDim(this.volZInputEl?.value ?? String(this.buildVolumeZ), DEFAULT_VOL_Z);
    const density = this.clampDensity(this.densityInputEl?.value ?? String(this.filamentDensity), DEFAULT_DENSITY);

    this.buildVolumeX = x;
    this.buildVolumeY = y;
    this.buildVolumeZ = z;
    this.filamentDensity = density;
    this.thingiverseApiKey = trimmedKey;

    settingsService.updateSetting('printingEnabled', this.enabled);
    settingsService.updateSetting('printingBuildVolumeX', x);
    settingsService.updateSetting('printingBuildVolumeY', y);
    settingsService.updateSetting('printingBuildVolumeZ', z);
    settingsService.updateSetting('printingNozzleDiameterMm', this.nozzleDiameterMm);
    settingsService.updateSetting('printingDefaultFilament', this.defaultFilament);
    settingsService.updateSetting('printingFilamentDensity', density);
    settingsService.updateSetting('printingThingiverseApiKey', trimmedKey);
  }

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

  private syncFromSettings() {
    this.enabled = settingsState.printingEnabled;
    this.buildVolumeX = settingsState.printingBuildVolumeX;
    this.buildVolumeY = settingsState.printingBuildVolumeY;
    this.buildVolumeZ = settingsState.printingBuildVolumeZ;
    this.nozzleDiameterMm = settingsState.printingNozzleDiameterMm;
    this.defaultFilament = settingsState.printingDefaultFilament;
    this.filamentDensity = settingsState.printingFilamentDensity;
    this.thingiverseApiKey = settingsState.printingThingiverseApiKey;
  }

  private handleResetSetting(key: ResettablePrintingSetting) {
    switch (key) {
      case 'printingEnabled':
        this.enabled = DEFAULT_ENABLED;
        if (this.enabledSwitchEl) this.enabledSwitchEl.checked = DEFAULT_ENABLED;
        settingsService.updateSetting('printingEnabled', DEFAULT_ENABLED);
        break;
      case 'buildVolume':
        this.buildVolumeX = DEFAULT_VOL_X;
        this.buildVolumeY = DEFAULT_VOL_Y;
        this.buildVolumeZ = DEFAULT_VOL_Z;
        if (this.volXInputEl) this.volXInputEl.value = String(DEFAULT_VOL_X);
        if (this.volYInputEl) this.volYInputEl.value = String(DEFAULT_VOL_Y);
        if (this.volZInputEl) this.volZInputEl.value = String(DEFAULT_VOL_Z);
        settingsService.updateSetting('printingBuildVolumeX', DEFAULT_VOL_X);
        settingsService.updateSetting('printingBuildVolumeY', DEFAULT_VOL_Y);
        settingsService.updateSetting('printingBuildVolumeZ', DEFAULT_VOL_Z);
        break;
      case 'printingNozzleDiameterMm':
        this.nozzleDiameterMm = DEFAULT_NOZZLE;
        if (this.nozzleSelectEl) this.nozzleSelectEl.value = String(DEFAULT_NOZZLE);
        settingsService.updateSetting('printingNozzleDiameterMm', DEFAULT_NOZZLE);
        break;
      case 'printingDefaultFilament':
        this.defaultFilament = DEFAULT_FILAMENT;
        this.filamentDensity = DEFAULT_DENSITY;
        if (this.filamentSelectEl) this.filamentSelectEl.value = DEFAULT_FILAMENT;
        if (this.densityInputEl) this.densityInputEl.value = String(DEFAULT_DENSITY);
        settingsService.updateSetting('printingDefaultFilament', DEFAULT_FILAMENT);
        settingsService.updateSetting('printingFilamentDensity', DEFAULT_DENSITY);
        break;
      case 'printingFilamentDensity':
        this.filamentDensity = DEFAULT_DENSITY;
        if (this.densityInputEl) this.densityInputEl.value = String(DEFAULT_DENSITY);
        settingsService.updateSetting('printingFilamentDensity', DEFAULT_DENSITY);
        break;
    }
  }

  private renderResetButton(key: ResettablePrintingSetting) {
    return (
      <div class="reset-btn-slot">
        <sl-tooltip content="Reset to Default" placement="bottom">
          <sl-icon-button
            name="arrow-counterclockwise"
            label="Reset to Default"
            class="reset-default-btn"
            onClick={(event: MouseEvent) => {
              this.handleResetSetting(key);
              (event.currentTarget as HTMLElement | null)?.blur?.();
            }}
          ></sl-icon-button>
        </sl-tooltip>
      </div>
    );
  }

  private async handleSaveThingiverseKey() {
    const trimmed = this.thingiverseApiKey.trim();
    if (!trimmed || this.savingThingiverseKey) return;

    const requestId = ++this.activeVerifyRequestId;
    this.savingThingiverseKey = true;
    this.thingiverseFeedback = '';
    this.thingiverseFeedbackOk = false;

    try {
      const response = await fetch('http://localhost:5000/api/printing/thingiverse/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ api_key: trimmed }),
      });
      const data = await response.json().catch(() => ({}));
      if (this.isDisconnected || requestId !== this.activeVerifyRequestId) return;

      if (!response.ok || !data?.ok) {
        this.thingiverseFeedbackOk = false;
        this.thingiverseFeedback = data?.error || `Thingiverse rejected this token (HTTP ${response.status}).`;
        return;
      }

      const saved = await secretsService.saveSecrets({ printing_thingiverse_api_key: trimmed });
      if (this.isDisconnected || requestId !== this.activeVerifyRequestId) return;

      if (!saved) {
        this.thingiverseFeedbackOk = false;
        this.thingiverseFeedback = 'Token verified, but failed to save to secure storage.';
        return;
      }

      this.thingiverseApiKey = '';
      if (this.apiKeyInputEl) this.apiKeyInputEl.value = '';
      settingsService.updateSetting('printingThingiverseApiKey', '');
      this.thingiverseFeedbackOk = true;
      this.thingiverseFeedback = 'Token verified and saved.';
    } catch (error: any) {
      if (this.isDisconnected || requestId !== this.activeVerifyRequestId) return;
      this.thingiverseFeedbackOk = false;
      this.thingiverseFeedback = error?.message || 'Failed to verify Thingiverse token.';
    } finally {
      if (!this.isDisconnected && requestId === this.activeVerifyRequestId) {
        this.savingThingiverseKey = false;
      }
    }
  }

  private async handleClearStoredKey() {
    this.activeVerifyRequestId++;
    this.savingThingiverseKey = false;
    await secretsService.deleteSecret('printing_thingiverse_api_key');
    this.thingiverseApiKey = '';
    if (this.apiKeyInputEl) this.apiKeyInputEl.value = '';
    settingsService.updateSetting('printingThingiverseApiKey', '');
    this.thingiverseFeedback = '';
    this.thingiverseFeedbackOk = false;
  }

  render() {
    const storedKey = secretsState.status.printing_thingiverse_api_key;
    const hasStoredKey = Boolean(storedKey?.configured);
    const hasDraftKey = this.thingiverseApiKey.trim().length > 0;

    return (
      <div class="settings-section">
        <div class="settings-header">3D Printing</div>

        <div class="settings-grid">
          <div class="setting-row">
            <div class="setting-card">
              <div class="setting-info">
                <div class="setting-title">Enable 3D Printing tools</div>
                <div class="setting-description">
                  Adds 3D model inspection, image-to-STL conversion, 3D model search, and staging for .stl, .3mf, .obj, and .glb files.
                </div>
                <div class="setting-hint">Disabled by default so extra tool metadata is not sent when you do not need 3D printing.</div>
              </div>
              <div class="setting-control switch-control">
                <sl-switch
                  id="printing-enabled"
                  checked={this.enabled}
                  aria-label="Enable 3D Printing tools"
                  ref={(el: any) =>
                    (this.enabledSwitchEl = this.bindElementEvents(this.enabledSwitchEl, el as HTMLElement | undefined, [
                      ['sl-change', this.boundHandleEnabledChange],
                    ]) as (HTMLElement & { checked?: boolean }) | undefined)
                  }
                ></sl-switch>
              </div>
            </div>
            {this.renderResetButton('printingEnabled')}
          </div>
        </div>

        <div class="settings-subsection-header">Printer Defaults</div>
        <div class="settings-grid">
          <div class="setting-row">
            <div class="setting-card">
              <div class="setting-info">
                <div class="setting-title">Build volume (mm)</div>
                <div class="setting-description">Used to verify whether inspected 3D models fit on your print bed (X × Y × Z).</div>
              </div>
              <div class="setting-control">
                <div class="volume-inputs">
                  <sl-input
                    id="printing-vol-x"
                    type="number"
                    min="10"
                    max="2000"
                    step="1"
                    label="X"
                    aria-label="Build volume X in millimeters"
                    value={String(this.buildVolumeX)}
                    ref={(el: any) =>
                      (this.volXInputEl = this.bindElementEvents(this.volXInputEl, el as HTMLElement | undefined, [
                        ['sl-change', this.boundHandleVolXInput],
                      ]) as (HTMLElement & { value?: string }) | undefined)
                    }
                  ></sl-input>
                  <sl-input
                    id="printing-vol-y"
                    type="number"
                    min="10"
                    max="2000"
                    step="1"
                    label="Y"
                    aria-label="Build volume Y in millimeters"
                    value={String(this.buildVolumeY)}
                    ref={(el: any) =>
                      (this.volYInputEl = this.bindElementEvents(this.volYInputEl, el as HTMLElement | undefined, [
                        ['sl-change', this.boundHandleVolYInput],
                      ]) as (HTMLElement & { value?: string }) | undefined)
                    }
                  ></sl-input>
                  <sl-input
                    id="printing-vol-z"
                    type="number"
                    min="10"
                    max="2000"
                    step="1"
                    label="Z"
                    aria-label="Build volume Z in millimeters"
                    value={String(this.buildVolumeZ)}
                    ref={(el: any) =>
                      (this.volZInputEl = this.bindElementEvents(this.volZInputEl, el as HTMLElement | undefined, [
                        ['sl-change', this.boundHandleVolZInput],
                      ]) as (HTMLElement & { value?: string }) | undefined)
                    }
                  ></sl-input>
                </div>
              </div>
            </div>
            {this.renderResetButton('buildVolume')}
          </div>

          <div class="setting-row">
            <div class="setting-card">
              <div class="setting-info">
                <div class="setting-title">Nozzle diameter</div>
                <div class="setting-description">Stored as your default nozzle size for printability guidance.</div>
              </div>
              <div class="setting-control">
                <sl-select
                  id="printing-nozzle"
                  class="param-select"
                  placement="bottom"
                  aria-label="Nozzle diameter"
                  value={String(this.nozzleDiameterMm)}
                  ref={(el: any) =>
                    (this.nozzleSelectEl = this.bindElementEvents(this.nozzleSelectEl, el as HTMLElement | undefined, [
                      ['sl-change', this.boundHandleNozzleChange],
                    ]) as (HTMLElement & { value?: string }) | undefined)
                  }
                >
                  {NOZZLE_OPTIONS.map(size => (
                    <sl-option key={size} value={String(size)}>
                      {size.toFixed(1)} mm{size === DEFAULT_NOZZLE ? ' (Standard)' : ''}
                    </sl-option>
                  ))}
                </sl-select>
              </div>
            </div>
            {this.renderResetButton('printingNozzleDiameterMm')}
          </div>

          <div class="setting-row">
            <div class="setting-card">
              <div class="setting-info">
                <div class="setting-title">Default filament</div>
                <div class="setting-description">Sets a baseline filament type and density for weight estimates.</div>
              </div>
              <div class="setting-control">
                <sl-select
                  id="printing-filament"
                  class="param-select"
                  placement="bottom"
                  aria-label="Default filament"
                  value={this.defaultFilament}
                  ref={(el: any) =>
                    (this.filamentSelectEl = this.bindElementEvents(this.filamentSelectEl, el as HTMLElement | undefined, [
                      ['sl-change', this.boundHandleFilamentChange],
                    ]) as (HTMLElement & { value?: string }) | undefined)
                  }
                >
                  {FILAMENT_PRESETS.map(preset => (
                    <sl-option key={preset.id} value={preset.id}>
                      {preset.label}
                    </sl-option>
                  ))}
                  <sl-option value="Custom">Custom density</sl-option>
                </sl-select>
              </div>
            </div>
            {this.renderResetButton('printingDefaultFilament')}
          </div>

          <div class="setting-row">
            <div class="setting-card">
              <div class="setting-info">
                <div class="setting-title">Filament density (g/cm³)</div>
                <div class="setting-description">Used to calculate solid and typical-print filament weight estimates.</div>
              </div>
              <div class="setting-control">
                <sl-input
                  id="printing-density"
                  type="number"
                  min="0.1"
                  max="25"
                  step="0.01"
                  aria-label="Filament density in grams per cubic centimeter"
                  value={String(this.filamentDensity)}
                  ref={(el: any) =>
                    (this.densityInputEl = this.bindElementEvents(this.densityInputEl, el as HTMLElement | undefined, [
                      ['sl-change', this.boundHandleDensityInput],
                    ]) as (HTMLElement & { value?: string }) | undefined)
                  }
                ></sl-input>
              </div>
            </div>
            {this.renderResetButton('printingFilamentDensity')}
          </div>
        </div>

        <div class="settings-subsection-header">Model Repository Search</div>
        <div class="settings-grid">
          <div class="setting-row">
            <div class="setting-card api-key-card">
              <div class="setting-info">
                <div class="setting-title">
                  <span>Thingiverse app token (optional)</span>
                  {hasStoredKey && (
                    <span class="status-badge status-connected">
                      <sl-icon name="check-circle-fill" aria-hidden="true"></sl-icon>
                      <span>Configured{storedKey?.last4 ? ` (••••${storedKey.last4})` : ''}</span>
                    </span>
                  )}
                </div>
                <div class="setting-description">
                  Stored securely on this device (OS keyring). Printables and web search fallback work without any token.{' '}
                  <a class="inline-link" href="https://www.thingiverse.com/apps/create" target="_blank" rel="noopener noreferrer">
                    Create app
                    <sl-icon name="box-arrow-up-right" aria-hidden="true"></sl-icon>
                  </a>
                </div>
              </div>
              <div class="setting-control">
                <div class="api-key-control">
                  <sl-input
                    id="printing-thingiverse-key"
                    class="api-key-input"
                    type="password"
                    password-toggle
                    clearable
                    aria-label="Thingiverse app token"
                    placeholder={hasStoredKey ? 'Enter new token to replace saved token' : 'Optional Bearer token'}
                    value={this.thingiverseApiKey}
                    ref={(el: any) =>
                      (this.apiKeyInputEl = this.bindElementEvents(this.apiKeyInputEl, el as HTMLElement | undefined, [
                        ['sl-input', this.boundHandleApiKeyInput],
                        ['sl-change', this.boundHandleApiKeyInput],
                        ['sl-clear', this.boundHandleApiKeyInput],
                      ]) as (HTMLElement & { value?: string }) | undefined)
                    }
                  ></sl-input>
                  {hasStoredKey && !hasDraftKey ? (
                    <sl-button class="action-btn" variant="default" onClick={() => void this.handleClearStoredKey()}>
                      Remove
                    </sl-button>
                  ) : (
                    <sl-button
                      class="action-btn"
                      variant="primary"
                      loading={this.savingThingiverseKey}
                      disabled={this.savingThingiverseKey || !hasDraftKey}
                      onClick={() => void this.handleSaveThingiverseKey()}
                    >
                      Save
                    </sl-button>
                  )}
                </div>
                {this.thingiverseFeedback && (
                  <div
                    class={{
                      'setting-feedback': true,
                      'success': this.thingiverseFeedbackOk,
                      'error': !this.thingiverseFeedbackOk,
                    }}
                    role={this.thingiverseFeedbackOk ? 'status' : 'alert'}
                  >
                    <sl-icon
                      name={this.thingiverseFeedbackOk ? 'check-circle-fill' : 'exclamation-circle'}
                      aria-hidden="true"
                    ></sl-icon>
                    <span>{this.thingiverseFeedback}</span>
                  </div>
                )}
              </div>
            </div>
            <div class="reset-btn-slot reset-btn-spacer" aria-hidden="true"></div>
          </div>
        </div>
      </div>
    );
  }
}
