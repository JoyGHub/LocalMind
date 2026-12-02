import { Component, h, Method, State } from '@stencil/core';
import { Alert } from '../../../services/alert.service';
import { settingsService, settingsState } from '../../../services/settings.service';
import { audioRecorderService } from '../../../services/speech-recognition.service';
import { TranscriptionComputeType, TranscriptionDeviceType, WhisperModelInfo, WhisperStatus } from '../../../types/interfaces';

const LANGUAGE_OPTIONS = [
  { value: 'auto', label: 'Auto-Detect' },
  { value: 'en', label: 'English (en)' },
  { value: 'ro', label: 'Romanian (ro)' },
  { value: 'es', label: 'Spanish (es)' },
  { value: 'fr', label: 'French (fr)' },
  { value: 'de', label: 'German (de)' },
  { value: 'it', label: 'Italian (it)' },
  { value: 'pt', label: 'Portuguese (pt)' },
];

const DEVICE_OPTIONS: { value: TranscriptionDeviceType; label: string }[] = [
  { value: 'auto', label: 'Auto (Prefer GPU)' },
  { value: 'cuda', label: 'NVIDIA CUDA (GPU)' },
  { value: 'cpu', label: 'CPU' },
];

const COMPUTE_OPTIONS: { value: TranscriptionComputeType; label: string }[] = [
  { value: 'auto', label: 'Auto (Recommended)' },
  { value: 'int8_float16', label: 'int8_float16 (Fast GPU, Low VRAM)' },
  { value: 'int8', label: 'int8 (Fastest / Lowest Memory)' },
  { value: 'float16', label: 'float16 (Full Half-Precision GPU)' },
];

@Component({
  tag: 'localmind-settings-voice',
  styleUrl: 'localmind-settings-voice.css',
  shadow: true,
})
export class LocalMindSettingsVoice {
  @State() status: WhisperStatus = {
    backendOnline: false,
    activeModel: settingsState.transcriptionModel || 'small',
    actualDevice: 'cpu',
    gpuName: null,
    computeType: null,
    fallbackReason: null,
    isLoaded: false,
  };
  @State() models: WhisperModelInfo[] = [];
  @State() loading: boolean = true;
  @State() preloading: boolean = false;
  @State() unloading: boolean = false;
  @State() downloadingModelId: string | null = null;
  @State() deletingModelId: string | null = null;

  @State() selectedModel: string = settingsState.transcriptionModel || 'small';
  @State() selectedLanguage: string = settingsState.transcriptionLanguage || 'auto';
  @State() selectedDevice: TranscriptionDeviceType = settingsState.transcriptionDevice || 'auto';
  @State() selectedComputeType: TranscriptionComputeType = settingsState.transcriptionComputeType || 'auto';
  @State() keepLoaded: boolean = settingsState.keepWhisperLoaded ?? true;

  private languageSelectEl?: HTMLElement;
  private deviceSelectEl?: HTMLElement;
  private computeSelectEl?: HTMLElement;
  private keepLoadedSwitchEl?: HTMLElement;

  private boundHandleLanguageChange = (event: Event) => this.handleLanguageChange(event);
  private boundHandleDeviceChange = (event: Event) => this.handleDeviceChange(event);
  private boundHandleComputeChange = (event: Event) => this.handleComputeChange(event);
  private boundHandleKeepLoadedChange = (event: Event) => this.handleKeepLoadedChange(event);

  componentWillLoad() {
    this.syncFromSettings();
    this.refreshAll();
  }

  disconnectedCallback() {
    this.languageSelectEl?.removeEventListener('sl-change', this.boundHandleLanguageChange);
    this.deviceSelectEl?.removeEventListener('sl-change', this.boundHandleDeviceChange);
    this.computeSelectEl?.removeEventListener('sl-change', this.boundHandleComputeChange);
    this.keepLoadedSwitchEl?.removeEventListener('sl-change', this.boundHandleKeepLoadedChange);
  }

  private bindElementEvent(current: HTMLElement | undefined, next: HTMLElement | undefined, handler: EventListener): HTMLElement | undefined {
    if (current === next) return current;
    current?.removeEventListener('sl-change', handler);
    next?.addEventListener('sl-change', handler);
    return next;
  }

