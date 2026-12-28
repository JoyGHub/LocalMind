import { Component, h, Method, State } from '@stencil/core';
import { Alert } from '../../../services/alert.service';
import { backgroundTasksService, backgroundTasksState } from '../../../services/background-tasks.service';
import { settingsService, settingsState } from '../../../services/settings.service';
import { audioRecorderService } from '../../../services/speech-recognition.service';
import { TranscriptionComputeType, TranscriptionDeviceType, WhisperModelInfo, WhisperStatus } from '../../../types/interfaces';

type ResettableVoiceSetting = 'transcriptionLanguage' | 'transcriptionDevice' | 'transcriptionComputeType' | 'keepWhisperLoaded';

const DEFAULT_MODEL = 'small';
const DEFAULT_LANGUAGE = 'auto';
const DEFAULT_DEVICE: TranscriptionDeviceType = 'auto';
const DEFAULT_COMPUTE_TYPE: TranscriptionComputeType = 'auto';
const DEFAULT_KEEP_LOADED = true;

const LANGUAGE_OPTIONS = [
  { value: 'auto', label: 'Auto-detect' },
  { value: 'en', label: 'English' },
  { value: 'ro', label: 'Romanian' },
  { value: 'es', label: 'Spanish' },
  { value: 'fr', label: 'French' },
  { value: 'de', label: 'German' },
  { value: 'it', label: 'Italian' },
  { value: 'pt', label: 'Portuguese' },
];

const DEVICE_OPTIONS: ReadonlyArray<{ value: TranscriptionDeviceType; label: string }> = [
  { value: 'auto', label: 'Auto (Prefer GPU)' },
  { value: 'cuda', label: 'CUDA (GPU)' },
  { value: 'cpu', label: 'CPU' },
];

const COMPUTE_OPTIONS: ReadonlyArray<{ value: TranscriptionComputeType; label: string; gpuOnly?: boolean }> = [
  { value: 'auto', label: 'Auto (Recommended)' },
  { value: 'int8_float16', label: 'int8_float16 (GPU, low VRAM)', gpuOnly: true },
  { value: 'int8', label: 'int8 (Lowest memory)' },
  { value: 'float16', label: 'float16 (GPU)', gpuOnly: true },
];

function isGpuOnlyCompute(computeType: TranscriptionComputeType): boolean {
  return computeType === 'int8_float16' || computeType === 'float16';
}

@Component({
  tag: 'localmind-settings-voice',
  styleUrl: 'localmind-settings-voice.css',
  shadow: true,
})
export class LocalMindSettingsVoice {
  @State() status: WhisperStatus = {
    backendOnline: false,
    activeModel: settingsState.transcriptionModel || DEFAULT_MODEL,
    actualDevice: 'cpu',
    gpuName: null,
    computeType: null,
    fallbackReason: null,
    isLoaded: false,
  };
  @State() models: WhisperModelInfo[] = [];
  @State() loading = true;
  @State() preloading = false;
  @State() unloading = false;
  @State() deletingModelId: string | null = null;
  @State() private taskTick = 0;

  private unsubscribeTaskUpdates?: () => void;
  private unsubscribeTaskDone?: () => void;
  private suppressNextRevisionRefresh = false;

  private get downloadingModelId(): string | null {
    const keys = Object.keys(backgroundTasksState.whisperDownloads);
    return keys.length > 0 ? keys[0] : null;
  }

  private isModelDownloading(modelId: string): boolean {
    return Boolean(backgroundTasksState.whisperDownloads[modelId]);
  }

  @State() selectedModel: string = settingsState.transcriptionModel || DEFAULT_MODEL;
  @State() selectedLanguage: string = settingsState.transcriptionLanguage || DEFAULT_LANGUAGE;
  @State() selectedDevice: TranscriptionDeviceType = settingsState.transcriptionDevice || DEFAULT_DEVICE;
  @State() selectedComputeType: TranscriptionComputeType = settingsState.transcriptionComputeType || DEFAULT_COMPUTE_TYPE;
  @State() keepLoaded: boolean = settingsState.keepWhisperLoaded ?? DEFAULT_KEEP_LOADED;

