import { Component, h, State } from '@stencil/core';
import { Alert } from '../../../services/alert.service';
import { imageGenService } from '../../../services/image-gen.service';
import { settingsService, settingsState } from '../../../services/settings.service';
import {
  ImageGenBackendType,
  ImageGenEngineStatus,
  ImageGenInstallProgress,
  ImageGenModel,
  ImageGenModelDownloadProgress,
  ImageGenModelsResponse,
  ImageGenMoveProgress,
} from '../../../types/interfaces';

const IDLE_INSTALL_STATE: ImageGenInstallProgress = {
  status: 'idle',
  stage: 'idle',
  percent: 0,
  message: '',
  error: null,
};

const MOVE_SAFETY_BUFFER_BYTES = 100 * 1024 * 1024;
const LOW_FREE_SPACE_WARNING_BYTES = 10 * 1024 * 1024 * 1024;

@Component({
  tag: 'localmind-settings-image-gen',
  styleUrl: 'localmind-settings-image-gen.css',
  shadow: true,
})
export class LocalMindSettingsImageGen {
  @State() status: ImageGenEngineStatus = {
    backendOnline: false,
    installed: false,
    version: null,
    backend: null,
    detectedBackend: 'auto',
    availableBackends: ['auto', 'cuda', 'vulkan', 'metal', 'cpu'],
    platform: '',
    installPath: 'modules/image-gen/sdcpp',
    repoUrl: 'https://github.com/leejet/stable-diffusion.cpp',
    installState: { ...IDLE_INSTALL_STATE },
  };
  @State() modelsResponse: ImageGenModelsResponse = {
    models: [],
    modelsDir: 'models/image',
    installedCount: 0,
  };
  @State() modelsLoading = false;
  @State() modelFilter: 'all' | 'installed' = 'all';
  @State() modelSearch = '';
  @State() actionError = '';
  @State() installing = false;
  @State() uninstalling = false;
  @State() confirmUninstall = false;
  @State() changingDrive = false;
  @State() movingStorage = false;
  @State() deletingAllModels = false;
  @State() selectedDrive = '';
  @State() moveProgress: ImageGenMoveProgress | null = null;
  @State() downloadingModels: Record<string, ImageGenModelDownloadProgress> = {};

  private imageGenSwitchEl?: HTMLElement;
  private unloadSwitchEl?: HTMLElement;
  private driveSelectEl?: HTMLElement;
  private backendSelectEl?: HTMLElement;
  private modelSearchInputEl?: HTMLElement;

  private boundHandleImageGenSwitch = (event: Event) => this.handleSwitchChange('imageGenEnabled', event);
  private boundHandleUnloadSwitch = (event: Event) => this.handleSwitchChange('unloadLlmBeforeImageGen', event);
  private boundHandleDriveChange = (event: Event) => this.handleDriveChange(event);
  private boundHandleBackendChange = (event: Event) => this.handleBackendChange(event);
  private boundHandleModelSearchInput = (event: Event) => {
    this.modelSearch = (event.target as HTMLInputElement | null)?.value || '';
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
    this.loadStatus();
  }

  disconnectedCallback() {
    this.imageGenSwitchEl?.removeEventListener('sl-change', this.boundHandleImageGenSwitch);
    this.unloadSwitchEl?.removeEventListener('sl-change', this.boundHandleUnloadSwitch);
    this.driveSelectEl?.removeEventListener('sl-change', this.boundHandleDriveChange);
    this.backendSelectEl?.removeEventListener('sl-change', this.boundHandleBackendChange);
    this.modelSearchInputEl?.removeEventListener('sl-input', this.boundHandleModelSearchInput);
  }

  async loadStatus() {
    this.status = await imageGenService.getStatus();
    this.selectedDrive = this.status.storage?.selectedDrive || '';
    if (this.status.installed || (this.status.storage?.installedModelCount || 0) > 0) {
      await this.loadModels();
    } else {
      this.modelsResponse = {
        models: [],
        modelsDir: this.status.storage?.modelsDir || 'models/image',
        installedCount: 0,
      };
    }
  }