  syncFromSettings() {
    this.selectedModel = settingsState.transcriptionModel || 'small';
    this.selectedLanguage = settingsState.transcriptionLanguage || 'auto';
    this.selectedDevice = settingsState.transcriptionDevice || 'auto';
    this.selectedComputeType = settingsState.transcriptionComputeType || 'auto';
    this.keepLoaded = settingsState.keepWhisperLoaded ?? true;
  }

  @Method()
  async commitCurrentValues() {
    settingsService.updateSetting('transcriptionModel', this.selectedModel);
    settingsService.updateSetting('transcriptionLanguage', this.selectedLanguage);
    settingsService.updateSetting('transcriptionDevice', this.selectedDevice);
    settingsService.updateSetting('transcriptionComputeType', this.selectedComputeType);
    settingsService.updateSetting('keepWhisperLoaded', this.keepLoaded);
  }

  async refreshAll() {
    this.loading = true;
    try {
      const status = await audioRecorderService.getStatus();
      this.status = status;
      if (status.backendOnline) {
        this.models = await audioRecorderService.getModels();
      } else {
        this.models = [];
      }
    } catch (error) {
      console.error('Failed to load Whisper status/models:', error);
    } finally {
      this.loading = false;
    }
  }

  async handleWarmUp() {
    if (!this.hasSelectedInstalledModel()) {
      Alert.error('Download the selected Whisper model before warming it up.');
      return;
    }

    this.preloading = true;
    try {
      await this.commitCurrentValues();
      this.status = await audioRecorderService.preloadModel(this.selectedModel);
      this.models = await audioRecorderService.getModels();
      Alert.success(`Whisper "${this.status.activeModel}" warmed up on ${this.status.actualDevice.toUpperCase()}.`);
    } catch (err: any) {
      Alert.error(err?.message || 'Failed to warm up Whisper model.');
    } finally {
      this.preloading = false;
    }
  }

  async handleUnload() {
    this.unloading = true;
    try {
      this.status = await audioRecorderService.unloadModel();
      Alert.success('Whisper model unloaded from memory.');
    } catch (err: any) {
      Alert.error(err?.message || 'Failed to unload Whisper model.');
    } finally {
      this.unloading = false;
    }
  }

  async handleDownloadModel(modelId: string) {
    this.downloadingModelId = modelId;
    try {
      this.status = await audioRecorderService.downloadModel(modelId);
      this.models = await audioRecorderService.getModels();
      Alert.success(`Downloaded Whisper model "${modelId}".`);
    } catch (err: any) {
      Alert.error(err?.message || `Failed to download "${modelId}".`);
    } finally {
      this.downloadingModelId = null;
    }
  }

  async handleDeleteModel(modelId: string) {
    this.deletingModelId = modelId;
    try {
      await audioRecorderService.deleteModel(modelId);
      await this.refreshAll();
      Alert.success(`Removed cached model "${modelId}".`);
    } catch (err: any) {
      Alert.error(err?.message || `Failed to delete "${modelId}".`);
    } finally {
      this.deletingModelId = null;
    }
  }

  async handleUseModel(modelId: string) {
    this.selectedModel = modelId;
    settingsService.updateSetting('transcriptionModel', modelId);

    if (this.keepLoaded && this.status.backendOnline) {
      this.preloading = true;
      try {
        this.status = await audioRecorderService.preloadModel(modelId);
        this.models = await audioRecorderService.getModels();
      } catch (err: any) {
        Alert.error(err?.message || `Failed to preload "${modelId}".`);
      } finally {
        this.preloading = false;
      }
    }
  }

  handleLanguageChange(event: Event) {
    const val = ((event.target as (HTMLElement & { value?: string }) | null)?.value || 'auto');
    this.selectedLanguage = val;
    settingsService.updateSetting('transcriptionLanguage', val);
  }

  handleDeviceChange(event: Event) {
    const val = ((event.target as (HTMLElement & { value?: string }) | null)?.value || 'auto') as TranscriptionDeviceType;
    this.selectedDevice = val;
    settingsService.updateSetting('transcriptionDevice', val);
  }

  handleComputeChange(event: Event) {
    const val = ((event.target as (HTMLElement & { value?: string }) | null)?.value || 'auto') as TranscriptionComputeType;
    this.selectedComputeType = val;
    settingsService.updateSetting('transcriptionComputeType', val);
  }