  private languageSelectEl?: HTMLElement & { value?: string };
  private deviceSelectEl?: HTMLElement & { value?: string };
  private computeSelectEl?: HTMLElement & { value?: string };
  private keepLoadedSwitchEl?: HTMLElement & { checked?: boolean };
  private isDisconnected = false;
  private refreshRequestId = 0;

  private boundHandleLanguageChange: EventListener = event => this.handleLanguageChange(event);
  private boundHandleDeviceChange: EventListener = event => this.handleDeviceChange(event);
  private boundHandleComputeChange: EventListener = event => this.handleComputeChange(event);
  private boundHandleKeepLoadedChange: EventListener = event => this.handleKeepLoadedChange(event);

  componentWillLoad() {
    this.isDisconnected = false;
    this.unsubscribeTaskUpdates = backgroundTasksService.subscribe('whisper', () => {
      if (!this.isDisconnected) {
        this.taskTick = (this.taskTick + 1) % 1_000_000;
      }
    });
    this.unsubscribeTaskDone = backgroundTasksService.onCompleted('whisper', () => {
      if (this.suppressNextRevisionRefresh) {
        this.suppressNextRevisionRefresh = false;
        return;
      }
      if (!this.isDisconnected) {
        this.syncFromSettings();
        void this.refreshAll();
      }
    });
    this.syncFromSettings();
    void this.refreshAll();
  }

  disconnectedCallback() {
    this.isDisconnected = true;
    this.refreshRequestId++;
    this.unsubscribeTaskUpdates?.();
    this.unsubscribeTaskUpdates = undefined;
    this.unsubscribeTaskDone?.();
    this.unsubscribeTaskDone = undefined;
    this.languageSelectEl = this.bindElementEvent(this.languageSelectEl, undefined, this.boundHandleLanguageChange);
    this.deviceSelectEl = this.bindElementEvent(this.deviceSelectEl, undefined, this.boundHandleDeviceChange);
    this.computeSelectEl = this.bindElementEvent(this.computeSelectEl, undefined, this.boundHandleComputeChange);
    this.keepLoadedSwitchEl = this.bindElementEvent(this.keepLoadedSwitchEl, undefined, this.boundHandleKeepLoadedChange);
  }

  private bindElementEvent<T extends HTMLElement>(current: T | undefined, next: T | undefined, handler: EventListener): T | undefined {
    if (current === next) return current;
    current?.removeEventListener('sl-change', handler);
    next?.addEventListener('sl-change', handler);
    return next;
  }

  syncFromSettings() {
    this.selectedModel = settingsState.transcriptionModel || DEFAULT_MODEL;
    this.selectedLanguage = settingsState.transcriptionLanguage || DEFAULT_LANGUAGE;
    this.selectedDevice = settingsState.transcriptionDevice || DEFAULT_DEVICE;
    this.selectedComputeType = settingsState.transcriptionComputeType || DEFAULT_COMPUTE_TYPE;
    this.keepLoaded = settingsState.keepWhisperLoaded ?? DEFAULT_KEEP_LOADED;
  }

  @Method()
  async commitCurrentValues() {
    const language = (this.languageSelectEl?.value ?? this.selectedLanguage) || DEFAULT_LANGUAGE;
    const device = ((this.deviceSelectEl?.value ?? this.selectedDevice) || DEFAULT_DEVICE) as TranscriptionDeviceType;
    const computeType = ((this.computeSelectEl?.value ?? this.selectedComputeType) || DEFAULT_COMPUTE_TYPE) as TranscriptionComputeType;
    const keepLoaded = this.keepLoadedSwitchEl?.checked !== undefined ? Boolean(this.keepLoadedSwitchEl.checked) : this.keepLoaded;

    this.selectedLanguage = language;
    this.selectedDevice = device;
    this.selectedComputeType = computeType;
    this.keepLoaded = keepLoaded;

    settingsService.updateSetting('transcriptionModel', this.selectedModel);
    settingsService.updateSetting('transcriptionLanguage', language);
    settingsService.updateSetting('transcriptionDevice', device);
    settingsService.updateSetting('transcriptionComputeType', computeType);
    settingsService.updateSetting('keepWhisperLoaded', keepLoaded);
  }

