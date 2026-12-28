import { Component, h, Method, State } from '@stencil/core';
import type { PrintingSlicerId } from '../../../types/interfaces';
import { secretsService, secretsState } from '../../../services/secrets.service';
import { settingsService, settingsState } from '../../../services/settings.service';

const SLICERS_API_URL = 'http://localhost:5000/api/printing/slicers';
const PROFILES_API_URL = 'http://localhost:5000/api/printing/profiles';
const PROFILES_REFRESH_API_URL = 'http://localhost:5000/api/printing/profiles/refresh';

interface DetectedSlicerEntry {
  id: string;
  displayName: string;
  available: boolean;
  executablePath: string | null;
  version: string | null;
  source: string;
  supportsCliSlice: boolean;
  supportsProfileIndex: boolean;
  error?: string;
  installHint?: string;
}

interface ProfileMachineEntry {
  name: string;
  nozzle: string;
  path: string;
  source: string;
}

interface ProfileModelEntry {
  nozzles: string[];
  buildVolumeMm: { x: number; y: number; z: number } | null;
  machines: ProfileMachineEntry[];
}

interface ProfileFilamentEntry {
  name: string;
  material: string;
  density: number;
  compatiblePrinters: string[];
  path: string;
  source: string;
}

interface ProfileProcessEntry {
  name: string;
  layerHeight: number;
  compatiblePrinters: string[];
  path: string;
  source: string;
}

interface SlicerProfileIndexResponse {
  available: boolean;
  supportsProfileIndex: boolean;
  slicerId?: string | null;
  slicerName?: string | null;
  cacheSource?: string;
  brands: Record<string, { models: Record<string, ProfileModelEntry> }>;
  filaments: ProfileFilamentEntry[];
  processes: ProfileProcessEntry[];
  counts?: { brands: number; machines: number; filaments: number; processes: number };
  error?: string;
}

const SLICER_OPTIONS: ReadonlyArray<{ id: PrintingSlicerId; label: string }> = [
  { id: 'auto', label: 'Auto-detect (Recommended)' },
  { id: 'orcaslicer', label: 'OrcaSlicer' },
  { id: 'bambustudio', label: 'Bambu Studio' },
  { id: 'prusaslicer', label: 'PrusaSlicer' },
  { id: 'crealityprint', label: 'Creality Print (GUI handoff only)' },
  { id: 'cura', label: 'UltiMaker Cura (GUI handoff only)' },
];

