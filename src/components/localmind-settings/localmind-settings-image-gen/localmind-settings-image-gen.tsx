import { Component, h, State } from '@stencil/core';
import { Alert } from '../../../services/alert.service';
import { backgroundTasksService, backgroundTasksState } from '../../../services/background-tasks.service';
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

type ResettableImageGenSetting = 'imageGenEnabled' | 'unloadLlmBeforeImageGen';

const DEFAULT_IMAGE_GEN_ENABLED = true;
const DEFAULT_UNLOAD_LLM = false;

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
  @State() localActionError = '';
  @State() uninstalling = false;
  @State() confirmUninstall = false;
  @State() changingDrive = false;
  @State() deletingAllModels = false;
  @State() selectedDrive = '';
  @State() private taskTick = 0;

  private isDisconnected = false;
  private statusRequestId = 0;
  private unsubscribeTaskUpdates?: () => void;
  private unsubscribeTaskDone?: () => void;

  private get installing(): boolean {
    return backgroundTasksState.imageGenInstalling;
  }

  private get movingStorage(): boolean {
    return backgroundTasksState.imageGenMovingStorage;
  }

  private get moveProgress(): ImageGenMoveProgress | null {
    return backgroundTasksState.imageGenMoveProgress;
  }

  private get downloadingModels(): Record<string, ImageGenModelDownloadProgress> {
    return backgroundTasksState.imageGenDownloads;
  }

  private get actionError(): string {
    return this.localActionError || backgroundTasksState.imageGenActionError;
  }

  private set actionError(value: string) {
    this.localActionError = value;
    if (!value) {
      backgroundTasksState.imageGenActionError = '';
    }
  }

  private get effectiveInstallState(): ImageGenInstallProgress {
    if (backgroundTasksState.imageGenInstallProgress) {
      return backgroundTasksState.imageGenInstallProgress;
    }
    return this.status.installState;
  }

  private imageGenSwitchEl?: HTMLElement & { checked?: boolean };
  private unloadSwitchEl?: HTMLElement & { checked?: boolean };
  private driveSelectEl?: HTMLElement & { value?: string };
  private backendSelectEl?: HTMLElement & { value?: string };

  private boundHandleImageGenSwitch = (event: Event) => this.handleSwitchChange('imageGenEnabled', event);
  private boundHandleUnloadSwitch = (event: Event) => this.handleSwitchChange('unloadLlmBeforeImageGen', event);
  private boundHandleDriveChange = (event: Event) => this.handleDriveChange(event);
  private boundHandleBackendChange = (event: Event) => this.handleBackendChange(event);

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
    this.unsubscribeTaskUpdates = backgroundTasksService.subscribe('image-gen', () => {
      if (!this.isDisconnected) {
        this.taskTick = (this.taskTick + 1) % 1_000_000;
      }
    });
    this.unsubscribeTaskDone = backgroundTasksService.onCompleted('image-gen', () => {
      if (!this.isDisconnected) {
        void this.loadStatus();
      }
    });
    void this.loadStatus();
  }

  disconnectedCallback() {
    this.isDisconnected = true;
    this.statusRequestId++;
    this.unsubscribeTaskUpdates?.();
    this.unsubscribeTaskUpdates = undefined;
    this.unsubscribeTaskDone?.();
    this.unsubscribeTaskDone = undefined;
    this.bindElementEvents(this.imageGenSwitchEl, undefined, [['sl-change', this.boundHandleImageGenSwitch]]);
    this.bindElementEvents(this.unloadSwitchEl, undefined, [['sl-change', this.boundHandleUnloadSwitch]]);
    this.bindElementEvents(this.driveSelectEl, undefined, [['sl-change', this.boundHandleDriveChange]]);
    this.bindElementEvents(this.backendSelectEl, undefined, [['sl-change', this.boundHandleBackendChange]]);
  }

  async loadStatus() {
    const requestId = ++this.statusRequestId;
    const status = await imageGenService.getStatus();
    if (this.isDisconnected || requestId !== this.statusRequestId) return;
    this.status = status;
    this.selectedDrive = this.status.storage?.selectedDrive || '';
    if (this.status.installed || (this.status.storage?.installedModelCount || 0) > 0) {
      await this.loadModels(requestId);
    } else {
      this.modelsResponse = {
        models: [],
        modelsDir: this.status.storage?.modelsDir || 'models/image',
        installedCount: 0,
      };
      backgroundTasksService.reconcileImageGen(this.status);
    }
  }

  async loadModels(requestId?: number) {
    this.modelsLoading = true;
    try {
      const modelsResponse = await imageGenService.getModels();
      if (this.isDisconnected || (requestId !== undefined && requestId !== this.statusRequestId)) return;
      this.modelsResponse = modelsResponse;
      backgroundTasksService.reconcileImageGen(this.status, this.modelsResponse);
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
      this.changingDrive ||
      this.movingStorage ||
      this.deletingAllModels ||
      Object.keys(this.downloadingModels).length > 0
    );
  }

  handleSwitchChange(key: ResettableImageGenSetting, event: any) {
    settingsService.updateSetting(key, Boolean(event.target?.checked));
  }

  handleResetSetting(key: ResettableImageGenSetting) {
    if (key === 'imageGenEnabled') {
      if (this.imageGenSwitchEl) this.imageGenSwitchEl.checked = DEFAULT_IMAGE_GEN_ENABLED;
      settingsService.updateSetting('imageGenEnabled', DEFAULT_IMAGE_GEN_ENABLED);
    } else {
      if (this.unloadSwitchEl) this.unloadSwitchEl.checked = DEFAULT_UNLOAD_LLM;
      settingsService.updateSetting('unloadLlmBeforeImageGen', DEFAULT_UNLOAD_LLM);
    }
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
    const targetDrive = (this.driveSelectEl?.value || this.selectedDrive || '').trim();
    const activeDrive = this.status.storage?.selectedDrive || '';
    if (!targetDrive || targetDrive === activeDrive || this.isBusy) return;

    this.actionError = '';
    this.confirmUninstall = false;

    try {
      const updatedStatus = await backgroundTasksService.moveImageGenStorage(
        targetDrive,
        this.status.storage?.totalUsedBytes || 0,
      );
      if (this.isDisconnected) return;
      this.status = updatedStatus;
      this.selectedDrive = this.status.storage?.selectedDrive || targetDrive;
      if (this.status.installed || (this.status.storage?.installedModelCount || 0) > 0) {
        await this.loadModels();
      }
    } catch {
      if (!this.isDisconnected) {
        this.selectedDrive = this.status.storage?.selectedDrive || activeDrive;
      }
    }
  }

  async install() {
    this.actionError = '';
    this.confirmUninstall = false;

    try {
      const targetDrive = (this.driveSelectEl?.value || this.selectedDrive || this.status.storage?.selectedDrive || '').trim() || undefined;
      const updatedStatus = await backgroundTasksService.installImageGenEngine(settingsState.imageGenBackend, targetDrive);
      if (this.isDisconnected) return;
      this.status = updatedStatus;
      this.selectedDrive = this.status.storage?.selectedDrive || this.selectedDrive;
      if (this.status.installed) await this.loadModels();
    } catch {
      // Error state and message are managed by backgroundTasksService.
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
    if (
      this.downloadingModels[model.id] ||
      this.installing ||
      this.uninstalling ||
      this.changingDrive ||
      this.movingStorage ||
      this.deletingAllModels
    ) {
      return;
    }
    this.actionError = '';
    await backgroundTasksService.downloadImageGenModel(model);
  }

  async deleteModel(model: ImageGenModel) {
    this.actionError = '';
    try {
      await imageGenService.deleteModel(model.id);
      await this.loadStatus();
      if (settingsState.defaultImageModel === model.id) {
        const nextDefault = this.sortedModels().find(m => m.installed && m.id !== model.id);
        settingsService.updateSetting('defaultImageModel', nextDefault?.id ?? '');
        if (nextDefault) {
          Alert.success(`${model.name} deleted. ${nextDefault.name} is now the default.`);
          return;
        }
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

  private sortedModels(): ImageGenModel[] {
    const defaultId = settingsState.defaultImageModel;
    return [...this.modelsResponse.models].sort((a, b) => {
      const aDefault = a.id === defaultId ? 0 : 1;
      const bDefault = b.id === defaultId ? 0 : 1;
      if (aDefault !== bDefault) return aDefault - bDefault;

      const aInstalled = a.installed ? 0 : 1;
      const bInstalled = b.installed ? 0 : 1;
      return aInstalled - bInstalled;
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

  private renderResetButton(key: ResettableImageGenSetting) {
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

  private renderToggleRow(title: string, description: string, checked: boolean, settingKey: ResettableImageGenSetting, hint?: string) {
    const setRef = (el: HTMLElement | undefined) => {
      if (settingKey === 'imageGenEnabled') {
        this.imageGenSwitchEl = this.bindElementEvents(this.imageGenSwitchEl, el, [['sl-change', this.boundHandleImageGenSwitch]]) as
          | (HTMLElement & { checked?: boolean })
          | undefined;
      } else {
        this.unloadSwitchEl = this.bindElementEvents(this.unloadSwitchEl, el, [['sl-change', this.boundHandleUnloadSwitch]]) as
          | (HTMLElement & { checked?: boolean })
          | undefined;
      }
    };

    return (
      <div class="setting-row">
        <div class="setting-card">
          <div class="setting-info">
            <div class="setting-title">{title}</div>
            <div class="setting-description">{description}</div>
            {hint && <div class="setting-hint">{hint}</div>}
          </div>
          <div class="setting-control switch-control">
            <sl-switch checked={checked} aria-label={title} ref={(el: any) => setRef(el as HTMLElement | undefined)}></sl-switch>
          </div>
        </div>
        {this.renderResetButton(settingKey)}
      </div>
    );
  }

  private renderStatusBadge() {
    const installState = this.effectiveInstallState;
    if (this.movingStorage || this.moveProgress) {
      return (
        <span class="status-badge status-active">
          <span class="status-dot"></span>
          <span>Moving…</span>
        </span>
      );
    }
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

  private renderStorageSection() {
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
    const hasSpaceForMove = !isPendingMove || !targetDriveObj || storage.totalUsedBytes === 0 || targetDriveObj.freeBytes >= requiredMoveBytes;
    const showLowSpaceWarning = Boolean(targetDriveObj) && targetDriveObj!.freeBytes < LOW_FREE_SPACE_WARNING_BYTES;

    const usageSummary = hasInstalledData
      ? [
          `Used ${this.formatStorageBytes(storage.totalUsedBytes)}`,
          storage.engineSizeBytes > 0 ? `Engine ${this.formatStorageBytes(storage.engineSizeBytes)}` : '',
          storage.modelsSizeBytes > 0 ? `Models ${this.formatStorageBytes(storage.modelsSizeBytes)}` : '',
          storage.generatedImagesSizeBytes > 0 ? `Generated ${this.formatStorageBytes(storage.generatedImagesSizeBytes)}` : '',
          activeDriveObj ? `${this.formatStorageBytes(activeDriveObj.freeBytes)} free` : '',
        ]
          .filter(Boolean)
          .join(' · ')
      : targetDriveObj
        ? `${this.formatStorageBytes(targetDriveObj.freeBytes)} free of ${this.formatStorageBytes(targetDriveObj.totalBytes)} on ${targetDriveObj.id}`
        : '';

    return (
      <div class="storage-panel">
        <div class="engine-subrow">
          <div class="setting-info">
            <div class="engine-subrow-title">Storage drive</div>
            <div class="storage-path-line">
              <span class="install-path">{targetDriveObj?.storageRoot || storage.storageRoot}</span>
            </div>
            {usageSummary && <div class="storage-usage-line">{usageSummary}</div>}
          </div>
          {drives.length > 0 && (
            <div class="engine-subrow-control">
              <sl-select
                class="engine-select"
                placement="bottom"
                value={currentSelection}
                aria-label="Install drive"
                disabled={this.isBusy || !this.status.backendOnline}
                ref={(el: any) =>
                  (this.driveSelectEl = this.bindElementEvents(this.driveSelectEl, el as HTMLElement | undefined, [['sl-change', this.boundHandleDriveChange]]) as
                    | (HTMLElement & { value?: string })
                    | undefined)
                }
              >
                {drives.map(drive => (
                  <sl-option key={drive.id} value={drive.id} disabled={drive.writable === false}>
                    {drive.label}
                  </sl-option>
                ))}
              </sl-select>
            </div>
          )}
        </div>

        {showLowSpaceWarning && targetDriveObj && (
          <div class="storage-notice warning">
            <sl-icon name="exclamation-triangle" aria-hidden="true"></sl-icon>
            <span>
              {hasInstalledData && currentSelection === activeDrive
                ? `Low free space on ${targetDriveObj.id} (${this.formatStorageBytes(targetDriveObj.freeBytes)} left). Clean up ${targetDriveObj.id} or move storage before downloading more models.`
                : `You shouldn't install on ${targetDriveObj.id} — only ${this.formatStorageBytes(targetDriveObj.freeBytes)} free (10 GB recommended). Clean up ${targetDriveObj.id} or choose another drive.`}
            </span>
          </div>
        )}

        {!storage.driveAvailable && (
          <div class="storage-notice danger">
            <sl-icon name="exclamation-octagon" aria-hidden="true"></sl-icon>
            <span>Configured drive ({activeDrive}) is unavailable. Select another drive above.</span>
          </div>
        )}

        {isPendingMove && !this.movingStorage && (
          <div class="inline-banner">
            <div class="inline-banner-copy">
              <div class="inline-banner-title">
                Move {this.formatStorageBytes(storage.totalUsedBytes)} to {targetDriveObj?.storageRoot || currentSelection}?
              </div>
              <div class="inline-banner-subtitle">Copies engine, models, and generated images, then cleans up {activeDrive}.</div>
              {!hasSpaceForMove && targetDriveObj && (
                <div class="inline-banner-error">
                  Need {this.formatStorageBytes(requiredMoveBytes)}, only {this.formatStorageBytes(targetDriveObj.freeBytes)} free on {targetDriveObj.id}.
                </div>
              )}
            </div>
            <div class="inline-banner-actions">
              <sl-button size="small" variant="primary" disabled={!hasSpaceForMove || this.isBusy} onClick={() => this.moveToSelectedDrive()}>
                <sl-icon slot="prefix" name="folder-symlink"></sl-icon>
                Move to {currentSelection}
              </sl-button>
              <sl-button size="small" disabled={this.isBusy} onClick={() => (this.selectedDrive = activeDrive)}>
                Cancel
              </sl-button>
            </div>
          </div>
        )}

        {this.movingStorage && this.moveProgress && (
          <div class="progress-block">
            <sl-progress-bar value={this.moveProgress.percent || 0}></sl-progress-bar>
            <div class="progress-message">
              {this.moveProgress.percent}% · {this.moveProgress.message || 'Moving files…'}
              {this.moveProgress.totalBytes > 0 && ` (${this.formatStorageBytes(this.moveProgress.copiedBytes)} / ${this.formatStorageBytes(this.moveProgress.totalBytes)})`}
            </div>
          </div>
        )}

        {!this.status.installed && storage.modelsSizeBytes > 0 && !isPendingMove && (
          <div class="inline-banner warning">
            <div class="inline-banner-copy">
              <div class="inline-banner-title">
                {storage.installedModelCount} model(s) ({this.formatStorageBytes(storage.modelsSizeBytes)}) remain on {activeDrive}
              </div>
              <div class="inline-banner-subtitle">Reinstall the engine, move these models, or delete them.</div>
            </div>
            <div class="inline-banner-actions">
              <sl-button size="small" variant="danger" outline disabled={this.isBusy} loading={this.deletingAllModels} onClick={() => this.deleteAllModels()}>
                Delete models
              </sl-button>
            </div>
          </div>
        )}
      </div>
    );
  }

  private renderEngineCard() {
    const progress = this.effectiveInstallState;
    const isInstalling = this.installing || progress.status === 'installing';
    const storage = this.status.storage;
    const activeDrive = storage?.selectedDrive || '';
    const installBlockedByPendingMove = Boolean(storage?.hasInstalledData && this.selectedDrive && this.selectedDrive !== activeDrive);

    return (
      <div class="setting-row">
        <div class="setting-card engine-card">
          <div class="engine-header">
            <div class="engine-heading">
              <div class="engine-icon">
                <sl-icon name="image" aria-hidden="true"></sl-icon>
              </div>
              <div class="engine-heading-text">
                <div class="engine-title-row">
                  <span class="engine-title">stable-diffusion.cpp</span>
                  {this.renderStatusBadge()}
                </div>
                <div class="engine-meta-line">
                  <a class="inline-link" href={this.status.repoUrl || 'https://github.com/leejet/stable-diffusion.cpp'} target="_blank" rel="noopener noreferrer">
                    github.com/leejet/stable-diffusion.cpp
                    <sl-icon name="box-arrow-up-right" aria-hidden="true"></sl-icon>
                  </a>
                  {this.status.installed && (
                    <span class="engine-installed-meta">
                      · {this.accelerationLabel()}
                      {this.status.version ? ` · ${this.status.version}` : ''}
                    </span>
                  )}
                </div>
              </div>
            </div>

            <div class="engine-actions">
              {!this.status.installed ? (
                <sl-button variant="primary" disabled={this.isBusy || !this.status.backendOnline || installBlockedByPendingMove} onClick={() => this.install()}>
                  <sl-icon slot="prefix" name="download"></sl-icon>
                  Install
                </sl-button>
              ) : (
                <div class="engine-action-group">
                  <sl-button variant="default" size="small" disabled={this.isBusy} onClick={() => this.install()}>
                    <sl-icon slot="prefix" name="arrow-repeat"></sl-icon>
                    Update
                  </sl-button>
                  <sl-button variant="danger" size="small" outline disabled={this.isBusy} loading={this.uninstalling} onClick={() => this.requestUninstall()}>
                    Uninstall
                  </sl-button>
                </div>
              )}
            </div>
          </div>

          {!this.status.installed && (
            <div class="engine-subrow engine-subrow--divided">
              <div class="setting-info">
                <div class="engine-subrow-title">Acceleration</div>
                <div class="setting-description">Detected: {this.accelerationLabel()}</div>
              </div>
              <div class="engine-subrow-control">
                <sl-select
                  class="engine-select"
                  placement="bottom"
                  value={settingsState.imageGenBackend}
                  aria-label="Acceleration backend"
                  disabled={this.isBusy || !this.status.backendOnline}
                  ref={(el: any) =>
                    (this.backendSelectEl = this.bindElementEvents(this.backendSelectEl, el as HTMLElement | undefined, [['sl-change', this.boundHandleBackendChange]]) as
                      | (HTMLElement & { value?: string })
                      | undefined)
                  }
                >
                  <sl-option value="auto">Auto</sl-option>
                  <sl-option value="cuda">CUDA</sl-option>
                  <sl-option value="vulkan">Vulkan</sl-option>
                  <sl-option value="metal">Metal</sl-option>
                  <sl-option value="cpu">CPU</sl-option>
                </sl-select>
              </div>
            </div>
          )}

          {this.renderStorageSection()}

          {isInstalling && (
            <div class="progress-block progress-block--divided">
              <sl-progress-bar value={progress.percent || 0}></sl-progress-bar>
              <div class="progress-message">
                {progress.percent}% · {progress.message || 'Installing…'}
              </div>
            </div>
          )}

          {this.confirmUninstall && (
            <div class="inline-banner danger">
              <div class="inline-banner-copy">
                <div class="inline-banner-title">Uninstall stable-diffusion.cpp?</div>
                <div class="inline-banner-subtitle">
                  {storage?.installedModelCount || 0} model(s) ({this.formatStorageBytes(storage?.modelsSizeBytes || 0)}) on {activeDrive || 'this drive'}. Past generated images are kept.
                </div>
              </div>
              <div class="inline-banner-actions">
                <sl-button size="small" variant="danger" disabled={this.isBusy} loading={this.uninstalling} onClick={() => this.uninstall(true)}>
                  Uninstall Engine &amp; Delete Models
                </sl-button>
                <sl-button size="small" variant="default" disabled={this.isBusy} onClick={() => this.uninstall(false)}>
                  Engine Only
                </sl-button>
                <sl-button size="small" variant="text" disabled={this.isBusy} onClick={() => (this.confirmUninstall = false)}>
                  Cancel
                </sl-button>
              </div>
            </div>
          )}
        </div>
        <div class="reset-btn-slot reset-btn-spacer" aria-hidden="true"></div>
      </div>
    );
  }

  private renderModelRow(model: ImageGenModel) {
    const isDefault = settingsState.defaultImageModel === model.id;
    const downloadProgress = this.downloadingModels[model.id];
    const isDownloading = Boolean(downloadProgress);
    const [width = '', height = ''] = (model.defaultResolution || '').split('x');
    const storage = this.status.storage;
    const driveFreeBytes = storage?.driveFreeBytes || 0;
    const lowSpaceForModel = !model.installed && driveFreeBytes > 0 && driveFreeBytes < model.estimatedSizeBytes;
    const resolutionLabel = width && height ? `${width}×${height}` : model.defaultResolution;
    const subtitle = model.description ? `${model.family} · ${model.description}` : model.family;

    return (
      <div class={{ 'model-row': true, 'is-default': isDefault }} key={model.id}>
        <div class="model-row-main">
          <div class="model-cell-info">
            <div class="model-name-row">
              <span class="model-name">{model.name}</span>
              {isDefault && <span class="model-pill model-pill-accent">Default</span>}
              {model.isCustom && <span class="model-pill">Custom</span>}
              {lowSpaceForModel && storage && <span class="model-pill model-pill-warning">Low space</span>}
            </div>
            <div class="model-subtitle" title={subtitle}>
              {subtitle}
            </div>
          </div>

          <div class="model-cell-meta numeric-col">
            <span class="model-primary-meta">{model.sizeLabel || this.formatBytes(model.estimatedSizeBytes)}</span>
            <span class="model-secondary-meta">{model.minVramGb} GB VRAM</span>
          </div>

          <div class="model-cell-meta defaults-col numeric-col">
            <span class="model-primary-meta">{model.defaultSteps} steps</span>
            <span class="model-secondary-meta">{resolutionLabel}</span>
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
                <sl-tooltip content="Delete" placement="bottom">
                  <sl-icon-button
                    class="model-action-btn delete-model-btn"
                    name="trash"
                    label={`Delete ${model.name}`}
                    disabled={this.isBusy}
                    onClick={() => this.deleteModel(model)}
                  ></sl-icon-button>
                </sl-tooltip>
              </div>
            ) : (
              <sl-tooltip content={isDownloading ? 'Downloading…' : 'Download'} placement="bottom">
                <sl-icon-button
                  class="model-action-btn download-model-btn"
                  name="download"
                  label={`Download ${model.name}`}
                  disabled={isDownloading || this.installing || this.movingStorage || this.uninstalling || this.deletingAllModels}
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
    const installedCount = this.modelsResponse.installedCount;
    const models = this.sortedModels();
    const availableCount = models.length;

    return (
      <div class="models-section">
        <div class="setting-row subsection-header-row">
          <div class="subsection-header-content">
            <div class="subsection-title-group">
              <span class="subsection-title">Image Models</span>
              {this.status.installed && (
                <code class="setting-param">
                  {installedCount} / {availableCount} installed
                </code>
              )}
            </div>
            {this.status.installed && (
              <div class="subsection-actions">
                <sl-icon-button class="refresh-btn" name="arrow-clockwise" label="Refresh image models" onClick={() => this.loadModels()}></sl-icon-button>
              </div>
            )}
          </div>
          <div class="reset-btn-slot reset-btn-spacer" aria-hidden="true"></div>
        </div>

        <div class="setting-row">
          {!this.status.installed ? (
            <div class="models-placeholder">Install stable-diffusion.cpp above to browse and download image models.</div>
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
                    <span class="numeric-col">Size</span>
                    <span class="numeric-col defaults-col">Defaults</span>
                    <span class="status-col">Status</span>
                    <span class="actions-col">Actions</span>
                  </div>
                  {models.map(model => this.renderModelRow(model))}
                </div>
              ) : (
                <div class="empty-state">No image models available.</div>
              )}
            </div>
          )}
          <div class="reset-btn-slot reset-btn-spacer" aria-hidden="true"></div>
        </div>
      </div>
    );
  }

  render() {
    return (
      <div class="settings-section">
        <div class="settings-header">Image Generation</div>

        <div class="settings-grid">
          {this.renderToggleRow('Enable image generation', 'Generate and edit images locally with stable-diffusion.cpp.', settingsState.imageGenEnabled, 'imageGenEnabled')}
          {this.renderToggleRow(
            'Unload LLM before generating',
            'Frees VRAM by unloading the active Ollama model.',
            settingsState.unloadLlmBeforeImageGen,
            'unloadLlmBeforeImageGen',
            'Recommended on GPUs under 24 GB VRAM.',
          )}
        </div>

        <div class="settings-subsection-header">Engine &amp; Storage</div>
        <div class="settings-grid">
          {!this.status.backendOnline && (
            <div class="setting-row">
              <div class="status-notice warning">
                <sl-icon name="exclamation-triangle" aria-hidden="true"></sl-icon>
                <span>Image generation backend is offline. Start the server on port 5000 to manage installation and models.</span>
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

        {this.renderModelsSection()}
      </div>
    );
  }
}