  private get installedModels(): WhisperModelInfo[] {
    return this.models.filter(model => model.installed);
  }

  private get needsReload(): boolean {
    if (!this.status.isLoaded) return false;
    if (this.status.activeModel !== this.selectedModel) return true;
    if (this.selectedDevice !== 'auto' && this.status.actualDevice !== this.selectedDevice && !this.status.fallbackReason) {
      return true;
    }
    if (this.selectedComputeType !== 'auto' && this.status.computeType !== this.selectedComputeType) {
      const cpuOverridesGpuCompute = this.status.actualDevice === 'cpu' && isGpuOnlyCompute(this.selectedComputeType);
      if (!cpuOverridesGpuCompute) return true;
    }
    return false;
  }

  private hasSelectedInstalledModel(): boolean {
    return this.models.some(model => model.id === this.selectedModel && model.installed);
  }

  private sortedModels(): WhisperModelInfo[] {
    const selectedId = this.selectedModel;
    return [...this.models].sort((a, b) => {
      const aDefault = a.installed && a.id === selectedId ? 0 : 1;
      const bDefault = b.installed && b.id === selectedId ? 0 : 1;
      if (aDefault !== bDefault) return aDefault - bDefault;

      const aInstalled = a.installed ? 0 : 1;
      const bInstalled = b.installed ? 0 : 1;
      return aInstalled - bInstalled;
    });
  }

  async refreshAll() {
    const requestId = ++this.refreshRequestId;
    this.loading = true;
    try {
      const status = await audioRecorderService.getStatus();
      if (this.isDisconnected || requestId !== this.refreshRequestId) return;
      this.status = status;

      if (status.backendOnline) {
        const models = await audioRecorderService.getModels();
        if (this.isDisconnected || requestId !== this.refreshRequestId) return;
        this.models = models;
        backgroundTasksService.reconcileWhisper(this.status, this.models);
      } else {
        this.models = [];
      }
    } catch (error) {
      if (this.isDisconnected || requestId !== this.refreshRequestId) return;
      console.error('Failed to load Whisper status/models:', error);
    } finally {
      if (!this.isDisconnected && requestId === this.refreshRequestId) {
        this.loading = false;
      }
    }
  }

  async handleWarmUp() {
    if (!this.hasSelectedInstalledModel()) {
      Alert.error('Download the selected Whisper model before warming it up.');
      return;
    }

    const wasLoaded = this.status.isLoaded;
    this.preloading = true;
    try {
      await this.commitCurrentValues();
      const status = await audioRecorderService.preloadModel(this.selectedModel);
      const models = await audioRecorderService.getModels();
      if (this.isDisconnected) return;
      this.status = status;
      this.models = models;
      const action = wasLoaded ? 'reloaded' : 'loaded';
      Alert.success(`Whisper "${status.activeModel}" ${action} on ${status.actualDevice.toUpperCase()}.`);
    } catch (err: any) {
      if (this.isDisconnected) return;
      Alert.error(err?.message || 'Failed to warm up Whisper model.');
    } finally {
      if (!this.isDisconnected) {
        this.preloading = false;
      }
    }
  }

  async handleUnload() {
    this.unloading = true;
    try {
      const status = await audioRecorderService.unloadModel();
      if (this.isDisconnected) return;
      this.status = status;
      Alert.success('Whisper model unloaded.');
    } catch (err: any) {
      if (this.isDisconnected) return;
      Alert.error(err?.message || 'Failed to unload Whisper model.');
    } finally {
      if (!this.isDisconnected) {
        this.unloading = false;
      }
    }
  }