  async loadModels() {
    this.modelsLoading = true;
    try {
      this.modelsResponse = await imageGenService.getModels();
    } finally {
      this.modelsLoading = false;
    }
  }

  get isBusy(): boolean {
    return (
      this.installing ||
      this.uninstalling ||
      this.changingDrive ||
      this.movingStorage ||
      this.deletingAllModels ||
      Object.keys(this.downloadingModels).length > 0
    );
  }

  handleSwitchChange(key: 'imageGenEnabled' | 'unloadLlmBeforeImageGen', event: any) {
    settingsService.updateSetting(key, Boolean(event.target?.checked));
  }

  handleBackendChange(event: any) {
    settingsService.updateSetting('imageGenBackend', (event.target?.value || 'auto') as ImageGenBackendType);
  }

  async handleDriveChange(event: any) {
    const newDrive = String(event.target?.value || '').trim();
    if (!newDrive) return;

    const targetDriveObj = this.status.storage?.drives?.find(drive => drive.id === newDrive);
    if (targetDriveObj?.writable === false) {
      this.selectedDrive = this.status.storage?.selectedDrive || '';
      return;
    }

    this.actionError = '';
    const activeDrive = this.status.storage?.selectedDrive || '';
    const hasInstalledData = Boolean(this.status.storage?.hasInstalledData);

    if (!hasInstalledData) {
      if (newDrive === activeDrive) {
        this.selectedDrive = newDrive;
        return;
      }
      this.changingDrive = true;
      try {
        this.status = await imageGenService.setStorageDrive(newDrive);
        this.selectedDrive = this.status.storage?.selectedDrive || newDrive;
        this.modelsResponse = {
          ...this.modelsResponse,
          modelsDir: this.status.storage?.modelsDir || this.modelsResponse.modelsDir,
        };
        Alert.success(`Image generation storage set to ${this.selectedDrive}`);
      } catch (error) {
        this.selectedDrive = activeDrive;
        const message = error instanceof Error ? error.message : 'Failed to change storage drive.';
        this.actionError = message;
        Alert.error(message);
      } finally {
        this.changingDrive = false;
      }
      return;
    }

    this.selectedDrive = newDrive;
  }

  async moveToSelectedDrive() {
    const targetDrive = ((this.driveSelectEl as HTMLSelectElement | undefined)?.value || this.selectedDrive || '').trim();
    const activeDrive = this.status.storage?.selectedDrive || '';
    if (!targetDrive || targetDrive === activeDrive || this.isBusy) return;

    this.actionError = '';
    this.confirmUninstall = false;
    this.movingStorage = true;
    this.moveProgress = {
      status: 'moving',
      stage: 'preparing',
      percent: 0,
      currentItem: '',
      copiedBytes: 0,
      totalBytes: this.status.storage?.totalUsedBytes || 0,
      message: `Preparing to move files to ${targetDrive}...`,
      error: null,
    };

    try {
      this.status = await imageGenService.moveStorage(targetDrive, progress => {
        this.moveProgress = progress;
      });
      this.selectedDrive = this.status.storage?.selectedDrive || targetDrive;
      if (this.status.installed || (this.status.storage?.installedModelCount || 0) > 0) {
        await this.loadModels();
      }
      Alert.success(`Moved image generation files to ${this.selectedDrive}`);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to move image generation files.';
      this.actionError = message;
      Alert.error(message);
      this.selectedDrive = this.status.storage?.selectedDrive || activeDrive;
    } finally {
      this.movingStorage = false;
      this.moveProgress = null;
    }
  }

  async install() {
    this.actionError = '';
    this.confirmUninstall = false;
    this.installing = true;
    this.status = {
      ...this.status,
      installState: {
        status: 'installing',
        stage: 'fetching_release',
        percent: 0,
        message: 'Preparing stable-diffusion.cpp installation...',
        error: null,
      },
    };

    try {
      const targetDrive =
        ((this.driveSelectEl as HTMLSelectElement | undefined)?.value || this.selectedDrive || this.status.storage?.selectedDrive || '').trim() || undefined;
      this.status = await imageGenService.installEngine(
        settingsState.imageGenBackend,
        progress => {
          this.status = { ...this.status, installState: progress };
        },
        targetDrive,
      );
      this.selectedDrive = this.status.storage?.selectedDrive || this.selectedDrive;
      if (this.status.installed) await this.loadModels();
      Alert.success('stable-diffusion.cpp installation completed.');
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Engine installation failed.';
      this.actionError = message;
      this.status = {
        ...this.status,
        installState: { ...IDLE_INSTALL_STATE, status: 'error', stage: 'error', message, error: message },
      };
    } finally {
      this.installing = false;
    }
  }