  async handleKeepLoadedChange(event: Event) {
    const checked = Boolean((event.target as (HTMLElement & { checked?: boolean }) | null)?.checked);
    this.keepLoaded = checked;
    settingsService.updateSetting('keepWhisperLoaded', checked);
    if (checked && this.status.backendOnline && !this.status.isLoaded && this.hasSelectedInstalledModel()) {
      await this.handleWarmUp();
    } else if (!checked && this.status.backendOnline && this.status.isLoaded) {
      await this.handleUnload();
    }
  }

  private hasSelectedInstalledModel(): boolean {
    return this.models.some(model => model.id === this.selectedModel && model.installed);
  }

  renderHardwareBadge() {
    if (!this.status.backendOnline) {
      return (
        <span class="hw-badge offline">
          <span class="hw-dot"></span>
          Backend Offline
        </span>
      );
    }

    if (this.status.actualDevice === 'cuda') {
      return (
        <span class="hw-badge cuda">
          <span class="hw-dot"></span>
          NVIDIA CUDA{this.status.gpuName ? ` · ${this.status.gpuName}` : ''}
        </span>
      );
    }

    return (
      <span class="hw-badge cpu-fallback">
        <span class="hw-dot"></span>
        CPU Fallback
      </span>
    );
  }

  renderStatusCard() {
    const online = this.status.backendOnline;
    const hasInstalledModel = this.models.some(model => model.installed);
    return (
      <div class="status-card">
        <div class="status-header">
          <div class="status-heading">
            <div class="status-icon">
              <sl-icon name="mic"></sl-icon>
            </div>
            <div>
              <div class="status-title-row">
                <span class="status-title">faster-whisper Runtime</span>
                {this.renderHardwareBadge()}
              </div>
              <div class="status-subtitle">
                {online ? (
                  this.loading ? (
                    <span>Checking installed Whisper models...</span>
                  ) : hasInstalledModel ? (
                    <span>
                      Active model: <strong>{this.status.activeModel}</strong>
                      {this.status.computeType ? ` · ${this.status.computeType}` : ''}
                      {this.status.isLoaded ? ' · Loaded in memory' : ' · Not loaded yet'}
                    </span>
                  ) : (
                    <span>No local Whisper models installed. Dictation will use browser speech recognition.</span>
                  )
                ) : (
                  <span>Start the LocalMind TTS/STT backend on port 8000 to manage Whisper models.</span>
                )}
              </div>
            </div>
          </div>

          <div class="status-actions">
            <sl-button
              size="small"
              variant="primary"
              disabled={!online || !this.hasSelectedInstalledModel() || this.preloading || this.unloading}
              loading={this.preloading}
              onClick={() => this.handleWarmUp()}
            >
              <sl-icon slot="prefix" name="lightning-charge"></sl-icon>
              Warm Up
            </sl-button>
            <sl-button
              size="small"
              variant="default"
              disabled={!online || !this.status.isLoaded || this.preloading || this.unloading}
              loading={this.unloading}
              onClick={() => this.handleUnload()}
            >
              Unload VRAM
            </sl-button>
          </div>
        </div>

        {this.status.fallbackReason && (
          <div class="fallback-banner">
            <sl-icon name="exclamation-triangle"></sl-icon>
            <span>{this.status.fallbackReason}</span>
          </div>
        )}
      </div>
    );
  }