  async handleDownloadModel(modelId: string) {
    if (this.isModelDownloading(modelId) || this.deletingModelId === modelId) return;

    const hadSelectedInstalled = this.hasSelectedInstalledModel();
    this.suppressNextRevisionRefresh = true;
    try {
      const status = await backgroundTasksService.downloadWhisperModel(modelId, {
        autoSelectIfNoneInstalled: !hadSelectedInstalled,
      });
      if (this.isDisconnected) return;
      this.status = status;
      this.syncFromSettings();
      const models = await audioRecorderService.getModels();
      if (this.isDisconnected) return;
      this.models = models;
    } catch {
      // Error alert is handled by backgroundTasksService.
    } finally {
      this.suppressNextRevisionRefresh = false;
    }
  }

  async handleDeleteModel(modelId: string) {
    if (this.deletingModelId !== null || this.isModelDownloading(modelId)) return;

    this.deletingModelId = modelId;
    try {
      await audioRecorderService.deleteModel(modelId);
      const status = await audioRecorderService.getStatus();
      const models = status.backendOnline ? await audioRecorderService.getModels() : [];
      if (this.isDisconnected) return;

      this.status = status;
      this.models = models;

      if (this.selectedModel === modelId) {
        const remainingInstalled = models.filter(model => model.installed);
        const fallbackModel = remainingInstalled.find(model => model.recommended) || remainingInstalled[0];
        const nextModelId = fallbackModel ? fallbackModel.id : DEFAULT_MODEL;
        this.selectedModel = nextModelId;
        settingsService.updateSetting('transcriptionModel', nextModelId);
      }

      Alert.success(`Removed "${modelId}".`);
    } catch (err: any) {
      if (this.isDisconnected) return;
      Alert.error(err?.message || `Failed to delete "${modelId}".`);
    } finally {
      if (!this.isDisconnected) {
        this.deletingModelId = null;
      }
    }
  }

  async handleUseModel(modelId: string) {
    if (this.preloading || this.unloading || this.deletingModelId !== null) return;
    if (!this.models.some(model => model.id === modelId && model.installed)) return;

    this.selectedModel = modelId;
    settingsService.updateSetting('transcriptionModel', modelId);

    if (this.keepLoaded && this.status.backendOnline) {
      this.preloading = true;
      try {
        const status = await audioRecorderService.preloadModel(modelId);
        const models = await audioRecorderService.getModels();
        if (this.isDisconnected) return;
        this.status = status;
        this.models = models;
      } catch (err: any) {
        if (this.isDisconnected) return;
        Alert.error(err?.message || `Failed to preload "${modelId}".`);
      } finally {
        if (!this.isDisconnected) {
          this.preloading = false;
        }
      }
    }
  }

  handleLanguageChange(event: Event) {
    const val = (event.target as (HTMLElement & { value?: string }) | null)?.value || DEFAULT_LANGUAGE;
    this.selectedLanguage = val;
    settingsService.updateSetting('transcriptionLanguage', val);
  }

  handleDeviceChange(event: Event) {
    const val = ((event.target as (HTMLElement & { value?: string }) | null)?.value || DEFAULT_DEVICE) as TranscriptionDeviceType;
    this.selectedDevice = val;
    settingsService.updateSetting('transcriptionDevice', val);
  }

  handleComputeChange(event: Event) {
    const val = ((event.target as (HTMLElement & { value?: string }) | null)?.value || DEFAULT_COMPUTE_TYPE) as TranscriptionComputeType;
    this.selectedComputeType = val;
    settingsService.updateSetting('transcriptionComputeType', val);
  }

  async handleKeepLoadedChange(event: Event) {
    const checked = Boolean((event.target as (HTMLElement & { checked?: boolean }) | null)?.checked);
    await this.applyKeepLoaded(checked);
  }