  requestUninstall() {
    this.actionError = '';
    const hasModels = (this.status.storage?.modelsSizeBytes || 0) > 0 || (this.status.storage?.installedModelCount || 0) > 0;
    if (hasModels) {
      this.confirmUninstall = true;
      return;
    }
    this.uninstall(false);
  }

  async uninstall(includeModels = false) {
    this.actionError = '';
    this.confirmUninstall = false;
    this.uninstalling = true;
    try {
      this.status = await imageGenService.uninstallEngine(includeModels);
      this.selectedDrive = this.status.storage?.selectedDrive || this.selectedDrive;
      if (includeModels) {
        settingsService.updateSetting('defaultImageModel', '');
        this.modelsResponse = {
          models: [],
          modelsDir: this.status.storage?.modelsDir || 'models/image',
          installedCount: 0,
        };
        Alert.success('stable-diffusion.cpp and downloaded models were uninstalled.');
      } else if ((this.status.storage?.installedModelCount || 0) > 0) {
        await this.loadModels();
        Alert.success('stable-diffusion.cpp was uninstalled. Downloaded models were kept.');
      } else {
        this.modelsResponse = {
          models: [],
          modelsDir: this.status.storage?.modelsDir || 'models/image',
          installedCount: 0,
        };
        Alert.success('stable-diffusion.cpp was uninstalled.');
      }
    } catch (error) {
      this.actionError = error instanceof Error ? error.message : 'Engine uninstall failed.';
    } finally {
      this.uninstalling = false;
    }
  }

  async deleteAllModels() {
    this.actionError = '';
    this.deletingAllModels = true;
    try {
      this.status = await imageGenService.deleteAllModels();
      this.selectedDrive = this.status.storage?.selectedDrive || this.selectedDrive;
      settingsService.updateSetting('defaultImageModel', '');
      this.modelsResponse = {
        ...this.modelsResponse,
        installedCount: 0,
        models: this.modelsResponse.models.map(model => ({ ...model, installed: false })),
      };
      Alert.success('Deleted all downloaded image models.');
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to delete models.';
      this.actionError = message;
      Alert.error(message);
    } finally {
      this.deletingAllModels = false;
    }
  }

  setDefaultModel(model: ImageGenModel) {
    settingsService.updateSetting('defaultImageModel', model.id);
    Alert.success(`${model.name} set as the default image model.`);
  }