const FLATPAK_OPTIONS: ReadonlyArray<{ id: string; label: string }> = [
  { id: '', label: 'None / Auto' },
  { id: 'com.orcaslicer.OrcaSlicer', label: 'OrcaSlicer (com.orcaslicer.OrcaSlicer)' },
  { id: 'com.bambulab.BambuStudio', label: 'Bambu Studio (com.bambulab.BambuStudio)' },
  { id: 'com.prusa3d.PrusaSlicer', label: 'PrusaSlicer (com.prusa3d.PrusaSlicer)' },
];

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
  @State() slicerId: PrintingSlicerId = settingsState.printingSlicerId || 'auto';
  @State() slicerPath: string = settingsState.printingSlicerPath || '';
  @State() slicerFlatpakId: string = settingsState.printingSlicerFlatpakId || '';
  @State() printerBrand: string = settingsState.printingPrinterBrand || '';
  @State() printerModel: string = settingsState.printingPrinterModel || '';
  @State() machineProfile: string = settingsState.printingMachineProfile || '';
  @State() filamentProfile: string = settingsState.printingFilamentProfile || '';
  @State() processProfile: string = settingsState.printingProcessProfile || '';
  @State() detectedSlicers: DetectedSlicerEntry[] = [];
  @State() activeSlicerId: string | null = null;
  @State() slicerScanLoading = false;
  @State() slicerFeedback = '';
  @State() slicerFeedbackOk = false;
  @State() profileIndex: SlicerProfileIndexResponse | null = null;
  @State() profilesLoading = false;

  activeVerifyRequestId = 0;
  activeSlicerRequestId = 0;
  activeProfilesRequestId = 0;
  isDisconnected = false;

  enabledSwitchEl?: HTMLElement & { checked?: boolean };
  volXInputEl?: HTMLElement & { value?: string };
  volYInputEl?: HTMLElement & { value?: string };
  volZInputEl?: HTMLElement & { value?: string };
  nozzleSelectEl?: HTMLElement & { value?: string };
  filamentSelectEl?: HTMLElement & { value?: string };
  densityInputEl?: HTMLElement & { value?: string };
  apiKeyInputEl?: HTMLElement & { value?: string };
  slicerSelectEl?: HTMLElement & { value?: string };
  slicerPathInputEl?: HTMLElement & { value?: string };
  flatpakSelectEl?: HTMLElement & { value?: string };
  brandSelectEl?: HTMLElement & { value?: string };
  modelSelectEl?: HTMLElement & { value?: string };
  profileNozzleSelectEl?: HTMLElement & { value?: string };
  profileFilamentSelectEl?: HTMLElement & { value?: string };
  profileProcessSelectEl?: HTMLElement & { value?: string };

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

  boundHandleSlicerSelectChange: EventListener = event => {
    const val = ((event.target as HTMLSelectElement).value || 'auto') as PrintingSlicerId;
    this.slicerId = val;
    settingsService.updateSetting('printingSlicerId', val);
    void this.scanSlicersAndProfiles(false);
  };

  boundHandleSlicerPathInput: EventListener = event => {
    const val = (event.target as HTMLInputElement).value ?? '';
    this.slicerPath = val;
    this.slicerFeedback = '';
    settingsService.updateSetting('printingSlicerPath', val.trim());
  };

  boundHandleFlatpakChange: EventListener = event => {
    const val = (event.target as HTMLSelectElement).value ?? '';
    this.slicerFlatpakId = val;
    settingsService.updateSetting('printingSlicerFlatpakId', val);
    void this.scanSlicersAndProfiles(false);
  };

  boundHandleBrandChange: EventListener = event => {
    const brand = (event.target as HTMLSelectElement).value ?? '';
    this.printerBrand = brand;
    this.printerModel = '';
    this.machineProfile = '';
    settingsService.updateSetting('printingPrinterBrand', brand);
    settingsService.updateSetting('printingPrinterModel', '');
    settingsService.updateSetting('printingMachineProfile', '');
  };

  boundHandleModelChange: EventListener = event => {
    const model = (event.target as HTMLSelectElement).value ?? '';
    this.printerModel = model;
    settingsService.updateSetting('printingPrinterModel', model);
    const modelData = this.profileIndex?.brands?.[this.printerBrand]?.models?.[model];
    if (modelData?.buildVolumeMm) {
      this.buildVolumeX = modelData.buildVolumeMm.x;
      this.buildVolumeY = modelData.buildVolumeMm.y;
      this.buildVolumeZ = modelData.buildVolumeMm.z;
      if (this.volXInputEl) this.volXInputEl.value = String(this.buildVolumeX);
      if (this.volYInputEl) this.volYInputEl.value = String(this.buildVolumeY);
      if (this.volZInputEl) this.volZInputEl.value = String(this.buildVolumeZ);
      settingsService.updateSetting('printingBuildVolumeX', this.buildVolumeX);
      settingsService.updateSetting('printingBuildVolumeY', this.buildVolumeY);
      settingsService.updateSetting('printingBuildVolumeZ', this.buildVolumeZ);
    }
    const matchingMachine = modelData?.machines?.find(m => Number(m.nozzle) === this.nozzleDiameterMm) ?? modelData?.machines?.[0];
    this.machineProfile = matchingMachine?.name || '';
    settingsService.updateSetting('printingMachineProfile', this.machineProfile);
    if (matchingMachine) {
      const nozzleNum = Number(matchingMachine.nozzle);
      if (Number.isFinite(nozzleNum) && nozzleNum >= 0.1 && nozzleNum <= 2.0) {
        this.nozzleDiameterMm = nozzleNum;
        if (this.nozzleSelectEl) this.nozzleSelectEl.value = String(nozzleNum);
        settingsService.updateSetting('printingNozzleDiameterMm', nozzleNum);
      }
    }
  };

  boundHandleProfileNozzleChange: EventListener = event => {
    const val = (event.target as HTMLSelectElement).value ?? '';
    const num = Number(val);
    if (Number.isFinite(num) && num >= 0.1 && num <= 2.0) {
      this.nozzleDiameterMm = num;
      if (this.nozzleSelectEl) this.nozzleSelectEl.value = String(num);
      settingsService.updateSetting('printingNozzleDiameterMm', num);
    }
    const modelData = this.profileIndex?.brands?.[this.printerBrand]?.models?.[this.printerModel];
    const match = modelData?.machines?.find(m => m.nozzle === val);
    if (match) {
      this.machineProfile = match.name;
      settingsService.updateSetting('printingMachineProfile', match.name);
    }
  };

  boundHandleProfileFilamentChange: EventListener = event => {
    const name = (event.target as HTMLSelectElement).value ?? '';
    this.filamentProfile = name;
    settingsService.updateSetting('printingFilamentProfile', name);
    const entry = this.profileIndex?.filaments?.find(item => item.name === name);
    if (entry) {
      this.defaultFilament = entry.material || this.defaultFilament;
      this.filamentDensity = this.clampDensity(String(entry.density), this.filamentDensity);
      if (this.filamentSelectEl) this.filamentSelectEl.value = this.defaultFilament;
      if (this.densityInputEl) this.densityInputEl.value = String(this.filamentDensity);
      settingsService.updateSetting('printingDefaultFilament', this.defaultFilament);
      settingsService.updateSetting('printingFilamentDensity', this.filamentDensity);
    }
  };

  boundHandleProfileProcessChange: EventListener = event => {
    const name = (event.target as HTMLSelectElement).value ?? '';
    this.processProfile = name;
    settingsService.updateSetting('printingProcessProfile', name);
  };

  componentWillLoad() {
    this.isDisconnected = false;
    this.syncFromSettings();
    void secretsService.loadStatus();
    void this.scanSlicersAndProfiles(false);
  }

  disconnectedCallback() {
    this.isDisconnected = true;
    this.activeVerifyRequestId++;
    this.activeSlicerRequestId++;
    this.activeProfilesRequestId++;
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
    this.bindElementEvents(this.slicerSelectEl, undefined, [['sl-change', this.boundHandleSlicerSelectChange]]);
    this.bindElementEvents(this.slicerPathInputEl, undefined, [
      ['sl-input', this.boundHandleSlicerPathInput],
      ['sl-change', this.boundHandleSlicerPathInput],
      ['sl-clear', this.boundHandleSlicerPathInput],
    ]);
    this.bindElementEvents(this.flatpakSelectEl, undefined, [['sl-change', this.boundHandleFlatpakChange]]);
    this.bindElementEvents(this.brandSelectEl, undefined, [['sl-change', this.boundHandleBrandChange]]);
    this.bindElementEvents(this.modelSelectEl, undefined, [['sl-change', this.boundHandleModelChange]]);
    this.bindElementEvents(this.profileNozzleSelectEl, undefined, [['sl-change', this.boundHandleProfileNozzleChange]]);
    this.bindElementEvents(this.profileFilamentSelectEl, undefined, [['sl-change', this.boundHandleProfileFilamentChange]]);
    this.bindElementEvents(this.profileProcessSelectEl, undefined, [['sl-change', this.boundHandleProfileProcessChange]]);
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
    settingsService.updateSetting('printingSlicerId', this.slicerId);
    settingsService.updateSetting('printingSlicerPath', this.slicerPath.trim());
    settingsService.updateSetting('printingSlicerFlatpakId', this.slicerFlatpakId);
    settingsService.updateSetting('printingPrinterBrand', this.printerBrand);
    settingsService.updateSetting('printingPrinterModel', this.printerModel);
    settingsService.updateSetting('printingMachineProfile', this.machineProfile);
    settingsService.updateSetting('printingFilamentProfile', this.filamentProfile);
    settingsService.updateSetting('printingProcessProfile', this.processProfile);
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
    this.slicerId = settingsState.printingSlicerId || 'auto';
    this.slicerPath = settingsState.printingSlicerPath || '';
    this.slicerFlatpakId = settingsState.printingSlicerFlatpakId || '';
    this.printerBrand = settingsState.printingPrinterBrand || '';
    this.printerModel = settingsState.printingPrinterModel || '';
    this.machineProfile = settingsState.printingMachineProfile || '';
    this.filamentProfile = settingsState.printingFilamentProfile || '';
    this.processProfile = settingsState.printingProcessProfile || '';
  }

  async scanSlicersAndProfiles(forceRefresh: boolean) {
    const slicerReqId = ++this.activeSlicerRequestId;
    const profilesReqId = ++this.activeProfilesRequestId;
    this.slicerScanLoading = true;
    this.profilesLoading = true;
    this.slicerFeedback = '';

    const params = new URLSearchParams();
    if (this.slicerId) params.set('slicer_id', this.slicerId);
    if (this.slicerPath.trim()) params.set('custom_path', this.slicerPath.trim());
    if (this.slicerFlatpakId) params.set('flatpak_app_id', this.slicerFlatpakId);
    const querySuffix = params.toString() ? `?${params.toString()}` : '';

    try {
      const slicerRes = await fetch(`${SLICERS_API_URL}${querySuffix}`);
      const slicerData = await slicerRes.json().catch(() => ({}));
      if (this.isDisconnected || slicerReqId !== this.activeSlicerRequestId) return;
      if (slicerRes.ok && Array.isArray(slicerData?.slicers)) {
        this.detectedSlicers = slicerData.slicers;
        this.activeSlicerId = slicerData.activeSlicerId || null;
        if (slicerData.customPathError) {
          this.slicerFeedbackOk = false;
          this.slicerFeedback = slicerData.customPathError;
        } else if (forceRefresh) {
          this.slicerFeedbackOk = Boolean(slicerData.hasAvailableSlicer);
          this.slicerFeedback = slicerData.hasAvailableSlicer
            ? 'Slicer scan and profile cache refreshed.'
            : 'No desktop slicer detected. Approximate geometric estimates remain available.';
        }
      } else if (slicerData?.error) {
        this.slicerFeedbackOk = false;
        this.slicerFeedback = slicerData.error;
      }
    } catch (error: any) {
      if (this.isDisconnected || slicerReqId !== this.activeSlicerRequestId) return;
      this.slicerFeedbackOk = false;
      this.slicerFeedback = error?.message || 'Failed to detect installed slicers.';
    } finally {
      if (!this.isDisconnected && slicerReqId === this.activeSlicerRequestId) {
        this.slicerScanLoading = false;
      }
    }

    try {
      const profRes = forceRefresh
        ? await fetch(PROFILES_REFRESH_API_URL, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              slicer_id: this.slicerId || undefined,
              custom_path: this.slicerPath.trim() || undefined,
              flatpak_app_id: this.slicerFlatpakId || undefined,
            }),
          })
        : await fetch(`${PROFILES_API_URL}${querySuffix}`);
      const profData = await profRes.json().catch(() => ({}));
      if (this.isDisconnected || profilesReqId !== this.activeProfilesRequestId) return;
      if (profRes.ok && profData && typeof profData === 'object') {
        this.profileIndex = profData as SlicerProfileIndexResponse;
      } else if (profData?.error) {
        this.profileIndex = null;
        this.slicerFeedbackOk = false;
        this.slicerFeedback = profData.error;
      }
    } catch {
      if (this.isDisconnected || profilesReqId !== this.activeProfilesRequestId) return;
      this.profileIndex = null;
    } finally {
      if (!this.isDisconnected && profilesReqId === this.activeProfilesRequestId) {
        this.profilesLoading = false;
      }
    }
  }

  renderSlicerSection() {
    const activeEntry = this.detectedSlicers.find(item => item.id === this.activeSlicerId);
    const brandNames = Object.keys(this.profileIndex?.brands ?? {}).sort();
    const modelMap = this.printerBrand ? (this.profileIndex?.brands?.[this.printerBrand]?.models ?? {}) : {};
    const modelNames = Object.keys(modelMap).sort();
    const selectedModelData = this.printerModel ? modelMap[this.printerModel] : undefined;
    const nozzleChoices = selectedModelData?.nozzles ?? [];
    const filamentChoices = this.profileIndex?.filaments ?? [];
    const processChoices = this.profileIndex?.processes ?? [];
    const hasProfiles = Boolean(this.profileIndex?.available && this.profileIndex?.supportsProfileIndex && brandNames.length > 0);

    return (
      <div class="settings-grid">
        <div class="setting-row">
          <div class="setting-card">
            <div class="setting-info">
              <div class="setting-title">
                <span>Desktop slicer</span>
                {activeEntry ? (
                  <span class="status-badge status-connected">
                    <sl-icon name="check-circle-fill" aria-hidden="true"></sl-icon>
                    <span>
                      {activeEntry.displayName}
                      {activeEntry.version ? ` ${activeEntry.version}` : ''}
                    </span>
                  </span>
                ) : (
                  <span class="status-badge">No slicer detected</span>
                )}
              </div>
              <div class="setting-description">
                Auto-detects OrcaSlicer, Bambu Studio, PrusaSlicer, Creality Print, and UltiMaker Cura. Falls back to an approximate geometric estimator when no CLI slicer is installed.
              </div>
            </div>
            <div class="setting-control">
              <div class="api-key-control">
                <sl-select
                  id="printing-slicer-id"
                  class="param-select"
                  placement="bottom"
                  aria-label="Preferred desktop slicer"
                  value={this.slicerId}
                  ref={(el: any) =>
                    (this.slicerSelectEl = this.bindElementEvents(this.slicerSelectEl, el as HTMLElement | undefined, [
                      ['sl-change', this.boundHandleSlicerSelectChange],
                    ]) as (HTMLElement & { value?: string }) | undefined)
                  }
                >
                  {SLICER_OPTIONS.map(opt => (
                    <sl-option key={opt.id} value={opt.id}>
                      {opt.label}
                    </sl-option>
                  ))}
                </sl-select>
                <sl-button
                  class="action-btn"
                  variant="default"
                  loading={this.slicerScanLoading || this.profilesLoading}
                  disabled={this.slicerScanLoading || this.profilesLoading}
                  onClick={() => void this.scanSlicersAndProfiles(true)}
                >
                  Rescan
                </sl-button>
              </div>
              {this.slicerFeedback && (
                <div
                  class={{
                    'setting-feedback': true,
                    success: this.slicerFeedbackOk,
                    error: !this.slicerFeedbackOk,
                  }}
                  role={this.slicerFeedbackOk ? 'status' : 'alert'}
                >
                  <sl-icon
                    name={this.slicerFeedbackOk ? 'check-circle-fill' : 'exclamation-circle'}
                    aria-hidden="true"
                  ></sl-icon>
                  <span>{this.slicerFeedback}</span>
                </div>
              )}
            </div>
          </div>
          <div class="reset-btn-slot reset-btn-spacer" aria-hidden="true"></div>
        </div>

        <div class="setting-row">
          <div class="setting-card">
            <div class="setting-info">
              <div class="setting-title">Custom slicer executable (optional)</div>
              <div class="setting-description">
                Override path for portable installs, AppImages, or macOS .app bundles. Only recognized slicer executable names are accepted.
              </div>
            </div>
            <div class="setting-control">
              <sl-input
                id="printing-slicer-path"
                clearable
                aria-label="Custom slicer executable path"
                placeholder="Auto-detected when empty"
                value={this.slicerPath}
                ref={(el: any) =>
                  (this.slicerPathInputEl = this.bindElementEvents(this.slicerPathInputEl, el as HTMLElement | undefined, [
                    ['sl-input', this.boundHandleSlicerPathInput],
                    ['sl-change', this.boundHandleSlicerPathInput],
                    ['sl-clear', this.boundHandleSlicerPathInput],
                  ]) as (HTMLElement & { value?: string }) | undefined)
                }
              ></sl-input>
            </div>
          </div>
          <div class="reset-btn-slot reset-btn-spacer" aria-hidden="true"></div>
        </div>

        <div class="setting-row">
          <div class="setting-card">
            <div class="setting-info">
              <div class="setting-title">Linux Flatpak app ID (optional)</div>
              <div class="setting-description">Use a Flatpak slicer package on Linux without entering a binary path.</div>
            </div>
            <div class="setting-control">
              <sl-select
                id="printing-slicer-flatpak"
                class="param-select"
                placement="bottom"
                aria-label="Linux Flatpak slicer app ID"
                value={this.slicerFlatpakId}
                ref={(el: any) =>
                  (this.flatpakSelectEl = this.bindElementEvents(this.flatpakSelectEl, el as HTMLElement | undefined, [
                    ['sl-change', this.boundHandleFlatpakChange],
                  ]) as (HTMLElement & { value?: string }) | undefined)
                }
              >
                {FLATPAK_OPTIONS.map(opt => (
                  <sl-option key={opt.id || 'none'} value={opt.id}>
                    {opt.label}
                  </sl-option>
                ))}
              </sl-select>
            </div>
          </div>
          <div class="reset-btn-slot reset-btn-spacer" aria-hidden="true"></div>
        </div>

        {hasProfiles ? (
          <div class="setting-row">
            <div class="setting-card">
              <div class="setting-info">
                <div class="setting-title">Slicer profiles</div>
                <div class="setting-description">
                  Loaded offline from {this.profileIndex?.slicerName || 'your slicer'}. Selecting a model or filament automatically syncs build volume and density defaults.
                </div>
              </div>
              <div class="setting-control profile-select-grid">
                <sl-select
                  id="printing-profile-brand"
                  class="param-select"
                  label="Brand"
                  clearable
                  value={this.printerBrand}
                  ref={(el: any) =>
                    (this.brandSelectEl = this.bindElementEvents(this.brandSelectEl, el as HTMLElement | undefined, [
                      ['sl-change', this.boundHandleBrandChange],
                    ]) as (HTMLElement & { value?: string }) | undefined)
                  }
                >
                  {brandNames.map(brand => (
                    <sl-option key={brand} value={brand}>
                      {brand}
                    </sl-option>
                  ))}
                </sl-select>
                <sl-select
                  id="printing-profile-model"
                  class="param-select"
                  label="Model"
                  clearable
                  disabled={modelNames.length === 0}
                  value={this.printerModel}
                  ref={(el: any) =>
                    (this.modelSelectEl = this.bindElementEvents(this.modelSelectEl, el as HTMLElement | undefined, [
                      ['sl-change', this.boundHandleModelChange],
                    ]) as (HTMLElement & { value?: string }) | undefined)
                  }
                >
                  {modelNames.map(model => (
                    <sl-option key={model} value={model}>
                      {model}
                    </sl-option>
                  ))}
                </sl-select>
                <sl-select
                  id="printing-profile-nozzle"
                  class="param-select"
                  label="Nozzle"
                  disabled={nozzleChoices.length === 0}
                  value={String(this.nozzleDiameterMm)}
                  ref={(el: any) =>
                    (this.profileNozzleSelectEl = this.bindElementEvents(
                      this.profileNozzleSelectEl,
                      el as HTMLElement | undefined,
                      [['sl-change', this.boundHandleProfileNozzleChange]],
                    ) as (HTMLElement & { value?: string }) | undefined)
                  }
                >
                  {nozzleChoices.map(nozzle => (
                    <sl-option key={nozzle} value={nozzle}>
                      {nozzle} mm
                    </sl-option>
                  ))}
                </sl-select>
                <sl-select
                  id="printing-profile-filament"
                  class="param-select"
                  label="Material / Filament"
                  clearable
                  disabled={filamentChoices.length === 0}
                  value={this.filamentProfile}
                  ref={(el: any) =>
                    (this.profileFilamentSelectEl = this.bindElementEvents(
                      this.profileFilamentSelectEl,
                      el as HTMLElement | undefined,
                      [['sl-change', this.boundHandleProfileFilamentChange]],
                    ) as (HTMLElement & { value?: string }) | undefined)
                  }
                >
                  {filamentChoices.map(item => (
                    <sl-option key={item.name} value={item.name}>
                      {item.name}
                    </sl-option>
                  ))}
                </sl-select>
                <sl-select
                  id="printing-profile-process"
                  class="param-select"
                  label="Process"
                  clearable
                  disabled={processChoices.length === 0}
                  value={this.processProfile}
                  ref={(el: any) =>
                    (this.profileProcessSelectEl = this.bindElementEvents(
                      this.profileProcessSelectEl,
                      el as HTMLElement | undefined,
                      [['sl-change', this.boundHandleProfileProcessChange]],
                    ) as (HTMLElement & { value?: string }) | undefined)
                  }
                >
                  {processChoices.map(item => (
                    <sl-option key={item.name} value={item.name}>
                      {item.name}
                    </sl-option>
                  ))}
                </sl-select>
              </div>
            </div>
            <div class="reset-btn-slot reset-btn-spacer" aria-hidden="true"></div>
          </div>
        ) : (
          <div class="setting-hint">
            {this.profileIndex?.error || 'Install OrcaSlicer, Bambu Studio, or PrusaSlicer and click Rescan to load printer, filament, and process dropdowns offline.'}
          </div>
        )}
      </div>
    );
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

        <div class="settings-subsection-header">Slicer &amp; Profiles</div>
        {this.renderSlicerSection()}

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
