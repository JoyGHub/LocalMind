import { Component, h, Method, State } from '@stencil/core';
import { Alert } from '../../../services/alert.service';
import { backgroundTasksService, backgroundTasksState } from '../../../services/background-tasks.service';
import { settingsService, settingsState } from '../../../services/settings.service';
import { upscalerService } from '../../../services/upscaler.service';
import {
  UpscalerInstallProgress,
  UpscalerModel,
  UpscalerModelDownloadProgress,
  UpscalerModelsResponse,
  UpscalerOutputFormat,
  UpscalerStatus,
} from '../../../types/interfaces';

type ResettableUpscalerSetting =
  | 'upscalerEnabled'
  | 'autoInstallUpscaler'
  | 'defaultUpscaleScale'
  | 'upscalerOutputFormat'
  | 'upscalerTileSize'
  | 'upscalerGpuId';

const DEFAULT_UPSCALER_ENABLED = true;
const DEFAULT_AUTO_INSTALL_UPSCALER = true;
const DEFAULT_UPSCALE_SCALE = 2;
const DEFAULT_OUTPUT_FORMAT: UpscalerOutputFormat = 'png';
const DEFAULT_TILE_SIZE = 128;
const DEFAULT_GPU_ID = 'auto';
const DEFAULT_UPSCALER_MODEL = 'realesrgan-x4plus';

const IDLE_INSTALL_STATE: UpscalerInstallProgress = {
  status: 'idle',
  stage: 'idle',
  percent: 0,
  message: '',
  error: null,
};

@Component({
  tag: 'localmind-settings-upscaler',
  styleUrl: 'localmind-settings-upscaler.css',
  shadow: true,
})
export class LocalMindSettingsUpscaler {
  @State() status: UpscalerStatus = {
    backendOnline: false,
    installed: false,
    version: null,
    binaryPath: null,
    installPath: 'modules/upscaler/upscayl-ncnn',
    repoUrl: 'https://github.com/upscayl/upscayl-ncnn',
    gpus: [],
    installState: { ...IDLE_INSTALL_STATE },
  };
  @State() modelsResponse: UpscalerModelsResponse = {
    models: [],
    modelsDir: 'models/upscale',
    installedCount: 0,
  };
  @State() modelsLoading = false;
  @State() localActionError = '';
  @State() uninstalling = false;
  @State() private taskTick = 0;

  private isDisconnected = false;
  private statusRequestId = 0;
  private unsubscribeTaskUpdates?: () => void;
  private unsubscribeTaskDone?: () => void;

  private get installing(): boolean {
    return backgroundTasksState.upscalerInstalling;
  }

  private get downloadingModels(): Record<string, UpscalerModelDownloadProgress> {
    return backgroundTasksState.upscalerDownloads;
  }

  private get actionError(): string {
    return this.localActionError || backgroundTasksState.upscalerActionError;
  }

  private set actionError(value: string) {
    this.localActionError = value;
    if (!value) {
      backgroundTasksState.upscalerActionError = '';
    }
  }

  private get effectiveInstallState(): UpscalerInstallProgress {
    if (backgroundTasksState.upscalerInstallProgress) {
      return backgroundTasksState.upscalerInstallProgress;
    }
    return this.status.installState;
  }

  @State() upscalerEnabled = settingsState.upscalerEnabled ?? DEFAULT_UPSCALER_ENABLED;
  @State() autoInstallUpscaler = settingsState.autoInstallUpscaler ?? DEFAULT_AUTO_INSTALL_UPSCALER;
  @State() defaultUpscaleScale = settingsState.defaultUpscaleScale ?? DEFAULT_UPSCALE_SCALE;
  @State() upscalerOutputFormat: UpscalerOutputFormat = settingsState.upscalerOutputFormat ?? DEFAULT_OUTPUT_FORMAT;
  @State() upscalerTileSize = settingsState.upscalerTileSize ?? DEFAULT_TILE_SIZE;
  @State() upscalerGpuId = settingsState.upscalerGpuId ?? DEFAULT_GPU_ID;
  @State() defaultUpscalerModel = settingsState.defaultUpscalerModel || DEFAULT_UPSCALER_MODEL;