  private async applyKeepLoaded(checked: boolean) {
    this.keepLoaded = checked;
    if (this.keepLoadedSwitchEl) {
      this.keepLoadedSwitchEl.checked = checked;
    }
    settingsService.updateSetting('keepWhisperLoaded', checked);
    if (checked && this.status.backendOnline && !this.status.isLoaded && this.hasSelectedInstalledModel()) {
      await this.handleWarmUp();
    } else if (!checked && this.status.backendOnline && this.status.isLoaded) {
      await this.handleUnload();
    }
  }

  private handleResetSetting(key: ResettableVoiceSetting) {
    switch (key) {
      case 'transcriptionLanguage':
        this.selectedLanguage = DEFAULT_LANGUAGE;
        if (this.languageSelectEl) this.languageSelectEl.value = DEFAULT_LANGUAGE;
        settingsService.updateSetting('transcriptionLanguage', DEFAULT_LANGUAGE);
        break;
      case 'transcriptionDevice':
        this.selectedDevice = DEFAULT_DEVICE;
        if (this.deviceSelectEl) this.deviceSelectEl.value = DEFAULT_DEVICE;
        settingsService.updateSetting('transcriptionDevice', DEFAULT_DEVICE);
        break;
      case 'transcriptionComputeType':
        this.selectedComputeType = DEFAULT_COMPUTE_TYPE;
        if (this.computeSelectEl) this.computeSelectEl.value = DEFAULT_COMPUTE_TYPE;
        settingsService.updateSetting('transcriptionComputeType', DEFAULT_COMPUTE_TYPE);
        break;
      case 'keepWhisperLoaded':
        void this.applyKeepLoaded(DEFAULT_KEEP_LOADED);
        break;
    }
  }

  private renderResetButton(key: ResettableVoiceSetting) {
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
    if (this.preloading) {
      return (
        <span class="status-badge status-active">
          <span class="status-dot"></span>
          <span>Loading…</span>
        </span>
      );
    }
    if (this.unloading) {
      return (
        <span class="status-badge status-active">
          <span class="status-dot"></span>
          <span>Unloading…</span>
        </span>
      );
    }
    if (this.loading && !this.status.backendOnline) {
      return (
        <span class="status-badge">
          <span class="status-dot"></span>
          <span>Checking…</span>
        </span>
      );
    }
    if (!this.status.backendOnline) {
      return (
        <span class="status-badge status-error">
          <span class="status-dot"></span>
          <span>Offline</span>
        </span>
      );
    }
    if (this.status.isLoaded) {
      return (
        <span class="status-badge status-installed">
          <sl-icon name="check-circle-fill" aria-hidden="true"></sl-icon>
          <span>Loaded</span>
        </span>
      );
    }
    return (
      <span class="status-badge">
        <span class="status-dot"></span>
        <span>Idle</span>
      </span>
    );
  }

  private getRuntimeSummary(): string {
    if (!this.status.backendOnline) {
      return this.loading ? 'Checking runtime…' : 'Local speech-to-text';
    }
    if (this.loading && this.models.length === 0) {
      return 'Checking installed models…';
    }
    if (this.installedModels.length === 0) {
      return 'No models installed · Using browser dictation';
    }

    const activeId = this.status.isLoaded ? this.status.activeModel : this.selectedModel;
    const modelName = this.models.find(model => model.id === activeId)?.name || activeId;
    const deviceLabel =
      this.status.actualDevice === 'cuda'
        ? this.status.gpuName
          ? `CUDA (${this.status.gpuName})`
          : 'CUDA'
        : this.status.fallbackReason
          ? 'CPU Fallback'
          : 'CPU';

    return [modelName, deviceLabel, this.status.computeType || ''].filter(Boolean).join(' · ');
  }

