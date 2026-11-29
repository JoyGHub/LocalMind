import { Component, h, Method, State } from '@stencil/core';
import { Alert } from '../../../services/alert.service';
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
    installState: { ...IDLE_INSTALL_STATE },
  };
  @State() modelsResponse: UpscalerModelsResponse = {
    models: [],
    modelsDir: 'models/upscale',
    installedCount: 0,
  };
  @State() modelsLoading = false;
  @State() actionError = '';
  @State() installing = false;
  @State() uninstalling = false;
  @State() downloadingModels: Record<string, UpscalerModelDownloadProgress> = {};

  @State() upscalerEnabled = settingsState.upscalerEnabled ?? true;
  @State() autoInstallUpscaler = settingsState.autoInstallUpscaler ?? true;
  @State() defaultUpscaleScale = settingsState.defaultUpscaleScale ?? 2;
  @State() upscalerOutputFormat: UpscalerOutputFormat = settingsState.upscalerOutputFormat ?? 'png';
  @State() upscalerTileSize = settingsState.upscalerTileSize ?? 128;
  @State() upscalerGpuId = settingsState.upscalerGpuId ?? 'auto';
  @State() defaultUpscalerModel = settingsState.defaultUpscalerModel || 'realesrgan-x4plus';

  private enabledSwitchEl?: HTMLElement;
  private autoInstallSwitchEl?: HTMLElement;
  private scaleSelectEl?: HTMLElement;
  private formatSelectEl?: HTMLElement;
  private tileSizeSelectEl?: HTMLElement;
  private gpuIdSelectEl?: HTMLElement;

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
    const parsed = Number((event.target as HTMLSelectElement | null)?.value || '2');
    if (Number.isFinite(parsed) && parsed >= 1.5 && parsed <= 8) {
      this.defaultUpscaleScale = parsed;
      settingsService.updateSetting('defaultUpscaleScale', parsed);
    }
  };

  private boundHandleFormatChange = (event: Event) => {
    const val = String((event.target as HTMLSelectElement | null)?.value || 'png') as UpscalerOutputFormat;
    if (val === 'png' || val === 'jpg' || val === 'webp') {
      this.upscalerOutputFormat = val;
      settingsService.updateSetting('upscalerOutputFormat', val);
    }
  };

  private boundHandleTileSizeChange = (event: Event) => {
    const parsed = Number((event.target as HTMLSelectElement | null)?.value ?? '128');
    if (Number.isInteger(parsed) && (parsed === 0 || parsed >= 32)) {
      this.upscalerTileSize = parsed;
      settingsService.updateSetting('upscalerTileSize', parsed);
    }
  };

  private boundHandleGpuIdChange = (event: Event) => {
    const val = String((event.target as HTMLSelectElement | null)?.value || 'auto').trim() || 'auto';
    this.upscalerGpuId = val;
    settingsService.updateSetting('upscalerGpuId', val);
  };

  private bindElementEvent(
    current: HTMLElement | undefined,
    next: HTMLElement | undefined,
    eventName: string,
    handler: EventListener,
  ): HTMLElement | undefined {
    if (current === next) return current;
    current?.removeEventListener(eventName, handler);
    next?.addEventListener(eventName, handler);
    return next;
  }

  componentWillLoad() {
    this.syncFromSettings();
    this.loadStatus();
  }

  disconnectedCallback() {
    this.enabledSwitchEl?.removeEventListener('sl-change', this.boundHandleEnabledChange);
    this.autoInstallSwitchEl?.removeEventListener('sl-change', this.boundHandleAutoInstallChange);
    this.scaleSelectEl?.removeEventListener('sl-change', this.boundHandleScaleChange);
    this.formatSelectEl?.removeEventListener('sl-change', this.boundHandleFormatChange);
    this.tileSizeSelectEl?.removeEventListener('sl-change', this.boundHandleTileSizeChange);
    this.gpuIdSelectEl?.removeEventListener('sl-change', this.boundHandleGpuIdChange);
  }

  syncFromSettings() {
    this.upscalerEnabled = settingsState.upscalerEnabled ?? true;
    this.autoInstallUpscaler = settingsState.autoInstallUpscaler ?? true;
    this.defaultUpscaleScale = settingsState.defaultUpscaleScale ?? 2;
    this.upscalerOutputFormat = settingsState.upscalerOutputFormat ?? 'png';
    this.upscalerTileSize = settingsState.upscalerTileSize ?? 128;
    this.upscalerGpuId = settingsState.upscalerGpuId || 'auto';
    this.defaultUpscalerModel = settingsState.defaultUpscalerModel || 'realesrgan-x4plus';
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
    this.status = await upscalerService.getStatus();
    if (this.status.installed) {
      await this.loadModels();
    } else {
      this.modelsResponse = {
        models: [],
        modelsDir: this.status.modelsDir || 'models/upscale',
        installedCount: 0,
      };
    }
  }

  async loadModels() {
    this.modelsLoading = true;
    try {
      this.modelsResponse = await upscalerService.getModels();
    } finally {
      this.modelsLoading = false;
    }
  }

  get isBusy(): boolean {
    return this.installing || this.uninstalling || Object.keys(this.downloadingModels).length > 0;
  }

  async install() {
    this.actionError = '';
    this.installing = true;
    this.status = {
      ...this.status,
      installState: {
        status: 'installing',
        stage: 'fetching_release',
        percent: 0,
        message: 'Preparing upscayl-ncnn installation...',
        error: null,
      },
    };

    try {
      this.status = await upscalerService.installEngine(progress => {
        this.status = { ...this.status, installState: progress };
      });
      if (this.status.installed) {
        await this.loadModels();
      }
      Alert.success('upscayl-ncnn installation completed.');
    } catch (error) {
      const message = error instanceof Error ? error.message : 'upscayl-ncnn installation failed.';
      this.actionError = message;
      this.status = {
        ...this.status,
        installState: { ...IDLE_INSTALL_STATE, status: 'error', stage: 'error', message, error: message },
      };
      Alert.error(message);
    } finally {
      this.installing = false;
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
    if (this.downloadingModels[model.id] || this.installing || this.uninstalling) return;
    this.actionError = '';
    try {
      await upscalerService.downloadModel(model.id, progress => {
        this.downloadingModels = {
          ...this.downloadingModels,
          [model.id]: progress,
        };
      });
      await this.loadModels();
      Alert.success(`${model.name} downloaded successfully.`);
    } catch (error) {
      const message = error instanceof Error ? error.message : `Failed to download ${model.name}.`;
      this.actionError = message;
      Alert.error(message);
    } finally {
      const next = { ...this.downloadingModels };
      delete next[model.id];
      this.downloadingModels = next;
    }
  }

  async deleteModel(model: UpscalerModel) {
    this.actionError = '';
    try {
      await upscalerService.deleteModel(model.id);
      if (this.defaultUpscalerModel === model.id) {
        this.defaultUpscalerModel = 'realesrgan-x4plus';
        settingsService.updateSetting('defaultUpscalerModel', 'realesrgan-x4plus');
      }
      await this.loadModels();
      Alert.success(`${model.name} deleted successfully.`);
    } catch (error) {
      const message = error instanceof Error ? error.message : `Failed to delete ${model.name}.`;
      this.actionError = message;
      Alert.error(message);
    }
  }

  renderStatusPill() {
    if (this.installing || this.status.installState.status === 'installing') {
      return (
        <span class="status-pill installing">
          <span class="status-dot"></span>Installing...
        </span>
      );
    }
    if (this.status.installState.status === 'error' || this.actionError) {
      return (
        <span class="status-pill error">
          <span class="status-dot"></span>Error
        </span>
      );
    }
    if (this.status.installed) {
      return (
        <span class="status-pill installed">
          <span class="status-dot"></span>Installed
        </span>
      );
    }
    return (
      <span class="status-pill neutral">
        <span class="status-dot"></span>Not Installed
      </span>
    );
  }

  renderGeneralSection() {
    return (
      <div class="settings-grid">
        <div class="setting-card toggle-card">
          <div class="setting-info">
            <div class="setting-title">Enable Image Upscaler</div>
            <div class="setting-description">
              Expose the local <code>upscale_image</code> tool to compatible LLMs in chat.
            </div>
          </div>
          <sl-switch
            checked={this.upscalerEnabled}
            ref={(el: any) =>
              (this.enabledSwitchEl = this.bindElementEvent(
                this.enabledSwitchEl,
                el as HTMLElement | undefined,
                'sl-change',
                this.boundHandleEnabledChange,
              ))
            }
          ></sl-switch>
        </div>

        <div class="setting-card toggle-card">
          <div class="setting-info">
            <div class="setting-title">Auto-Install on First Use</div>
            <div class="setting-description">
              Automatically download upscayl-ncnn (~50 MB) the first time you ask the AI to upscale an image if not already installed.
            </div>
          </div>
          <sl-switch
            checked={this.autoInstallUpscaler}
            ref={(el: any) =>
              (this.autoInstallSwitchEl = this.bindElementEvent(
                this.autoInstallSwitchEl,
                el as HTMLElement | undefined,
                'sl-change',
                this.boundHandleAutoInstallChange,
              ))
            }
          ></sl-switch>
        </div>
      </div>
    );
  }

  renderEngineCard() {
    const progress = this.status.installState;
    const isInstalling = this.installing || progress.status === 'installing';

    return (
      <div class="engine-card">
        <div class="engine-header">
          <div class="engine-heading">
            <div class="engine-icon">
              <sl-icon name="arrows-angle-expand"></sl-icon>
            </div>
            <div>
              <div class="engine-title">upscayl-ncnn</div>
              <a
                class="repo-link"
                href={this.status.repoUrl || 'https://github.com/upscayl/upscayl-ncnn'}
                target="_blank"
                rel="noopener noreferrer"
              >
                github.com/upscayl/upscayl-ncnn
                <sl-icon name="box-arrow-up-right"></sl-icon>
              </a>
            </div>
          </div>
          {this.renderStatusPill()}
        </div>

        <div class="engine-details">
          <span class="acceleration-badge">Vulkan GPU</span>
          {this.status.version && <span class="meta-tag">{this.status.version}</span>}
          <span class="install-path">{this.status.installPath || 'modules/upscaler/upscayl-ncnn'}</span>
        </div>

        {!this.status.installed && !isInstalling && (
          <div class="engine-summary">
            Standalone C++ NCNN Vulkan super-resolution binary — works independently of Image Generation.
          </div>
        )}

        {isInstalling && (
          <div class="install-progress">
            <sl-progress-bar value={progress.percent || 0}></sl-progress-bar>
            <div class="progress-message">
              {progress.percent}% · {progress.message || 'Installing upscayl-ncnn...'}
            </div>
          </div>
        )}

        <div class="engine-controls">
          {!this.status.installed ? (
            <sl-button
              variant="primary"
              disabled={this.isBusy || !this.status.backendOnline}
              loading={isInstalling}
              onClick={() => this.install()}
            >
              <sl-icon slot="prefix" name="download"></sl-icon>
              Install Engine
            </sl-button>
          ) : (
            <div class="fragment-wrapper">
              <sl-button variant="primary" disabled={this.isBusy} loading={isInstalling} onClick={() => this.install()}>
                <sl-icon slot="prefix" name="arrow-repeat"></sl-icon>
                Install / Update
              </sl-button>
              <sl-button variant="danger" outline disabled={this.isBusy} loading={this.uninstalling} onClick={() => this.uninstall()}>
                Uninstall
              </sl-button>
            </div>
          )}
        </div>
      </div>
    );
  }

  renderPreferencesSection() {
    return (
      <div class="settings-grid">
        <div class="setting-card">
          <div class="setting-info">
            <div class="setting-title">Default Scale Factor</div>
            <div class="setting-description">Resolution multiplier applied when no specific scale is requested in chat.</div>
          </div>
          <div class="setting-control">
            <sl-select
              value={String(this.defaultUpscaleScale)}
              hoist
              ref={(el: any) =>
                (this.scaleSelectEl = this.bindElementEvent(
                  this.scaleSelectEl,
                  el as HTMLElement | undefined,
                  'sl-change',
                  this.boundHandleScaleChange,
                ))
              }
            >
              <sl-option value="2">2x (Double Resolution - Recommended)</sl-option>
              <sl-option value="3">3x</sl-option>
              <sl-option value="4">4x (Ultra High Resolution)</sl-option>
            </sl-select>
          </div>
        </div>

        <div class="setting-card">
          <div class="setting-info">
            <div class="setting-title">Output Image Format</div>
            <div class="setting-description">File format used when saving upscaled images.</div>
          </div>
          <div class="setting-control">
            <sl-select
              value={this.upscalerOutputFormat}
              hoist
              ref={(el: any) =>
                (this.formatSelectEl = this.bindElementEvent(
                  this.formatSelectEl,
                  el as HTMLElement | undefined,
                  'sl-change',
                  this.boundHandleFormatChange,
                ))
              }
            >
              <sl-option value="png">PNG (Lossless)</sl-option>
              <sl-option value="webp">WEBP (Balanced)</sl-option>
              <sl-option value="jpg">JPG (Compact)</sl-option>
            </sl-select>
          </div>
        </div>

        <div class="setting-card">
          <div class="setting-info">
            <div class="setting-title">Vulkan Tile Size</div>
            <div class="setting-description">Lower tile sizes reduce peak VRAM usage on smaller GPUs.</div>
          </div>
          <div class="setting-control">
            <sl-select
              value={String(this.upscalerTileSize)}
              hoist
              ref={(el: any) =>
                (this.tileSizeSelectEl = this.bindElementEvent(
                  this.tileSizeSelectEl,
                  el as HTMLElement | undefined,
                  'sl-change',
                  this.boundHandleTileSizeChange,
                ))
              }
            >
              <sl-option value="128">128 (Balanced - Recommended)</sl-option>
              <sl-option value="64">64 (Low VRAM / Safe)</sl-option>
              <sl-option value="256">256 (High VRAM / Faster)</sl-option>
              <sl-option value="0">0 (Auto)</sl-option>
            </sl-select>
          </div>
        </div>

        <div class="setting-card">
          <div class="setting-info">
            <div class="setting-title">GPU Device ID</div>
            <div class="setting-description">Choose automatic Vulkan GPU selection or pin a specific GPU index.</div>
          </div>
          <div class="setting-control">
            <sl-select
              value={this.upscalerGpuId}
              hoist
              ref={(el: any) =>
                (this.gpuIdSelectEl = this.bindElementEvent(
                  this.gpuIdSelectEl,
                  el as HTMLElement | undefined,
                  'sl-change',
                  this.boundHandleGpuIdChange,
                ))
              }
            >
              <sl-option value="auto">auto (Auto-Detect)</sl-option>
              <sl-option value="0">0 (GPU 0)</sl-option>
              <sl-option value="1">1 (GPU 1)</sl-option>
              <sl-option value="2">2 (GPU 2)</sl-option>
            </sl-select>
          </div>
        </div>
      </div>
    );
  }

  renderModelCard(model: UpscalerModel) {
    const isDefault = this.defaultUpscalerModel === model.id;
    const downloadProgress = this.downloadingModels[model.id];
    const isDownloading = Boolean(downloadProgress);
    const styleLabel = model.style ? model.style.charAt(0).toUpperCase() + model.style.slice(1) : 'General';

    return (
      <div class={`model-card${isDefault ? ' default-model' : ''}`} key={model.id}>
        <div class="model-main">
          <div class="model-name-row">
            <span class="model-name">{model.name}</span>
            {isDefault && <sl-badge variant="primary">Default</sl-badge>}
            {model.bundled && <sl-badge variant="neutral">Bundled</sl-badge>}
          </div>
          <div class="model-badges">
            <sl-tag size="small">{styleLabel}</sl-tag>
            {model.sizeLabel && <sl-tag size="small">{model.sizeLabel}</sl-tag>}
            {(model.tags || [])
              .filter(tag => tag.toLowerCase() !== styleLabel.toLowerCase())
              .map(tag => (
                <sl-tag key={tag} size="small" variant="neutral">
                  {tag}
                </sl-tag>
              ))}
          </div>
          <div class="model-description">{model.description}</div>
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

        <div class="model-actions">
          {model.installed ? (
            <sl-badge variant="success">Installed</sl-badge>
          ) : (
            <sl-badge variant="neutral">Not Downloaded</sl-badge>
          )}
          {model.installed && !isDefault && (
            <sl-button size="small" onClick={() => this.setDefaultModel(model)}>
              Set as Default
            </sl-button>
          )}
          {!model.installed && (
            <sl-button
              size="small"
              variant="primary"
              outline
              disabled={isDownloading || this.installing || this.uninstalling}
              onClick={() => this.downloadModel(model)}
            >
              <sl-icon slot="prefix" name="download"></sl-icon>
              {isDownloading ? 'Downloading...' : 'Download'}
            </sl-button>
          )}
          {model.installed && !model.bundled && (
            <sl-icon-button
              name="trash"
              label={`Delete ${model.name}`}
              disabled={this.isBusy}
              onClick={() => this.deleteModel(model)}
            ></sl-icon-button>
          )}
        </div>
      </div>
    );
  }

  renderModelsSection() {
    if (!this.status.installed) {
      return (
        <div class="models-placeholder">
          Install upscayl-ncnn above to browse bundled & downloadable NCNN upscaling models and choose your default model.
        </div>
      );
    }

    const installedCount = this.modelsResponse.installedCount;
    const totalCount = this.modelsResponse.models.length;

    return (
      <div class="models-section">
        <div class="models-toolbar">
          <div>
            <div class="models-title-row">
              <span class="models-title">Upscaler Models</span>
              <span class="count-pill">
                {installedCount} installed / {totalCount} available
              </span>
            </div>
            <div class="models-dir-line">
              <span class="install-path">{this.modelsResponse.modelsDir}</span>
            </div>
          </div>
          <sl-icon-button
            name="arrow-clockwise"
            label="Refresh upscaler models"
            onClick={() => this.loadModels()}
          ></sl-icon-button>
        </div>

        {this.modelsLoading ? (
          <div class="models-loading">
            <sl-spinner></sl-spinner>
            <span>Loading upscaler models...</span>
          </div>
        ) : (
          <div class="models-list">
            {this.modelsResponse.models.map(model => this.renderModelCard(model))}
            {!this.modelsResponse.models.length && <div class="models-empty">No upscaler models found.</div>}
          </div>
        )}
      </div>
    );
  }

  render() {
    return (
      <div class="settings-section">
        <div class="settings-header">Image Upscaler</div>

        {!this.status.backendOnline && (
          <sl-alert variant="warning" open>
            <sl-icon slot="icon" name="exclamation-triangle"></sl-icon>
            Upscaler backend is offline — start the LocalMind backend server on port 5000 to manage upscayl-ncnn and models.
          </sl-alert>
        )}

        {this.actionError && (
          <sl-alert variant="danger" open>
            <sl-icon slot="icon" name="exclamation-octagon"></sl-icon>
            {this.actionError}
            <sl-button slot="suffix" size="small" onClick={() => this.loadStatus()}>
              Refresh
            </sl-button>
          </sl-alert>
        )}

        {this.renderGeneralSection()}

        <div class="settings-header section-sub-header">Upscaler Engine</div>
        {this.renderEngineCard()}

        <div class="settings-header section-sub-header">Upscaling Preferences & Tuning</div>
        {this.renderPreferencesSection()}

        {this.renderModelsSection()}
      </div>
    );
  }
}