  private enabledSwitchEl?: HTMLElement & { checked?: boolean };
  private autoInstallSwitchEl?: HTMLElement & { checked?: boolean };
  private scaleSelectEl?: HTMLElement & { value?: string };
  private formatSelectEl?: HTMLElement & { value?: string };
  private tileSizeSelectEl?: HTMLElement & { value?: string };
  private gpuIdSelectEl?: HTMLElement & { value?: string };

  private boundHandleEnabledChange = (event: Event) => {
    const checked = Boolean((event.target as HTMLInputElement | null)?.checked);
    this.upscalerEnabled = checked;
    settingsService.updateSetting('upscalerEnabled', checked);
  };

  private boundHandleAutoInstallChange = (event: Event) => {
    const checked = Boolean((event.target as HTMLInputElement | null)?.checked);
    this.autoInstallUpscaler = checked;
    settingsService.updateSetting('autoInstallUpscaler', checked);
  };

  private boundHandleScaleChange = (event: Event) => {
    const parsed = Number((event.target as HTMLSelectElement | null)?.value || String(DEFAULT_UPSCALE_SCALE));
    if (Number.isFinite(parsed) && parsed >= 1.5 && parsed <= 8) {
      this.defaultUpscaleScale = parsed;
      settingsService.updateSetting('defaultUpscaleScale', parsed);
    }
  };

  private boundHandleFormatChange = (event: Event) => {
    const val = String((event.target as HTMLSelectElement | null)?.value || DEFAULT_OUTPUT_FORMAT) as UpscalerOutputFormat;
    if (val === 'png' || val === 'jpg' || val === 'webp') {
      this.upscalerOutputFormat = val;
      settingsService.updateSetting('upscalerOutputFormat', val);
    }
  };

  private boundHandleTileSizeChange = (event: Event) => {
    const parsed = Number((event.target as HTMLSelectElement | null)?.value ?? String(DEFAULT_TILE_SIZE));
    if (Number.isInteger(parsed) && (parsed === 0 || parsed >= 32)) {
      this.upscalerTileSize = parsed;
      settingsService.updateSetting('upscalerTileSize', parsed);
    }
  };

  private boundHandleGpuIdChange = (event: Event) => {
    const val = String((event.target as HTMLSelectElement | null)?.value || DEFAULT_GPU_ID).trim() || DEFAULT_GPU_ID;
    this.upscalerGpuId = val;
    settingsService.updateSetting('upscalerGpuId', val);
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
    this.isDisconnected = false;
    this.unsubscribeTaskUpdates = backgroundTasksService.subscribe('upscaler', () => {
      if (!this.isDisconnected) {
        this.taskTick = (this.taskTick + 1) % 1_000_000;
      }
    });
    this.unsubscribeTaskDone = backgroundTasksService.onCompleted('upscaler', () => {
      if (!this.isDisconnected) {
        void this.loadStatus();
      }
    });
    this.syncFromSettings();
    void this.loadStatus();
  }

  disconnectedCallback() {
    this.isDisconnected = true;
    this.statusRequestId++;
    this.unsubscribeTaskUpdates?.();
    this.unsubscribeTaskUpdates = undefined;
    this.unsubscribeTaskDone?.();
    this.unsubscribeTaskDone = undefined;
    this.bindElementEvents(this.enabledSwitchEl, undefined, [['sl-change', this.boundHandleEnabledChange]]);
    this.bindElementEvents(this.autoInstallSwitchEl, undefined, [['sl-change', this.boundHandleAutoInstallChange]]);
    this.bindElementEvents(this.scaleSelectEl, undefined, [['sl-change', this.boundHandleScaleChange]]);
    this.bindElementEvents(this.formatSelectEl, undefined, [['sl-change', this.boundHandleFormatChange]]);
    this.bindElementEvents(this.tileSizeSelectEl, undefined, [['sl-change', this.boundHandleTileSizeChange]]);
    this.bindElementEvents(this.gpuIdSelectEl, undefined, [['sl-change', this.boundHandleGpuIdChange]]);
  }