  async downloadModel(model: ImageGenModel) {
    if (this.downloadingModels[model.id] || this.isBusy) return;
    this.actionError = '';
    try {
      await imageGenService.downloadModel(model.id, progress => {
        this.downloadingModels = {
          ...this.downloadingModels,
          [model.id]: progress,
        };
      });
      const progress = this.downloadingModels[model.id];
      if (progress?.stage === 'error') {
        Alert.error(progress.error || progress.message || `Failed to download ${model.name}.`);
        return;
      }
      await this.loadStatus();
      if (settingsState.defaultImageModel === '') {
        settingsService.updateSetting('defaultImageModel', model.id);
      }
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

  async deleteModel(model: ImageGenModel) {
    this.actionError = '';
    try {
      await imageGenService.deleteModel(model.id);
      await this.loadStatus();
      if (settingsState.defaultImageModel === model.id) {
        settingsService.updateSetting('defaultImageModel', '');
      }
      Alert.success(`${model.name} deleted successfully.`);
    } catch (error) {
      const message = error instanceof Error ? error.message : `Failed to delete ${model.name}.`;
      this.actionError = message;
      Alert.error(message);
    }
  }

  accelerationLabel() {
    const backend = this.status.installed ? this.status.backend : null;
    const detected = backend || this.status.detectedBackend;
    if (!detected || detected === 'auto') return 'Auto-Detect';
    if (detected.toLowerCase() === 'cuda') return 'NVIDIA CUDA';
    if (detected.toLowerCase() === 'metal') return 'Apple Metal';
    if (detected.toLowerCase() === 'vulkan') return 'Vulkan';
    if (detected.toLowerCase() === 'cpu') return 'CPU';
    return detected;
  }

  filteredModels() {
    const search = this.modelSearch.trim().toLowerCase();
    return this.modelsResponse.models.filter(model => {
      if (this.modelFilter === 'installed' && !model.installed) return false;
      if (!search) return true;
      return [
        model.name,
        model.family,
        ...(model.tags || []),
      ].some(value => value.toLowerCase().includes(search));
    });
  }

  formatBytes(bytes: number) {
    if (!bytes) return '0 GB';
    const gb = bytes / (1024 * 1024 * 1024);
    return `~${gb.toFixed(1)} GB`;
  }

  formatStorageBytes(bytes: number) {
    if (!bytes || bytes <= 0) return '0 MB';
    const gb = bytes / (1024 * 1024 * 1024);
    if (gb >= 1) return `${gb >= 100 ? gb.toFixed(0) : gb.toFixed(1)} GB`;
    const mb = bytes / (1024 * 1024);
    return `${Math.max(1, Math.round(mb))} MB`;
  }

  renderToggleCard(title: string, description: string, checked: boolean, settingKey: 'imageGenEnabled' | 'unloadLlmBeforeImageGen') {
    const setRef = (el: HTMLElement | undefined) => {
      if (settingKey === 'imageGenEnabled') {
        this.imageGenSwitchEl = this.bindElementEvent(this.imageGenSwitchEl, el, 'sl-change', this.boundHandleImageGenSwitch);
      } else {
        this.unloadSwitchEl = this.bindElementEvent(this.unloadSwitchEl, el, 'sl-change', this.boundHandleUnloadSwitch);
      }
    };
    return (
      <div class="setting-card toggle-card">
        <div class="setting-info">
          <div class="setting-title">{title}</div>
          <div class="setting-description">{description}</div>
        </div>
        <sl-switch
          checked={checked}
          ref={(el: any) => setRef(el as HTMLElement | undefined)}
        ></sl-switch>
      </div>
    );
  }

  renderStatusPill() {
    if (this.movingStorage || this.moveProgress) {
      return <span class="status-pill installing"><span class="status-dot"></span>Moving...</span>;
    }
    if (this.installing || this.status.installState.status === 'installing') {
      return <span class="status-pill installing"><span class="status-dot"></span>Installing...</span>;
    }
    if (this.status.installState.status === 'error' || this.actionError) {
      return <span class="status-pill error"><span class="status-dot"></span>Error</span>;
    }
    if (this.status.installed) {
      return <span class="status-pill installed"><span class="status-dot"></span>Installed</span>;
    }
    return <span class="status-pill neutral"><span class="status-dot"></span>Not Installed</span>;
  }

  renderStorageSection() {
    const storage = this.status.storage;
    if (!storage || !this.status.backendOnline) return null;

    const drives = storage.drives || [];
    const activeDrive = storage.selectedDrive;
    const currentSelection = this.selectedDrive || activeDrive;
    const targetDriveObj = drives.find(drive => drive.id === currentSelection);
    const activeDriveObj = drives.find(drive => drive.id === activeDrive);
    const hasInstalledData = storage.hasInstalledData;
    const isPendingMove = hasInstalledData && Boolean(currentSelection) && currentSelection !== activeDrive;
    const requiredMoveBytes = (storage.totalUsedBytes || 0) + MOVE_SAFETY_BUFFER_BYTES;
    const hasSpaceForMove =
      !isPendingMove || !targetDriveObj || storage.totalUsedBytes === 0 || targetDriveObj.freeBytes >= requiredMoveBytes;
    const showLowSpaceWarning = Boolean(targetDriveObj) && targetDriveObj!.freeBytes < LOW_FREE_SPACE_WARNING_BYTES;

    return (
      <div class="storage-panel">
        <div class="storage-panel-header">
          <div class="storage-control">
            <label>Install Drive</label>
            {drives.length > 0 && (
              <sl-select
                value={currentSelection}
                hoist
                disabled={this.isBusy || !this.status.backendOnline}
                ref={(el: any) => (this.driveSelectEl = this.bindElementEvent(this.driveSelectEl, el as HTMLElement | undefined, 'sl-change', this.boundHandleDriveChange))}
              >
                {drives.map(drive => (
                  <sl-option key={drive.id} value={drive.id} disabled={drive.writable === false}>
                    {drive.label}
                  </sl-option>
                ))}
              </sl-select>
            )}
          </div>

          <div class="storage-summary">
            <div class="storage-path-line">
              <span class="storage-path-label">{hasInstalledData ? 'Active location:' : 'Install location:'}</span>
              <span class="install-path">{targetDriveObj?.storageRoot || storage.storageRoot}</span>
            </div>
            {hasInstalledData ? (
              <div class="storage-usage-line">
                Used: {this.formatStorageBytes(storage.totalUsedBytes)}
                {storage.engineSizeBytes > 0 && ` · Engine ${this.formatStorageBytes(storage.engineSizeBytes)}`}
                {storage.modelsSizeBytes > 0 && ` · Models ${this.formatStorageBytes(storage.modelsSizeBytes)}`}
                {storage.generatedImagesSizeBytes > 0 && ` · Generated ${this.formatStorageBytes(storage.generatedImagesSizeBytes)}`}
                {activeDriveObj && ` · ${this.formatStorageBytes(activeDriveObj.freeBytes)} free`}
              </div>
            ) : (
              targetDriveObj && (
                <div class="storage-usage-line">
                  {this.formatStorageBytes(targetDriveObj.freeBytes)} free of {this.formatStorageBytes(targetDriveObj.totalBytes)} on {targetDriveObj.id}
                </div>
              )
            )}
          </div>
        </div>

        {showLowSpaceWarning && targetDriveObj && (
          <div class="storage-notice warning">
            <sl-icon name="exclamation-triangle"></sl-icon>
            <span>
              {hasInstalledData && currentSelection === activeDrive
                ? `Low free space on ${targetDriveObj.id} (${this.formatStorageBytes(targetDriveObj.freeBytes)} remaining). Clean up ${targetDriveObj.id} or move image generation to another drive before downloading more models.`
                : `You shouldn't install on ${targetDriveObj.id} — only ${this.formatStorageBytes(targetDriveObj.freeBytes)} free (at least 10 GB recommended for the engine and image models). Clean up ${targetDriveObj.id} or choose another drive before installing.`}
            </span>
          </div>
        )}

        {!storage.driveAvailable && (
          <div class="storage-notice danger">
            <sl-icon name="exclamation-octagon"></sl-icon>
            <span>The configured drive ({activeDrive}) is currently unavailable. Select an available drive above.</span>
          </div>
        )}

        {isPendingMove && !this.movingStorage && (
          <div class="storage-action-banner">
            <div class="storage-action-copy">
              <div class="storage-action-title">
                Move all image generation files ({this.formatStorageBytes(storage.totalUsedBytes)}) to {targetDriveObj?.storageRoot || currentSelection}?
              </div>
              <div class="storage-action-subtitle">
                Copies engine, downloaded models, and generated images to {currentSelection} before cleaning up {activeDrive}.
              </div>
              {!hasSpaceForMove && targetDriveObj && (
                <div class="storage-error-text">
                  Not enough free space on {targetDriveObj.id}: need {this.formatStorageBytes(requiredMoveBytes)}, only {this.formatStorageBytes(targetDriveObj.freeBytes)} available.
                </div>
              )}
            </div>
            <div class="storage-action-buttons">
              <sl-button
                size="small"
                variant="primary"
                disabled={!hasSpaceForMove || this.isBusy}
                onClick={() => this.moveToSelectedDrive()}
              >
                <sl-icon slot="prefix" name="folder-symlink"></sl-icon>
                Move to {currentSelection}
              </sl-button>
              <sl-button
                size="small"
                disabled={this.isBusy}
                onClick={() => (this.selectedDrive = activeDrive)}
              >
                Cancel
              </sl-button>
            </div>
          </div>
        )}

        {this.movingStorage && this.moveProgress && (
          <div class="install-progress">
            <sl-progress-bar value={this.moveProgress.percent || 0}></sl-progress-bar>
            <div class="progress-message">
              {this.moveProgress.percent}% · {this.moveProgress.message || 'Moving files...'}
              {this.moveProgress.totalBytes > 0 &&
                ` (${this.formatStorageBytes(this.moveProgress.copiedBytes)} / ${this.formatStorageBytes(this.moveProgress.totalBytes)})`}
            </div>
          </div>
        )}

        {!this.status.installed && storage.modelsSizeBytes > 0 && !isPendingMove && (
          <div class="storage-action-banner warning">
            <div class="storage-action-copy">
              <div class="storage-action-title">
                {storage.installedModelCount} downloaded model(s) ({this.formatStorageBytes(storage.modelsSizeBytes)}) remain on {activeDrive}
              </div>
              <div class="storage-action-subtitle">
                You can reinstall the engine here, move these models to another drive above, or delete them to free disk space.
              </div>
            </div>
            <div class="storage-action-buttons">
              <sl-button
                size="small"
                variant="danger"
                outline
                disabled={this.isBusy}
                loading={this.deletingAllModels}
                onClick={() => this.deleteAllModels()}
              >
                Delete Remaining Models
              </sl-button>
            </div>
          </div>
        )}
      </div>
    );
  }

  renderEngineCard() {
    const progress = this.status.installState;
    const isInstalling = this.installing || progress.status === 'installing';
    const storage = this.status.storage;
    const activeDrive = storage?.selectedDrive || '';
    const installBlockedByPendingMove = Boolean(storage?.hasInstalledData && this.selectedDrive && this.selectedDrive !== activeDrive);

    return (
      <div class="engine-card">
        <div class="engine-header">
          <div class="engine-heading">
            <div class="engine-icon"><sl-icon name="image"></sl-icon></div>
            <div>
              <div class="engine-title">stable-diffusion.cpp</div>
              <a
                class="repo-link"
                href={this.status.repoUrl || 'https://github.com/leejet/stable-diffusion.cpp'}
                target="_blank"
                rel="noopener noreferrer"
              >
                github.com/leejet/stable-diffusion.cpp
                <sl-icon name="box-arrow-up-right"></sl-icon>
              </a>
            </div>
          </div>
          {this.renderStatusPill()}
        </div>

        <div class="engine-details">
          <span class="acceleration-badge">{this.accelerationLabel()}</span>
          {this.status.installed ? (
            <div class="fragment-wrapper">
              {this.status.version && <span class="meta-tag">{this.status.version}</span>}
              <span class="install-path">{this.status.installPath}</span>
            </div>
          ) : (
            <span class="engine-summary">Lightweight C/C++ diffusion runtime — zero Python or PyTorch bloat</span>
          )}
        </div>

        {this.renderStorageSection()}

        {isInstalling && (
          <div class="install-progress">
            <sl-progress-bar value={progress.percent || 0}></sl-progress-bar>
            <div class="progress-message">{progress.percent}% · {progress.message || 'Installing...'}</div>
          </div>
        )}

        {this.confirmUninstall && (
          <div class="storage-action-banner danger">
            <div class="storage-action-copy">
              <div class="storage-action-title">
                Uninstall stable-diffusion.cpp from {activeDrive || 'this drive'}?
              </div>
              <div class="storage-action-subtitle">
                You have {storage?.installedModelCount || 0} downloaded model(s) ({this.formatStorageBytes(storage?.modelsSizeBytes || 0)}). Deleting models frees space so you can select another drive cleanly. Past generated chat images are always kept.
              </div>
            </div>
            <div class="storage-action-buttons">
              <sl-button
                size="small"
                variant="danger"
                disabled={this.isBusy}
                loading={this.uninstalling}
                onClick={() => this.uninstall(true)}
              >
                Uninstall Engine & Delete Models
              </sl-button>
              <sl-button
                size="small"
                variant="default"
                disabled={this.isBusy}
                onClick={() => this.uninstall(false)}
              >
                Uninstall Engine Only
              </sl-button>
              <sl-button
                size="small"
                variant="text"
                disabled={this.isBusy}
                onClick={() => (this.confirmUninstall = false)}
              >
                Cancel
              </sl-button>
            </div>
          </div>
        )}

        <div class="engine-controls">
          {!this.status.installed ? (
            <div class="fragment-wrapper">
              <div class="backend-control">
                <label>Acceleration</label>
                <sl-select
                  value={settingsState.imageGenBackend}
                  hoist
                  disabled={this.isBusy || !this.status.backendOnline}
                  ref={(el: any) => (this.backendSelectEl = this.bindElementEvent(this.backendSelectEl, el as HTMLElement | undefined, 'sl-change', this.boundHandleBackendChange))}
                >
                  <sl-option value="auto">Auto</sl-option>
                  <sl-option value="cuda">CUDA</sl-option>
                  <sl-option value="vulkan">Vulkan</sl-option>
                  <sl-option value="metal">Metal</sl-option>
                  <sl-option value="cpu">CPU</sl-option>
                </sl-select>
              </div>
              <sl-button
                variant="primary"
                disabled={this.isBusy || !this.status.backendOnline || installBlockedByPendingMove}
                onClick={() => this.install()}
              >
                <sl-icon slot="prefix" name="download"></sl-icon>
                Install Engine
              </sl-button>
            </div>
          ) : (
            <div class="fragment-wrapper">
              <sl-button variant="primary" disabled={this.isBusy} onClick={() => this.install()}>
                <sl-icon slot="prefix" name="arrow-repeat"></sl-icon>
                Reinstall / Update
              </sl-button>
              <sl-button
                variant="danger"
                outline
                disabled={this.isBusy}
                loading={this.uninstalling}
                onClick={() => this.requestUninstall()}
              >
                Uninstall
              </sl-button>
            </div>
          )}
        </div>
      </div>
    );
  }

  renderPlaceholder() {
    return (
      <div class="models-placeholder">
        Install stable-diffusion.cpp above to browse compatible image models and choose your default model.
      </div>
    );
  }

  renderModelCard(model: ImageGenModel) {
    const isDefault = settingsState.defaultImageModel === model.id;
    const downloadProgress = this.downloadingModels[model.id];
    const isDownloading = Boolean(downloadProgress);
    const [width = '', height = ''] = (model.defaultResolution || '').split('x');
    const storage = this.status.storage;
    const driveFreeBytes = storage?.driveFreeBytes || 0;
    const lowSpaceForModel = !model.installed && driveFreeBytes > 0 && driveFreeBytes < model.estimatedSizeBytes;

    return (
      <div class={`model-card${isDefault ? ' default-model' : ''}`} key={model.id}>
        <div class="model-main">
          <div class="model-name-row">
            <span class="model-name">{model.name}</span>
            {isDefault && <sl-badge variant="primary">Default</sl-badge>}
          </div>
          <div class="model-badges">
            <sl-tag size="small">{model.family}</sl-tag>
            <sl-tag size="small">{model.minVramGb} GB VRAM</sl-tag>
            <sl-tag size="small">{model.sizeLabel || this.formatBytes(model.estimatedSizeBytes)}</sl-tag>
            {model.supportsRefEdit && <sl-tag size="small" variant="primary">Ref Image Edit</sl-tag>}
            {lowSpaceForModel && storage && (
              <sl-tag size="small" variant="warning">Low space on {storage.selectedDrive}</sl-tag>
            )}
            {(model.tags || []).map(tag => <sl-tag key={tag} size="small" variant="neutral">{tag}</sl-tag>)}
          </div>
          <div class="model-description">{model.description}</div>
          <div class="model-recipe">
            {model.defaultSteps} steps · {width || model.defaultResolution}{height ? `×${height}` : ''}
          </div>
          {isDownloading && downloadProgress && (
            <div class="model-download-progress">
              <sl-progress-bar value={downloadProgress.percent || 0}></sl-progress-bar>
              <div class="model-progress-message">
                File {downloadProgress.fileIndex}/{downloadProgress.totalFiles}
                {downloadProgress.fileName ? ` · ${downloadProgress.fileName}` : ''}
                {' '}({downloadProgress.percent}%)
              </div>
            </div>
          )}
        </div>
        <div class="model-actions">
          {model.installed ? (
            <sl-badge variant="success">Downloaded</sl-badge>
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
              disabled={isDownloading || this.movingStorage || this.uninstalling}
              onClick={() => this.downloadModel(model)}
            >
              <sl-icon slot="prefix" name="download"></sl-icon>
              {isDownloading ? 'Downloading...' : 'Download'}
            </sl-button>
          )}
          {model.installed && (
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
    if (!this.status.installed) return this.renderPlaceholder();

    const installedCount = this.modelsResponse.installedCount;
    const availableCount = this.modelsResponse.models.length;
    const filtered = this.filteredModels();
    const storage = this.status.storage;

    return (
      <div class="models-section">
        <div class="models-toolbar">
          <div>
            <div class="models-title-row">
              <span class="models-title">Image Models</span>
              <span class="count-pill">{installedCount} installed / {availableCount} available</span>
            </div>
            <div class="models-dir-line">
              <span class="install-path">{this.modelsResponse.modelsDir}</span>
              {storage && storage.driveFreeBytes > 0 && (
                <span> · {this.formatStorageBytes(storage.driveFreeBytes)} free on {storage.selectedDrive}</span>
              )}
            </div>
          </div>
          <div class="models-controls">
            <div class="filter-buttons">
              <sl-button
                size="small"
                variant={this.modelFilter === 'all' ? 'primary' : 'default'}
                onClick={() => (this.modelFilter = 'all')}
              >
                All
              </sl-button>
              <sl-button
                size="small"
                variant={this.modelFilter === 'installed' ? 'primary' : 'default'}
                onClick={() => (this.modelFilter = 'installed')}
              >
                Installed
              </sl-button>
            </div>
            <sl-input
              size="small"
              clearable
              placeholder="Search name, family, or tag"
              value={this.modelSearch}
              ref={(el: any) => (this.modelSearchInputEl = this.bindElementEvent(this.modelSearchInputEl, el as HTMLElement | undefined, 'sl-input', this.boundHandleModelSearchInput))}
            >
              <sl-icon slot="prefix" name="search"></sl-icon>
            </sl-input>
            <sl-icon-button
              name="arrow-clockwise"
              label="Refresh image models"
              onClick={() => this.loadModels()}
            ></sl-icon-button>
          </div>
        </div>

        {this.modelsLoading ? (
          <div class="models-list">
            {[0, 1, 2].map(index => (
              <div class="model-card skeleton-card" key={index}>
                <sl-skeleton effect="pulse"></sl-skeleton>
                <sl-skeleton effect="pulse"></sl-skeleton>
              </div>
            ))}
          </div>
        ) : (
          <div class="models-list">
            {filtered.map(model => this.renderModelCard(model))}
            {!filtered.length && <div class="models-empty">No image models match your filter.</div>}
          </div>
        )}
      </div>
    );
  }

  render() {
    return (
      <div class="settings-section">
        <div class="settings-header">Image Generation</div>

        <div class="settings-grid">
          {this.renderToggleCard(
            'Enable Image Generation',
            'Generate and edit images locally (text-to-image & image-to-image) using stable-diffusion.cpp',
            settingsState.imageGenEnabled,
            'imageGenEnabled',
          )}
          {this.renderToggleCard(
            'Auto-Unload LLM Before Generating',
            'Frees GPU VRAM by unloading the active Ollama model before generating images — recommended for GPUs under 24 GB',
            settingsState.unloadLlmBeforeImageGen,
            'unloadLlmBeforeImageGen',
          )}
        </div>

        <div class="settings-header engine-section-title">Engine & Storage</div>
        {!this.status.backendOnline && (
          <sl-alert variant="warning" open>
            <sl-icon slot="icon" name="exclamation-triangle"></sl-icon>
            Image generation backend is offline — start the LocalMind backend server on port 5000 to manage installation and models.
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
        {this.renderEngineCard()}
        {this.renderModelsSection()}
      </div>
    );
  }
}