  renderModelsSection() {
    return (
      <div class="models-section">
        <div class="section-header-row">
          <div>
            <div class="settings-header">Whisper Models</div>
            <div class="settings-description">Choose a speech-to-text model optimized for your speed and accuracy needs.</div>
          </div>
        </div>

        {this.loading ? (
          <div class="models-placeholder">
            <sl-spinner></sl-spinner>
            <span>Checking installed Whisper models...</span>
          </div>
        ) : !this.status.backendOnline ? (
          <div class="models-placeholder">
            <sl-icon name="cloud-slash"></sl-icon>
            <span>Backend offline — unable to list local Whisper models.</span>
          </div>
        ) : (
          <div class="models-grid">
            {this.models.map(model => {
              const isSelected = this.selectedModel === model.id;
              const isDownloading = this.downloadingModelId === model.id;
              const isDeleting = this.deletingModelId === model.id;

              return (
                <div class={{ 'model-card': true, 'model-card--active': isSelected }} key={model.id}>
                  <div class="model-card-top">
                    <div class="model-info">
                      <div class="model-name-row">
                        <span class="model-name">{model.name}</span>
                        {isSelected && <span class="badge badge-default">Default</span>}
                        {model.recommended && !isSelected && <span class="badge badge-recommended">Recommended</span>}
                        <span class="badge badge-tier">{model.speedTier}</span>
                      </div>
                      <div class="model-meta">
                        <span>{model.sizeLabel}</span>
                        <span>·</span>
                        <span>{model.vramLabel}</span>
                        <span>·</span>
                        <span>{model.languages}</span>
                      </div>
                      <div class="model-description">{model.description}</div>
                    </div>

                    <div class="model-actions">
                      {!model.installed ? (
                        <sl-button
                          size="small"
                          variant="default"
                          loading={isDownloading}
                          disabled={this.downloadingModelId !== null || isDeleting}
                          onClick={() => this.handleDownloadModel(model.id)}
                        >
                          <sl-icon slot="prefix" name="download"></sl-icon>
                          Download
                        </sl-button>
                      ) : (
                        <div class="installed-actions">
                          <sl-button
                            size="small"
                            variant={isSelected ? 'primary' : 'default'}
                            disabled={isSelected || this.preloading || isDeleting}
                            onClick={() => this.handleUseModel(model.id)}
                          >
                            {isSelected ? 'Active' : 'Use Model'}
                          </sl-button>
                          <sl-tooltip content="Delete cached model">
                            <sl-icon-button
                              name="trash"
                              class="delete-model-btn"
                              disabled={isDeleting || isDownloading}
                              onClick={() => this.handleDeleteModel(model.id)}
                            ></sl-icon-button>
                          </sl-tooltip>
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    );
  }

  renderPerformanceSettings() {
    return (
      <div class="performance-section">
        <div class="settings-header">Dictation & Performance</div>

        <div class="setting-card">
          <div class="setting-info">
            <div class="setting-title">Spoken Language</div>
            <div class="setting-description">Choosing a specific language skips auto-detection and makes transcription faster.</div>
          </div>
          <div class="setting-control">
            <sl-select
              value={this.selectedLanguage}
              ref={(el: any) =>
                (this.languageSelectEl = this.bindElementEvent(this.languageSelectEl, el as HTMLElement | undefined, this.boundHandleLanguageChange))
              }
            >
              {LANGUAGE_OPTIONS.map(opt => (
                <sl-option value={opt.value}>{opt.label}</sl-option>
              ))}
            </sl-select>
          </div>
        </div>

        <div class="setting-card">
          <div class="setting-info">
            <div class="setting-title">Compute Device</div>
            <div class="setting-description">Prefer NVIDIA CUDA for sub-second dictation on RTX GPUs, or force CPU mode.</div>
          </div>
          <div class="setting-control">
            <sl-select
              value={this.selectedDevice}
              ref={(el: any) => (this.deviceSelectEl = this.bindElementEvent(this.deviceSelectEl, el as HTMLElement | undefined, this.boundHandleDeviceChange))}
            >
              {DEVICE_OPTIONS.map(opt => (
                <sl-option value={opt.value}>{opt.label}</sl-option>
              ))}
            </sl-select>
          </div>
        </div>

        <div class="setting-card">
          <div class="setting-info">
            <div class="setting-title">Quantization / Precision</div>
            <div class="setting-description">int8_float16 cuts GPU VRAM in half with no noticeable accuracy loss on RTX cards.</div>
          </div>
          <div class="setting-control">
            <sl-select
              value={this.selectedComputeType}
              ref={(el: any) =>
                (this.computeSelectEl = this.bindElementEvent(this.computeSelectEl, el as HTMLElement | undefined, this.boundHandleComputeChange))
              }
            >
              {COMPUTE_OPTIONS.map(opt => (
                <sl-option value={opt.value}>{opt.label}</sl-option>
              ))}
            </sl-select>
          </div>
        </div>

        <div class="setting-card toggle-card">
          <div class="setting-info">
            <div class="setting-title">Keep Model Loaded in Memory</div>
            <div class="setting-description">
              Keeps an installed Whisper model ready between dictations; missing models are never downloaded automatically.
            </div>
          </div>
          <sl-switch
            checked={this.keepLoaded}
            ref={(el: any) => (this.keepLoadedSwitchEl = this.bindElementEvent(this.keepLoadedSwitchEl, el as HTMLElement | undefined, this.boundHandleKeepLoadedChange))}
          ></sl-switch>
        </div>
      </div>
    );
  }

  render() {
    return (
      <div class="settings-section">
        {this.renderStatusCard()}
        {this.renderModelsSection()}
        {this.renderPerformanceSettings()}
      </div>
    );
  }
}