  syncFromSettings() {
    this.upscalerEnabled = settingsState.upscalerEnabled ?? DEFAULT_UPSCALER_ENABLED;
    this.autoInstallUpscaler = settingsState.autoInstallUpscaler ?? DEFAULT_AUTO_INSTALL_UPSCALER;
    this.defaultUpscaleScale = settingsState.defaultUpscaleScale ?? DEFAULT_UPSCALE_SCALE;
    this.upscalerOutputFormat = settingsState.upscalerOutputFormat ?? DEFAULT_OUTPUT_FORMAT;
    this.upscalerTileSize = settingsState.upscalerTileSize ?? DEFAULT_TILE_SIZE;
    this.upscalerGpuId = settingsState.upscalerGpuId || DEFAULT_GPU_ID;
    this.defaultUpscalerModel = settingsState.defaultUpscalerModel || DEFAULT_UPSCALER_MODEL;
  }

  @Method()
  async commitCurrentValues() {
    settingsService.updateSetting('upscalerEnabled', this.upscalerEnabled);
    settingsService.updateSetting('autoInstallUpscaler', this.autoInstallUpscaler);
    settingsService.updateSetting('defaultUpscaleScale', this.defaultUpscaleScale);
    settingsService.updateSetting('upscalerOutputFormat', this.upscalerOutputFormat);
    settingsService.updateSetting('upscalerTileSize', this.upscalerTileSize);
    settingsService.updateSetting('upscalerGpuId', this.upscalerGpuId);
    settingsService.updateSetting('defaultUpscalerModel', this.defaultUpscalerModel);
  }

  async loadStatus() {
    const requestId = ++this.statusRequestId;
    const status = await upscalerService.getStatus();
    if (this.isDisconnected || requestId !== this.statusRequestId) return;
    this.status = status;
    if (this.status.installed) {
      await this.loadModels(requestId);
    } else {
      this.modelsResponse = {
        models: [],
        modelsDir: this.status.modelsDir || 'models/upscale',
        installedCount: 0,
      };
      backgroundTasksService.reconcileUpscaler(this.status);
    }
  }

  async loadModels(requestId?: number) {
    this.modelsLoading = true;
    try {
      const modelsResponse = await upscalerService.getModels();
      if (this.isDisconnected || (requestId !== undefined && requestId !== this.statusRequestId)) return;
      this.modelsResponse = modelsResponse;
      backgroundTasksService.reconcileUpscaler(this.status, this.modelsResponse);
    } finally {
      if (!this.isDisconnected) {
        this.modelsLoading = false;
      }
    }
  }

  get isBusy(): boolean {
    return (
      this.installing ||
      this.effectiveInstallState.status === 'installing' ||
      this.uninstalling ||
      Object.keys(this.downloadingModels).length > 0
    );
  }

  private handleResetSetting(key: ResettableUpscalerSetting) {
    switch (key) {
      case 'upscalerEnabled':
        this.upscalerEnabled = DEFAULT_UPSCALER_ENABLED;
        if (this.enabledSwitchEl) this.enabledSwitchEl.checked = DEFAULT_UPSCALER_ENABLED;
        settingsService.updateSetting('upscalerEnabled', DEFAULT_UPSCALER_ENABLED);
        break;
      case 'autoInstallUpscaler':
        this.autoInstallUpscaler = DEFAULT_AUTO_INSTALL_UPSCALER;
        if (this.autoInstallSwitchEl) this.autoInstallSwitchEl.checked = DEFAULT_AUTO_INSTALL_UPSCALER;
        settingsService.updateSetting('autoInstallUpscaler', DEFAULT_AUTO_INSTALL_UPSCALER);
        break;
      case 'defaultUpscaleScale':
        this.defaultUpscaleScale = DEFAULT_UPSCALE_SCALE;
        if (this.scaleSelectEl) this.scaleSelectEl.value = String(DEFAULT_UPSCALE_SCALE);
        settingsService.updateSetting('defaultUpscaleScale', DEFAULT_UPSCALE_SCALE);
        break;
      case 'upscalerOutputFormat':
        this.upscalerOutputFormat = DEFAULT_OUTPUT_FORMAT;
        if (this.formatSelectEl) this.formatSelectEl.value = DEFAULT_OUTPUT_FORMAT;
        settingsService.updateSetting('upscalerOutputFormat', DEFAULT_OUTPUT_FORMAT);
        break;
      case 'upscalerTileSize':
        this.upscalerTileSize = DEFAULT_TILE_SIZE;
        if (this.tileSizeSelectEl) this.tileSizeSelectEl.value = String(DEFAULT_TILE_SIZE);
        settingsService.updateSetting('upscalerTileSize', DEFAULT_TILE_SIZE);
        break;
      case 'upscalerGpuId':
        this.upscalerGpuId = DEFAULT_GPU_ID;
        if (this.gpuIdSelectEl) this.gpuIdSelectEl.value = DEFAULT_GPU_ID;
        settingsService.updateSetting('upscalerGpuId', DEFAULT_GPU_ID);
        break;
    }
  }