  private renderRuntimeCard() {
    const online = this.status.backendOnline;
    const isBusy = this.preloading || this.unloading;
    const canWarmUp = online && this.hasSelectedInstalledModel() && !isBusy;

    return (
      <div class="setting-row">
        <div class="setting-card engine-card">
          <div class="engine-header">
            <div class="engine-heading">
              <div class="engine-icon">
                <sl-icon name="mic" aria-hidden="true"></sl-icon>
              </div>
              <div class="engine-heading-text">
                <div class="engine-title-row">
                  <span class="engine-title">faster-whisper</span>
                  {this.renderStatusBadge()}
                </div>
                <div class="engine-meta-line">{this.getRuntimeSummary()}</div>
              </div>
            </div>

            <div class="engine-actions">
              {!this.status.isLoaded ? (
                <sl-button size="small" variant="primary" disabled={!canWarmUp} loading={this.preloading} onClick={() => void this.handleWarmUp()}>
                  <sl-icon slot="prefix" name="lightning-charge"></sl-icon>
                  Warm Up
                </sl-button>
              ) : (
                <div class="engine-action-group">
                  {this.needsReload && (
                    <sl-button size="small" variant="primary" disabled={!canWarmUp} loading={this.preloading} onClick={() => void this.handleWarmUp()}>
                      <sl-icon slot="prefix" name="arrow-repeat"></sl-icon>
                      Reload
                    </sl-button>
                  )}
                  <sl-button size="small" variant="default" disabled={!online || isBusy} loading={this.unloading} onClick={() => void this.handleUnload()}>
                    Unload
                  </sl-button>
                </div>
              )}
            </div>
          </div>

          {online && this.status.fallbackReason && (
            <div class="runtime-notice warning" role="status">
              <sl-icon name="exclamation-triangle" aria-hidden="true"></sl-icon>
              <span>{this.status.fallbackReason}</span>
            </div>
          )}
        </div>
        <div class="reset-btn-slot reset-btn-spacer" aria-hidden="true"></div>
      </div>
    );
  }

  private renderModelRow(model: WhisperModelInfo) {
    const isSelected = this.selectedModel === model.id;
    const isDefault = model.installed && isSelected;
    const isDownloading = this.isModelDownloading(model.id);
    const isDeleting = this.deletingModelId === model.id;

    return (
      <div class={{ 'model-row': true, 'is-default': isDefault, 'is-downloading': isDownloading }} key={model.id}>
        <div class="model-row-main">
          <div class="model-cell-info">
            <div class="model-name-row">
              <span class="model-name">{model.name}</span>
              {isDefault && <span class="model-pill model-pill-accent">Default</span>}
              {model.recommended && !isDefault && <span class="model-pill">Recommended</span>}
            </div>
            <div class="model-subtitle" title={model.description}>
              {model.description}
            </div>
          </div>

          <div class="model-cell-meta size-col numeric-col">
            <span class="model-primary-meta">{model.sizeLabel}</span>
            <span class="model-secondary-meta">{model.vramLabel}</span>
          </div>

          <div class="model-cell-meta speed-col numeric-col">
            <span class="model-primary-meta">{model.speedTier}</span>
            <span class="model-secondary-meta">{model.languages}</span>
          </div>

          <div class="model-cell-status">
            {isDownloading ? (
              <span class="row-status status-downloading">
                <sl-spinner></sl-spinner>
                <span>Downloading…</span>
              </span>
            ) : isDeleting ? (
              <span class="row-status status-deleting">Removing…</span>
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
                {!isSelected && (
                  <sl-tooltip content="Set as default" placement="bottom">
                    <sl-icon-button
                      class="model-action-btn default-model-btn"
                      name="star"
                      label={`Set ${model.name} as default`}
                      disabled={this.preloading || this.unloading || this.deletingModelId !== null}
                      onClick={(event: MouseEvent) => {
                        void this.handleUseModel(model.id);
                        (event.currentTarget as HTMLElement | null)?.blur?.();
                      }}
                    ></sl-icon-button>
                  </sl-tooltip>
                )}
                <sl-tooltip content="Delete" placement="bottom">
                  <sl-icon-button
                    class="model-action-btn delete-model-btn"
                    name="trash"
                    label={`Delete ${model.name}`}
                    disabled={this.deletingModelId !== null || isDownloading}
                    onClick={() => void this.handleDeleteModel(model.id)}
                  ></sl-icon-button>
                </sl-tooltip>
              </div>
            ) : (
              <sl-tooltip content={isDownloading ? 'Downloading…' : 'Download'} placement="bottom">
                <sl-icon-button
                  class="model-action-btn download-model-btn"
                  name="download"
                  label={`Download ${model.name}`}
                  disabled={isDownloading || this.deletingModelId !== null}
                  onClick={() => void this.handleDownloadModel(model.id)}
                ></sl-icon-button>
              </sl-tooltip>
            )}
          </div>
        </div>
      </div>
    );
  }