  async install() {
    if (this.installing || this.effectiveInstallState.status === 'installing' || this.uninstalling) return;
    this.actionError = '';

    try {
      const updatedStatus = await backgroundTasksService.installUpscalerEngine();
      if (this.isDisconnected) return;
      this.status = updatedStatus;
      if (this.status.installed) {
        await this.loadModels();
      }
    } catch {
      // Error state and alert are handled by backgroundTasksService.
    }
  }

  async uninstall() {
    this.actionError = '';
    this.uninstalling = true;
    try {
      this.status = await upscalerService.uninstallEngine();
      this.modelsResponse = {
        models: [],
        modelsDir: this.status.modelsDir || 'models/upscale',
        installedCount: 0,
      };
      Alert.success('upscayl-ncnn was uninstalled. Custom models in models/upscale/ were kept.');
    } catch (error) {
      const message = error instanceof Error ? error.message : 'upscayl-ncnn uninstall failed.';
      this.actionError = message;
      Alert.error(message);
    } finally {
      this.uninstalling = false;
    }
  }

  setDefaultModel(model: UpscalerModel) {
    this.defaultUpscalerModel = model.id;
    settingsService.updateSetting('defaultUpscalerModel', model.id);
    Alert.success(`${model.name} set as the default upscaler model.`);
  }

  async downloadModel(model: UpscalerModel) {
    if (this.downloadingModels[model.id] || this.installing || this.effectiveInstallState.status === 'installing' || this.uninstalling) return;
    this.actionError = '';
    await backgroundTasksService.downloadUpscalerModel(model);
  }

  async deleteModel(model: UpscalerModel) {
    this.actionError = '';
    try {
      await upscalerService.deleteModel(model.id);
      if (this.defaultUpscalerModel === model.id) {
        this.defaultUpscalerModel = DEFAULT_UPSCALER_MODEL;
        settingsService.updateSetting('defaultUpscalerModel', DEFAULT_UPSCALER_MODEL);
      }
      await this.loadModels();
      Alert.success(`${model.name} deleted successfully.`);
    } catch (error) {
      const message = error instanceof Error ? error.message : `Failed to delete ${model.name}.`;
      this.actionError = message;
      Alert.error(message);
    }
  }

  private sortedModels(): UpscalerModel[] {
    const defaultId = this.defaultUpscalerModel;
    return [...this.modelsResponse.models].sort((a, b) => {
      const aDefault = a.id === defaultId ? 0 : 1;
      const bDefault = b.id === defaultId ? 0 : 1;
      if (aDefault !== bDefault) return aDefault - bDefault;

      const aInstalled = a.installed ? 0 : 1;
      const bInstalled = b.installed ? 0 : 1;
      return aInstalled - bInstalled;
    });
  }

  private renderResetButton(key: ResettableUpscalerSetting) {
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

  private renderStatusBadge() {
    const installState = this.effectiveInstallState;
    if (this.installing || installState.status === 'installing') {
      return (
        <span class="status-badge status-active">
          <span class="status-dot"></span>
          <span>Installing…</span>
        </span>
      );
    }
    if (installState.status === 'error' || this.actionError) {
      return (
        <span class="status-badge status-error">
          <span class="status-dot"></span>
          <span>Error</span>
        </span>
      );
    }
    if (this.status.installed) {
      return (
        <span class="status-badge status-installed">
          <sl-icon name="check-circle-fill" aria-hidden="true"></sl-icon>
          <span>Installed</span>
        </span>
      );
    }
    return (
      <span class="status-badge">
        <span class="status-dot"></span>
        <span>Not installed</span>
      </span>
    );
  }

  private renderGeneralSection() {
    return (
      <div class="settings-grid">
        <div class="setting-row">
          <div class="setting-card">
            <div class="setting-info">
              <div class="setting-title">Enable image upscaler</div>
              <div class="setting-description">Upscale images locally with upscayl-ncnn.</div>
            </div>
            <div class="setting-control switch-control">
              <sl-switch
                checked={this.upscalerEnabled}
                aria-label="Enable image upscaler"
                ref={(el: any) =>
                  (this.enabledSwitchEl = this.bindElementEvents(this.enabledSwitchEl, el as HTMLElement | undefined, [['sl-change', this.boundHandleEnabledChange]]) as
                    | (HTMLElement & { checked?: boolean })
                    | undefined)
                }
              ></sl-switch>
            </div>
          </div>
          {this.renderResetButton('upscalerEnabled')}
        </div>

        <div class="setting-row">
          <div class="setting-card">
            <div class="setting-info">
              <div class="setting-title">Auto-install on first use</div>
              <div class="setting-description">Download upscayl-ncnn (~50 MB) automatically when needed.</div>
            </div>
            <div class="setting-control switch-control">
              <sl-switch
                checked={this.autoInstallUpscaler}
                aria-label="Auto-install on first use"
                ref={(el: any) =>
                  (this.autoInstallSwitchEl = this.bindElementEvents(this.autoInstallSwitchEl, el as HTMLElement | undefined, [
                    ['sl-change', this.boundHandleAutoInstallChange],
                  ]) as (HTMLElement & { checked?: boolean }) | undefined)
                }
              ></sl-switch>
            </div>
          </div>
          {this.renderResetButton('autoInstallUpscaler')}
        </div>
      </div>
    );
  }

  private renderEngineCard() {
    const progress = this.effectiveInstallState;
    const isInstalling = this.installing || progress.status === 'installing';

    return (
      <div class="setting-row">
        <div class="setting-card engine-card">
          <div class="engine-header">
            <div class="engine-heading">
              <div class="engine-icon">
                <sl-icon name="arrows-angle-expand" aria-hidden="true"></sl-icon>
              </div>
              <div class="engine-heading-text">
                <div class="engine-title-row">
                  <span class="engine-title">upscayl-ncnn</span>
                  {this.renderStatusBadge()}
                </div>
                <div class="engine-meta-line">
                  <a class="inline-link" href={this.status.repoUrl || 'https://github.com/upscayl/upscayl-ncnn'} target="_blank" rel="noopener noreferrer">
                    github.com/upscayl/upscayl-ncnn
                    <sl-icon name="box-arrow-up-right" aria-hidden="true"></sl-icon>
                  </a>
                  <span class="engine-installed-meta">
                    · Vulkan GPU
                    {this.status.installed && this.status.version ? ` · ${this.status.version}` : ''}
                  </span>
                </div>
              </div>
            </div>

            <div class="engine-actions">
              {!this.status.installed ? (
                <sl-button variant="primary" disabled={this.isBusy || !this.status.backendOnline} onClick={() => this.install()}>
                  <sl-icon slot="prefix" name="download"></sl-icon>
                  Install
                </sl-button>
              ) : (
                <div class="engine-action-group">
                  <sl-button variant="default" size="small" disabled={this.isBusy} onClick={() => this.install()}>
                    <sl-icon slot="prefix" name="arrow-repeat"></sl-icon>
                    Update
                  </sl-button>
                  <sl-button variant="danger" size="small" outline disabled={this.isBusy} loading={this.uninstalling} onClick={() => this.uninstall()}>
                    Uninstall
                  </sl-button>
                </div>
              )}
            </div>
          </div>

          <div class="engine-meta-row">
            <span class="engine-meta-label">Install path</span>
            <span class="install-path">{this.status.installPath || 'modules/upscaler/upscayl-ncnn'}</span>
          </div>

          {isInstalling && (
            <div class="progress-block progress-block--divided">
              <sl-progress-bar value={progress.percent || 0}></sl-progress-bar>
              <div class="progress-message">
                {progress.percent}% · {progress.message || 'Installing…'}
              </div>
            </div>
          )}
        </div>
        <div class="reset-btn-slot reset-btn-spacer" aria-hidden="true"></div>
      </div>
    );
  }

  private renderPreferencesSection() {
    return (
      <div class="settings-grid">
        <div class="setting-row">
          <div class="setting-card">
            <div class="setting-info">
              <div class="setting-title">Default scale</div>
              <div class="setting-description">Multiplier used when none is requested.</div>
            </div>
            <div class="setting-control">
              <sl-select
                class="param-select"
                placement="bottom"
                aria-label="Default scale"
                value={String(this.defaultUpscaleScale)}
                ref={(el: any) =>
                  (this.scaleSelectEl = this.bindElementEvents(this.scaleSelectEl, el as HTMLElement | undefined, [['sl-change', this.boundHandleScaleChange]]) as
                    | (HTMLElement & { value?: string })
                    | undefined)
                }
              >
                <sl-option value="2">2x (Recommended)</sl-option>
                <sl-option value="3">3x</sl-option>
                <sl-option value="4">4x</sl-option>
              </sl-select>
            </div>
          </div>
          {this.renderResetButton('defaultUpscaleScale')}
        </div>

        <div class="setting-row">
          <div class="setting-card">
            <div class="setting-info">
              <div class="setting-title">Output format</div>
              <div class="setting-description">File format for saved upscaled images.</div>
            </div>
            <div class="setting-control">
              <sl-select
                class="param-select"
                placement="bottom"
                aria-label="Output format"
                value={this.upscalerOutputFormat}
                ref={(el: any) =>
                  (this.formatSelectEl = this.bindElementEvents(this.formatSelectEl, el as HTMLElement | undefined, [['sl-change', this.boundHandleFormatChange]]) as
                    | (HTMLElement & { value?: string })
                    | undefined)
                }
              >
                <sl-option value="png">PNG (Lossless)</sl-option>
                <sl-option value="webp">WEBP (Balanced)</sl-option>
                <sl-option value="jpg">JPG (Compact)</sl-option>
              </sl-select>
            </div>
          </div>
          {this.renderResetButton('upscalerOutputFormat')}
        </div>

        <div class="setting-row">
          <div class="setting-card">
            <div class="setting-info">
              <div class="setting-title">Vulkan tile size</div>
              <div class="setting-description">Lower values reduce peak VRAM usage.</div>
            </div>
            <div class="setting-control">
              <sl-select
                class="param-select"
                placement="bottom"
                aria-label="Vulkan tile size"
                value={String(this.upscalerTileSize)}
                ref={(el: any) =>
                  (this.tileSizeSelectEl = this.bindElementEvents(this.tileSizeSelectEl, el as HTMLElement | undefined, [['sl-change', this.boundHandleTileSizeChange]]) as
                    | (HTMLElement & { value?: string })
                    | undefined)
                }
              >
                <sl-option value="0">0 (Auto)</sl-option>
                <sl-option value="64">64 (Low VRAM)</sl-option>
                <sl-option value="128">128 (Recommended)</sl-option>
                <sl-option value="256">256 (Faster)</sl-option>
              </sl-select>
            </div>
          </div>
          {this.renderResetButton('upscalerTileSize')}
        </div>

        <div class="setting-row">
          <div class="setting-card">
            <div class="setting-info">
              <div class="setting-title">GPU device</div>
              <div class="setting-description">Auto-detect or pin a specific Vulkan GPU.</div>
            </div>
            <div class="setting-control">
              <sl-select
                class="param-select"
                placement="bottom"
                aria-label="GPU device"
                value={this.upscalerGpuId}
                ref={(el: any) =>
                  (this.gpuIdSelectEl = this.bindElementEvents(this.gpuIdSelectEl, el as HTMLElement | undefined, [['sl-change', this.boundHandleGpuIdChange]]) as
                    | (HTMLElement & { value?: string })
                    | undefined)
                }
              >
                <sl-option value="auto">Auto</sl-option>
                {(this.status.gpus || []).map(gpu => (
                  <sl-option key={gpu.id} value={gpu.id}>
                    GPU {gpu.id} — {gpu.name}
                  </sl-option>
                ))}
                {this.upscalerGpuId !== 'auto' && !(this.status.gpus || []).some(gpu => gpu.id === this.upscalerGpuId) && (
                  <sl-option value={this.upscalerGpuId}>
                    GPU {this.upscalerGpuId} ({(this.status.gpus || []).length > 0 ? 'Not detected' : 'Saved'})
                  </sl-option>
                )}
              </sl-select>
            </div>
          </div>
          {this.renderResetButton('upscalerGpuId')}
        </div>
      </div>
    );
  }

  private renderModelRow(model: UpscalerModel) {
    const isDefault = this.defaultUpscalerModel === model.id;
    const downloadProgress = this.downloadingModels[model.id];
    const isDownloading = Boolean(downloadProgress);
    const styleLabel = model.style ? model.style.charAt(0).toUpperCase() + model.style.slice(1) : 'General';

    return (
      <div class={{ 'model-row': true, 'is-default': isDefault }} key={model.id}>
        <div class="model-row-main">
          <div class="model-cell-info">
            <div class="model-name-row">
              <span class="model-name">{model.name}</span>
              {isDefault && <span class="model-pill model-pill-accent">Default</span>}
              {model.bundled && <span class="model-pill">Bundled</span>}
              {model.isCustom && <span class="model-pill">Custom</span>}
            </div>
            <div class="model-subtitle" title={model.description}>
              {model.description}
            </div>
          </div>

          <div class="model-cell-meta style-col numeric-col">
            <span class="model-primary-meta">{styleLabel}</span>
            {model.scale ? <span class="model-secondary-meta">{model.scale}x</span> : null}
          </div>

          <div class="model-cell-meta size-col numeric-col">
            <span class="model-primary-meta">{model.sizeLabel || '—'}</span>
          </div>

          <div class="model-cell-status">
            {isDownloading && downloadProgress ? (
              <span class="row-status status-downloading">{downloadProgress.percent}%</span>
            ) : model.installed ? (
              <span class="row-status status-downloaded">
                <span class="status-dot"></span>
                <span>Installed</span>
              </span>
            ) : null}
          </div>

          <div class="model-cell-actions">
            {model.installed ? (
              <div class="model-action-group">
                {!isDefault && (
                  <sl-tooltip content="Set as default" placement="bottom">
                    <sl-icon-button
                      class="model-action-btn default-model-btn"
                      name="star"
                      label={`Set ${model.name} as default`}
                      onClick={(event: MouseEvent) => {
                        this.setDefaultModel(model);
                        (event.currentTarget as HTMLElement | null)?.blur?.();
                      }}
                    ></sl-icon-button>
                  </sl-tooltip>
                )}
                {!model.bundled && (
                  <sl-tooltip content="Delete" placement="bottom">
                    <sl-icon-button
                      class="model-action-btn delete-model-btn"
                      name="trash"
                      label={`Delete ${model.name}`}
                      disabled={this.isBusy}
                      onClick={() => this.deleteModel(model)}
                    ></sl-icon-button>
                  </sl-tooltip>
                )}
              </div>
            ) : (
              <sl-tooltip content={isDownloading ? 'Downloading…' : 'Download'} placement="bottom">
                <sl-icon-button
                  class="model-action-btn download-model-btn"
                  name="download"
                  label={`Download ${model.name}`}
                  disabled={isDownloading || this.installing || this.uninstalling}
                  onClick={() => this.downloadModel(model)}
                ></sl-icon-button>
              </sl-tooltip>
            )}
          </div>
        </div>

        {isDownloading && downloadProgress && (
          <div class="model-download-progress">
            <sl-progress-bar value={downloadProgress.percent || 0}></sl-progress-bar>
            <div class="model-progress-message">
              File {downloadProgress.fileIndex}/{downloadProgress.totalFiles}
              {downloadProgress.fileName ? ` · ${downloadProgress.fileName}` : ''} ({downloadProgress.percent}%)
            </div>
          </div>
        )}
      </div>
    );
  }

  private renderModelsSection() {
    const models = this.sortedModels();
    const installedCount = this.modelsResponse.installedCount;
    const totalCount = models.length;

    return (
      <div class="models-section">
        <div class="setting-row subsection-header-row">
          <div class="subsection-header-content">
            <div class="subsection-title-group">
              <span class="subsection-title">Upscaler Models</span>
              {this.status.installed && (
                <code class="setting-param">
                  {installedCount} / {totalCount} installed
                </code>
              )}
            </div>
            {this.status.installed && (
              <div class="subsection-actions">
                <sl-icon-button class="refresh-btn" name="arrow-clockwise" label="Refresh upscaler models" onClick={() => this.loadModels()}></sl-icon-button>
              </div>
            )}
          </div>
          <div class="reset-btn-slot reset-btn-spacer" aria-hidden="true"></div>
        </div>

        <div class="setting-row">
          {!this.status.installed ? (
            <div class="models-placeholder">Install upscayl-ncnn above to browse and download upscaler models.</div>
          ) : (
            <div class="models-table-card">
              {this.modelsLoading ? (
                <div class="models-loading">
                  <sl-spinner></sl-spinner>
                  <span>Loading models…</span>
                </div>
              ) : models.length > 0 ? (
                <div class="models-table">
                  <div class="models-table-header">
                    <span>Model</span>
                    <span class="numeric-col style-col">Style</span>
                    <span class="numeric-col size-col">Size</span>
                    <span class="status-col">Status</span>
                    <span class="actions-col">Actions</span>
                  </div>
                  {models.map(model => this.renderModelRow(model))}
                </div>
              ) : (
                <div class="empty-state">No upscaler models available.</div>
              )}
            </div>
          )}
          <div class="reset-btn-slot reset-btn-spacer" aria-hidden="true"></div>
        </div>

        {this.status.installed && this.modelsResponse.modelsDir && (
          <div class="setting-row">
            <div class="models-dir-note">
              <span>Custom models folder:</span> <span class="install-path">{this.modelsResponse.modelsDir}</span>
            </div>
            <div class="reset-btn-slot reset-btn-spacer" aria-hidden="true"></div>
          </div>
        )}
      </div>
    );
  }

  render() {
    return (
      <div class="settings-section">
        <div class="settings-header">Image Upscaler</div>

        {this.renderGeneralSection()}

        <div class="settings-subsection-header">Engine</div>
        <div class="settings-grid">
          {!this.status.backendOnline && (
            <div class="setting-row">
              <div class="status-notice warning">
                <sl-icon name="exclamation-triangle" aria-hidden="true"></sl-icon>
                <span>Upscaler backend is offline. Start the server on port 5000 to manage installation and models.</span>
              </div>
              <div class="reset-btn-slot reset-btn-spacer" aria-hidden="true"></div>
            </div>
          )}

          {this.actionError && (
            <div class="setting-row">
              <div class="status-notice danger" role="alert">
                <div class="status-notice-content">
                  <sl-icon name="exclamation-octagon" aria-hidden="true"></sl-icon>
                  <span>{this.actionError}</span>
                </div>
                <sl-button size="small" variant="default" onClick={() => this.loadStatus()}>
                  Refresh
                </sl-button>
              </div>
              <div class="reset-btn-slot reset-btn-spacer" aria-hidden="true"></div>
            </div>
          )}

          {this.renderEngineCard()}
        </div>

        <div class="settings-subsection-header">Preferences</div>
        {this.renderPreferencesSection()}

        {this.renderModelsSection()}
      </div>
    );
  }
}