  private renderModelsSection() {
    const models = this.sortedModels();
    const installedCount = this.installedModels.length;

    return (
      <div class="models-section">
        <div class="setting-row subsection-header-row">
          <div class="subsection-header-content">
            <div class="subsection-title-group">
              <span class="subsection-title">Whisper Models</span>
              {this.models.length > 0 && (
                <code class="setting-param">
                  {installedCount} / {this.models.length} installed
                </code>
              )}
            </div>
            <div class="subsection-actions">
              <sl-icon-button
                class="refresh-btn"
                name="arrow-clockwise"
                label="Refresh Whisper models"
                disabled={this.loading || this.preloading || this.unloading}
                onClick={() => void this.refreshAll()}
              ></sl-icon-button>
            </div>
          </div>
          <div class="reset-btn-slot reset-btn-spacer" aria-hidden="true"></div>
        </div>

        <div class="setting-row">
          {this.loading && models.length === 0 ? (
            <div class="models-table-card">
              <div class="models-loading">
                <sl-spinner></sl-spinner>
                <span>Loading models…</span>
              </div>
            </div>
          ) : !this.status.backendOnline ? (
            <div class="models-placeholder">Start the speech backend to manage Whisper models.</div>
          ) : models.length > 0 ? (
            <div class="models-table-card">
              <div class="models-table">
                <div class="models-table-header">
                  <span>Model</span>
                  <span class="numeric-col size-col">Size</span>
                  <span class="numeric-col speed-col">Speed</span>
                  <span class="status-col">Status</span>
                  <span class="actions-col">Actions</span>
                </div>
                {models.map(model => this.renderModelRow(model))}
              </div>
            </div>
          ) : (
            <div class="models-table-card">
              <div class="empty-state">No Whisper models available.</div>
            </div>
          )}
          <div class="reset-btn-slot reset-btn-spacer" aria-hidden="true"></div>
        </div>
      </div>
    );
  }

  private renderPreferencesSection() {
    const showCpuComputeNote = this.selectedDevice === 'cpu' && isGpuOnlyCompute(this.selectedComputeType);

    return (
      <div class="preferences-section">
        <div class="setting-row subsection-header-row">
          <div class="subsection-header-content">
            <span class="subsection-title">Dictation</span>
          </div>
          <div class="reset-btn-slot reset-btn-spacer" aria-hidden="true"></div>
        </div>

        <div class="settings-grid">
          <div class="setting-row">
            <div class="setting-card">
              <div class="setting-info">
                <div class="setting-title">Language</div>
                <div class="setting-description">Skips auto-detection for faster results.</div>
              </div>
              <div class="setting-control">
                <sl-select
                  class="param-select"
                  placement="bottom"
                  aria-label="Spoken language"
                  value={this.selectedLanguage}
                  ref={(el: any) =>
                    (this.languageSelectEl = this.bindElementEvent(
                      this.languageSelectEl,
                      el as (HTMLElement & { value?: string }) | undefined,
                      this.boundHandleLanguageChange,
                    ))
                  }
                >
                  {LANGUAGE_OPTIONS.map(opt => (
                    <sl-option key={opt.value} value={opt.value}>
                      {opt.label}
                    </sl-option>
                  ))}
                </sl-select>
              </div>
            </div>
            {this.renderResetButton('transcriptionLanguage')}
          </div>

          <div class="setting-row">
            <div class="setting-card">
              <div class="setting-info">
                <div class="setting-title">Compute device</div>
                <div class="setting-description">Use GPU acceleration or force CPU.</div>
              </div>
              <div class="setting-control">
                <sl-select
                  class="param-select"
                  placement="bottom"
                  aria-label="Compute device"
                  value={this.selectedDevice}
                  ref={(el: any) =>
                    (this.deviceSelectEl = this.bindElementEvent(
                      this.deviceSelectEl,
                      el as (HTMLElement & { value?: string }) | undefined,
                      this.boundHandleDeviceChange,
                    ))
                  }
                >
                  {DEVICE_OPTIONS.map(opt => (
                    <sl-option key={opt.value} value={opt.value}>
                      {opt.label}
                    </sl-option>
                  ))}
                </sl-select>
              </div>
            </div>
            {this.renderResetButton('transcriptionDevice')}
          </div>

          <div class="setting-row">
            <div class="setting-card">
              <div class="setting-info">
                <div class="setting-title">Precision</div>
                <div class="setting-description">Lower precision uses less memory.</div>
              </div>
              <div class="setting-control">
                <sl-select
                  class="param-select"
                  placement="bottom"
                  aria-label="Precision"
                  value={this.selectedComputeType}
                  ref={(el: any) =>
                    (this.computeSelectEl = this.bindElementEvent(
                      this.computeSelectEl,
                      el as (HTMLElement & { value?: string }) | undefined,
                      this.boundHandleComputeChange,
                    ))
                  }
                >
                  {COMPUTE_OPTIONS.map(opt => {
                    const disabled = Boolean(opt.gpuOnly) && this.selectedDevice === 'cpu' && this.selectedComputeType !== opt.value;
                    return (
                      <sl-option key={opt.value} value={opt.value} disabled={disabled}>
                        {opt.label}
                        {opt.gpuOnly && this.selectedDevice === 'cpu' && (
                          <span slot="suffix" class="option-badge">
                            GPU only
                          </span>
                        )}
                      </sl-option>
                    );
                  })}
                </sl-select>
                {showCpuComputeNote && (
                  <div class="setting-feedback warning">
                    <sl-icon name="info-circle" aria-hidden="true"></sl-icon>
                    <span>CPU mode uses int8 instead.</span>
                  </div>
                )}
              </div>
            </div>
            {this.renderResetButton('transcriptionComputeType')}
          </div>

          <div class="setting-row">
            <div class="setting-card">
              <div class="setting-info">
                <div class="setting-title">Keep model loaded</div>
                <div class="setting-description">Stay ready in memory between dictations.</div>
              </div>
              <div class="setting-control switch-control">
                <sl-switch
                  checked={this.keepLoaded}
                  aria-label="Keep model loaded"
                  disabled={this.preloading || this.unloading}
                  ref={(el: any) =>
                    (this.keepLoadedSwitchEl = this.bindElementEvent(
                      this.keepLoadedSwitchEl,
                      el as (HTMLElement & { checked?: boolean }) | undefined,
                      this.boundHandleKeepLoadedChange,
                    ))
                  }
                ></sl-switch>
              </div>
            </div>
            {this.renderResetButton('keepWhisperLoaded')}
          </div>
        </div>
      </div>
    );
  }

  render() {
    return (
      <div class="settings-section">
        <div class="settings-header">Voice &amp; Dictation</div>

        <div class="settings-grid">
          {!this.loading && !this.status.backendOnline && (
            <div class="setting-row">
              <div class="status-notice danger" role="alert">
                <div class="status-notice-content">
                  <sl-icon name="exclamation-octagon" aria-hidden="true"></sl-icon>
                  <span>Speech backend unavailable. Start the server on port 8000.</span>
                </div>
                <sl-button size="small" variant="default" onClick={() => void this.refreshAll()}>
                  Retry
                </sl-button>
              </div>
              <div class="reset-btn-slot reset-btn-spacer" aria-hidden="true"></div>
            </div>
          )}

          {this.renderRuntimeCard()}
        </div>

        {this.renderModelsSection()}
        {this.renderPreferencesSection()}
      </div>
    );
  }
}
