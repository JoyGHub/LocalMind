import { Component, h, Method, State } from '@stencil/core';
import { Alert } from '../../../services/alert.service';
import { backgroundTasksService, backgroundTasksState } from '../../../services/background-tasks.service';
import { imageGenService } from '../../../services/image-gen.service';
import { getImageGenSecretKey, secretsService, secretsState } from '../../../services/secrets.service';
import { settingsService, settingsState } from '../../../services/settings.service';
import {
  CloudImageGenProviderId,
  ImageGenBackendType,
  ImageGenCloudModel,
  ImageGenEngineStatus,
  ImageGenInstallProgress,
  ImageGenModel,
  ImageGenModelDownloadProgress,
  ImageGenModelsResponse,
  ImageGenMoveProgress,
  ImageGenProviderId,
} from '../../../types/interfaces';

type ResettableImageGenSetting = 'imageGenEnabled' | 'unloadLlmBeforeImageGen' | 'imageGenProvider';

const DEFAULT_IMAGE_GEN_ENABLED = true;
const DEFAULT_UNLOAD_LLM = false;
const DEFAULT_IMAGE_GEN_PROVIDER: ImageGenProviderId = 'local_sdcpp';

const CLOUD_PROVIDER_META: Record<
  CloudImageGenProviderId,
  {
    label: string;
    keyUrl: string;
    defaultModel: string;
    description: string;
    privacyNote: string;
    fallbackModels: ImageGenCloudModel[];
  }
> = {
  openrouter: {
    label: 'OpenRouter',
    keyUrl: 'https://openrouter.ai/keys',
    defaultModel: 'google/gemini-3.1-flash-image',
    description: 'Unified API for Gemini, OpenAI GPT Image, FLUX.2, and Seedream.',
    privacyNote: 'Prompts and reference images are sent to OpenRouter and the selected model provider.',
    fallbackModels: [
      { id: 'google/gemini-3.1-flash-image', name: 'Google: Gemini 3.1 Flash Image', supportsText2Img: true, supportsRefEdit: true },
      { id: 'google/gemini-3.1-flash-lite-image', name: 'Google: Gemini 3.1 Flash Lite Image', supportsText2Img: true, supportsRefEdit: true },
      { id: 'google/gemini-3-pro-image', name: 'Google: Gemini 3 Pro Image', supportsText2Img: true, supportsRefEdit: true },
      { id: 'openai/gpt-image-2.6-flare', name: 'OpenAI: GPT Image 2.6 Flare', supportsText2Img: true, supportsRefEdit: true },
      { id: 'openai/gpt-image-2.6-sunburst', name: 'OpenAI: GPT Image 2.6 Sunburst', supportsText2Img: true, supportsRefEdit: true },
      { id: 'black-forest-labs/flux.2-pro', name: 'FLUX.2 Pro', supportsText2Img: true, supportsRefEdit: true },
      { id: 'bytedance-seed/seedream-4.5', name: 'ByteDance: Seedream 4.5', supportsText2Img: true, supportsRefEdit: true },
    ],
  },
  openai: {
    label: 'OpenAI',
    keyUrl: 'https://platform.openai.com/api-keys',
    defaultModel: 'gpt-image-2.6-flare',
    description: 'Direct OpenAI Images API (GPT Image 2.6).',
    privacyNote: 'Prompts and reference images are sent to OpenAI.',
    fallbackModels: [
      { id: 'gpt-image-2.6-flare', name: 'GPT Image 2.6 Flare', supportsText2Img: true, supportsRefEdit: true },
      { id: 'gpt-image-2.6-sunburst', name: 'GPT Image 2.6 Sunburst', supportsText2Img: true, supportsRefEdit: true },
    ],
  },
  gemini: {
    label: 'Google Gemini',
    keyUrl: 'https://aistudio.google.com/apikey',
    defaultModel: 'gemini-3.1-flash-image',
    description: 'Direct Google Gemini image generation and multi-reference editing.',
    privacyNote: 'Prompts and reference images are sent to Google Gemini.',
    fallbackModels: [
      { id: 'gemini-3.1-flash-image', name: 'Gemini 3.1 Flash Image', supportsText2Img: true, supportsRefEdit: true },
      { id: 'gemini-3.1-flash-lite-image', name: 'Gemini 3.1 Flash Lite Image', supportsText2Img: true, supportsRefEdit: true },
      { id: 'gemini-3-pro-image', name: 'Gemini 3 Pro Image', supportsText2Img: true, supportsRefEdit: true },
      { id: 'gemini-2.5-flash-image', name: 'Gemini 2.5 Flash Image (retires Mar 2027)', supportsText2Img: true, supportsRefEdit: true },
    ],
  },
};

function isCloudProviderId(provider: ImageGenProviderId): provider is CloudImageGenProviderId {
  return provider === 'openrouter' || provider === 'openai' || provider === 'gemini';
}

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
  @State() provider: ImageGenProviderId = settingsState.imageGenProvider || DEFAULT_IMAGE_GEN_PROVIDER;
  @State() cloudApiKeyDraft = '';
  @State() cloudModel = '';
  @State() cloudModels: ImageGenCloudModel[] = [];
  @State() cloudModelsLoading = false;
  @State() cloudModelsError = '';
  @State() cloudTesting = false;
  @State() cloudTestMessage = '';
  @State() cloudTestSucceeded = false;
  @State() private taskTick = 0;

  private isDisconnected = false;
  private statusRequestId = 0;
  private cloudModelsRequestId = 0;
  private cloudTestRequestId = 0;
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
  private providerSelectEl?: HTMLElement & { value?: string };
  private cloudApiKeyInputEl?: HTMLElement & { value?: string };
  private cloudModelSelectEl?: HTMLElement & { value?: string };
  private cloudModelInputEl?: HTMLElement & { value?: string };
  private driveSelectEl?: HTMLElement & { value?: string };
  private backendSelectEl?: HTMLElement & { value?: string };

  private boundHandleImageGenSwitch = (event: Event) => this.handleSwitchChange('imageGenEnabled', event);
  private boundHandleUnloadSwitch = (event: Event) => this.handleSwitchChange('unloadLlmBeforeImageGen', event);
  private boundHandleProviderChange = (event: Event) => this.handleProviderChange(event);
  private boundHandleCloudApiKeyInput = (event: Event) => this.handleCloudApiKeyInput(event);
  private boundHandleCloudModelSelect = (event: Event) => this.handleCloudModelChange((event.target as HTMLSelectElement)?.value ?? '');
  private boundHandleCloudModelInput = (event: Event) => this.handleCloudModelChange((event.target as HTMLInputElement)?.value ?? '');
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
    this.provider = settingsState.imageGenProvider || DEFAULT_IMAGE_GEN_PROVIDER;
    this.syncCloudDraftsForProvider(this.provider);
    void secretsService.loadStatus();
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
    if (isCloudProviderId(this.provider)) {
      void this.loadCloudModels(this.provider, false);
    }
  }

  disconnectedCallback() {
    this.isDisconnected = true;
    this.statusRequestId++;
    this.cloudModelsRequestId++;
    this.cloudTestRequestId++;
    this.unsubscribeTaskUpdates?.();
    this.unsubscribeTaskUpdates = undefined;
    this.unsubscribeTaskDone?.();
    this.unsubscribeTaskDone = undefined;
    this.bindElementEvents(this.imageGenSwitchEl, undefined, [['sl-change', this.boundHandleImageGenSwitch]]);
    this.bindElementEvents(this.unloadSwitchEl, undefined, [['sl-change', this.boundHandleUnloadSwitch]]);
    this.bindElementEvents(this.providerSelectEl, undefined, [['sl-change', this.boundHandleProviderChange]]);
    this.bindElementEvents(this.cloudApiKeyInputEl, undefined, [
      ['sl-input', this.boundHandleCloudApiKeyInput],
      ['sl-change', this.boundHandleCloudApiKeyInput],
      ['sl-clear', this.boundHandleCloudApiKeyInput],
    ]);
    this.bindElementEvents(this.cloudModelSelectEl, undefined, [['sl-change', this.boundHandleCloudModelSelect]]);
    this.bindElementEvents(this.cloudModelInputEl, undefined, [
      ['sl-input', this.boundHandleCloudModelInput],
      ['sl-change', this.boundHandleCloudModelInput],
      ['sl-clear', this.boundHandleCloudModelInput],
    ]);
    this.bindElementEvents(this.driveSelectEl, undefined, [['sl-change', this.boundHandleDriveChange]]);
    this.bindElementEvents(this.backendSelectEl, undefined, [['sl-change', this.boundHandleBackendChange]]);
  }

  @Method()
  async commitCurrentValues() {
    settingsService.updateSetting('imageGenProvider', this.provider);
    if (isCloudProviderId(this.provider)) {
      const trimmedKey = this.cloudApiKeyDraft.trim();
      const trimmedModel = this.cloudModel.trim() || CLOUD_PROVIDER_META[this.provider].defaultModel;
      this.cloudApiKeyDraft = trimmedKey;
      this.cloudModel = trimmedModel;
      settingsService.updateSetting('imageGenApiKeys', {
        ...settingsState.imageGenApiKeys,
        [this.provider]: trimmedKey,
      });
      settingsService.updateSetting('imageGenCloudModels', {
        ...settingsState.imageGenCloudModels,
        [this.provider]: trimmedModel,
      });
    }
  }

  private syncCloudDraftsForProvider(provider: ImageGenProviderId) {
    this.cloudTestMessage = '';
    this.cloudTestSucceeded = false;
    this.cloudModelsError = '';
    this.cloudTestRequestId++;
    this.cloudTesting = false;
    if (!isCloudProviderId(provider)) {
      this.cloudApiKeyDraft = '';
      this.cloudModel = '';
      this.cloudModels = [];
      return;
    }
    this.cloudApiKeyDraft = settingsState.imageGenApiKeys?.[provider] || '';
    this.cloudModel = settingsState.imageGenCloudModels?.[provider] || CLOUD_PROVIDER_META[provider].defaultModel;
    this.cloudModels = [...CLOUD_PROVIDER_META[provider].fallbackModels];
  }

  private handleProviderChange(event: Event) {
    const next = String((event.target as HTMLSelectElement)?.value || DEFAULT_IMAGE_GEN_PROVIDER) as ImageGenProviderId;
    if (next !== 'local_sdcpp' && !isCloudProviderId(next)) return;
    if (isCloudProviderId(this.provider)) {
      settingsService.updateSetting('imageGenApiKeys', {
        ...settingsState.imageGenApiKeys,
        [this.provider]: this.cloudApiKeyDraft.trim(),
      });
      if (this.cloudModel.trim()) {
        settingsService.updateSetting('imageGenCloudModels', {
          ...settingsState.imageGenCloudModels,
          [this.provider]: this.cloudModel.trim(),
        });
      }
    }
    this.provider = next;
    settingsService.updateSetting('imageGenProvider', next);
    this.syncCloudDraftsForProvider(next);
    if (isCloudProviderId(next)) {
      void this.loadCloudModels(next, false);
    }
  }

  private handleCloudApiKeyInput(event: Event) {
    if (!isCloudProviderId(this.provider)) return;
    const value = (event.target as HTMLInputElement)?.value ?? '';
    this.cloudApiKeyDraft = value;
    this.cloudTestMessage = '';
    settingsService.updateSetting('imageGenApiKeys', {
      ...settingsState.imageGenApiKeys,
      [this.provider]: value,
    });
  }

  private handleCloudModelChange(value: string) {
    if (!isCloudProviderId(this.provider)) return;
    this.cloudModel = value;
    const trimmed = value.trim();
    if (trimmed) {
      settingsService.updateSetting('imageGenCloudModels', {
        ...settingsState.imageGenCloudModels,
        [this.provider]: trimmed,
      });
    }
  }

  private async loadCloudModels(provider: CloudImageGenProviderId, refresh = false) {
    const requestId = ++this.cloudModelsRequestId;
    this.cloudModelsLoading = true;
    this.cloudModelsError = '';
    try {
      const response = await imageGenService.getProviderModels(provider, refresh);
      if (this.isDisconnected || requestId !== this.cloudModelsRequestId || this.provider !== provider) return;
      if (Array.isArray(response?.models) && response.models.length > 0) {
        this.cloudModels = response.models;
      } else {
        this.cloudModels = [...CLOUD_PROVIDER_META[provider].fallbackModels];
      }
    } catch (error) {
      if (this.isDisconnected || requestId !== this.cloudModelsRequestId || this.provider !== provider) return;
      this.cloudModels = [...CLOUD_PROVIDER_META[provider].fallbackModels];
      this.cloudModelsError = error instanceof Error ? error.message : 'Unable to fetch provider models.';
    } finally {
      if (!this.isDisconnected && requestId === this.cloudModelsRequestId) {
        this.cloudModelsLoading = false;
      }
    }
  }

  private async handleClearCloudApiKey(provider: CloudImageGenProviderId) {
    const secretKey = getImageGenSecretKey(provider);
    if (!secretKey) return;
    await secretsService.deleteSecret(secretKey);
    if (this.isDisconnected || this.provider !== provider) return;
    this.cloudApiKeyDraft = '';
    if (this.cloudApiKeyInputEl) this.cloudApiKeyInputEl.value = '';
    settingsService.updateSetting('imageGenApiKeys', {
      ...settingsState.imageGenApiKeys,
      [provider]: '',
    });
    this.cloudTestMessage = '';
  }

  private async testCloudConnection(provider: CloudImageGenProviderId) {
    const secretKey = getImageGenSecretKey(provider);
    const hasStored = Boolean(secretKey && secretsState.status?.[secretKey]?.configured);
    const trimmedDraft = this.cloudApiKeyDraft.trim();
    if (this.cloudTesting || (!trimmedDraft && !hasStored)) return;

    const requestId = ++this.cloudTestRequestId;
    this.cloudTesting = true;
    this.cloudTestMessage = '';
    try {
      const result = await imageGenService.testProvider(provider, trimmedDraft || undefined);
      if (this.isDisconnected || requestId !== this.cloudTestRequestId || this.provider !== provider) return;
      this.cloudTestSucceeded = true;
      this.cloudTestMessage = result.message || `Connected to ${CLOUD_PROVIDER_META[provider].label}.`;
    } catch (error) {
      if (this.isDisconnected || requestId !== this.cloudTestRequestId || this.provider !== provider) return;
      this.cloudTestSucceeded = false;
      this.cloudTestMessage = error instanceof Error ? error.message : String(error);
    } finally {
      if (!this.isDisconnected && requestId === this.cloudTestRequestId) {
        this.cloudTesting = false;
      }
    }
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

  handleSwitchChange(key: 'imageGenEnabled' | 'unloadLlmBeforeImageGen', event: any) {
    settingsService.updateSetting(key, Boolean(event.target?.checked));
  }

  handleResetSetting(key: ResettableImageGenSetting) {
    if (key === 'imageGenEnabled') {
      if (this.imageGenSwitchEl) this.imageGenSwitchEl.checked = DEFAULT_IMAGE_GEN_ENABLED;
      settingsService.updateSetting('imageGenEnabled', DEFAULT_IMAGE_GEN_ENABLED);
    } else if (key === 'unloadLlmBeforeImageGen') {
      if (this.unloadSwitchEl) this.unloadSwitchEl.checked = DEFAULT_UNLOAD_LLM;
      settingsService.updateSetting('unloadLlmBeforeImageGen', DEFAULT_UNLOAD_LLM);
    } else {
      this.provider = DEFAULT_IMAGE_GEN_PROVIDER;
      if (this.providerSelectEl) this.providerSelectEl.value = DEFAULT_IMAGE_GEN_PROVIDER;
      settingsService.updateSetting('imageGenProvider', DEFAULT_IMAGE_GEN_PROVIDER);
      this.syncCloudDraftsForProvider(DEFAULT_IMAGE_GEN_PROVIDER);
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

  async openModelInExplorer(model: ImageGenModel) {
    if (!model.localPath) {
      Alert.error(`Local path is unavailable for ${model.name}.`);
      return;
    }
    try {
      await imageGenService.openModelInExplorer(model.localPath);
    } catch (error) {
      const message = error instanceof Error ? error.message : `Failed to open ${model.name} in Explorer.`;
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

  private renderToggleRow(title: string, description: string, checked: boolean, settingKey: 'imageGenEnabled' | 'unloadLlmBeforeImageGen', hint?: string) {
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

  private renderProviderRow() {
    return (
      <div class="setting-row">
        <div class="setting-card">
          <div class="setting-info">
            <div class="setting-title">Provider</div>
            <div class="setting-description">Choose between local stable-diffusion.cpp or a cloud image API.</div>
          </div>
          <div class="setting-control">
            <sl-select
              id="image-gen-provider"
              class="engine-select"
              placement="bottom"
              value={this.provider}
              aria-label="Image generation provider"
              ref={(el: any) =>
                (this.providerSelectEl = this.bindElementEvents(this.providerSelectEl, el as HTMLElement | undefined, [['sl-change', this.boundHandleProviderChange]]) as
                  | (HTMLElement & { value?: string })
                  | undefined)
              }
            >
              <sl-option value="local_sdcpp">Local (stable-diffusion.cpp)</sl-option>
              <sl-option value="openrouter">OpenRouter</sl-option>
              <sl-option value="openai">OpenAI</sl-option>
              <sl-option value="gemini">Google Gemini</sl-option>
            </sl-select>
          </div>
        </div>
        {this.renderResetButton('imageGenProvider')}
      </div>
    );
  }

  private renderCloudProviderSection(provider: CloudImageGenProviderId) {
    const meta = CLOUD_PROVIDER_META[provider];
    const secretKey = getImageGenSecretKey(provider);
    const storedEntry = secretKey ? secretsState.status?.[secretKey] : undefined;
    const hasStoredKey = Boolean(storedEntry?.configured);
    const hasKey = this.cloudApiKeyDraft.trim().length > 0 || hasStoredKey;
    const hasCurrentModelInList = this.cloudModels.some(m => m.id === this.cloudModel);
    const modelOptions = hasCurrentModelInList || !this.cloudModel.trim()
      ? this.cloudModels
      : [{ id: this.cloudModel.trim(), name: this.cloudModel.trim(), supportsText2Img: true, supportsRefEdit: true }, ...this.cloudModels];

    return (
      <div class="cloud-provider-section">
        <div class="settings-subsection-header">{meta.label} Configuration</div>
        <div class="settings-grid">
          <div class="setting-row">
            <div class="setting-card api-key-card">
              <div class="setting-info">
                <div class="setting-title">
                  <span>{meta.label} API key</span>
                  <span class={{ 'status-badge': true, 'status-installed': hasKey }}>
                    {hasKey ? <sl-icon name="check-circle-fill" aria-hidden="true"></sl-icon> : <span class="status-dot"></span>}
                    <span>
                      {hasStoredKey
                        ? `Configured${storedEntry?.last4 ? ` (••••${storedEntry.last4})` : ''}`
                        : this.cloudApiKeyDraft.trim()
                          ? 'Unsaved'
                          : 'Not configured'}
                    </span>
                  </span>
                </div>
                <div class="setting-description">
                  Stored securely on this device (OS keyring).{' '}
                  <a class="inline-link" href={meta.keyUrl} target="_blank" rel="noopener noreferrer">
                    Get key
                    <sl-icon name="box-arrow-up-right" aria-hidden="true"></sl-icon>
                  </a>
                </div>
                <div class="setting-hint">{meta.privacyNote}</div>
              </div>
              <div class="setting-control">
                <div class="api-key-control">
                  <sl-input
                    id="image-gen-cloud-api-key"
                    class="api-key-input"
                    type="password"
                    password-toggle
                    clearable
                    aria-label={`${meta.label} API key`}
                    placeholder={hasStoredKey ? 'Enter new key to replace saved key' : 'Enter API key'}
                    value={this.cloudApiKeyDraft}
                    ref={(el: any) =>
                      (this.cloudApiKeyInputEl = this.bindElementEvents(this.cloudApiKeyInputEl, el as HTMLElement | undefined, [
                        ['sl-input', this.boundHandleCloudApiKeyInput],
                        ['sl-change', this.boundHandleCloudApiKeyInput],
                        ['sl-clear', this.boundHandleCloudApiKeyInput],
                      ]) as (HTMLElement & { value?: string }) | undefined)
                    }
                  ></sl-input>
                  <sl-button
                    class="cloud-action-btn"
                    variant="default"
                    loading={this.cloudTesting}
                    disabled={this.cloudTesting || !hasKey}
                    onClick={() => this.testCloudConnection(provider)}
                  >
                    Test
                  </sl-button>
                  {hasStoredKey && (
                    <sl-button class="cloud-action-btn" variant="default" size="small" onClick={() => void this.handleClearCloudApiKey(provider)}>
                      Remove
                    </sl-button>
                  )}
                </div>
                {this.cloudTestMessage && (
                  <div class={{ 'setting-feedback': true, success: this.cloudTestSucceeded, error: !this.cloudTestSucceeded }} role={this.cloudTestSucceeded ? 'status' : 'alert'}>
                    <sl-icon name={this.cloudTestSucceeded ? 'check-circle-fill' : 'exclamation-circle'} aria-hidden="true"></sl-icon>
                    <span>{this.cloudTestMessage}</span>
                  </div>
                )}
              </div>
            </div>
            <div class="reset-btn-slot reset-btn-spacer" aria-hidden="true"></div>
          </div>

          <div class="setting-row">
            <div class="setting-card">
              <div class="setting-info">
                <div class="setting-title">
                  <span>Model</span>
                  {this.cloudModelsLoading && <sl-spinner></sl-spinner>}
                </div>
                <div class="setting-description">{meta.description}</div>
                <div class="setting-hint">Generated and edited images are saved locally so the viewer and upscaler work unchanged.</div>
              </div>
              <div class="setting-control">
                <div class="cloud-model-row">
                  <sl-select
                    id="image-gen-cloud-model-select"
                    class="engine-select"
                    placement="bottom"
                    value={this.cloudModel}
                    aria-label={`${meta.label} image model`}
                    ref={(el: any) =>
                      (this.cloudModelSelectEl = this.bindElementEvents(this.cloudModelSelectEl, el as HTMLElement | undefined, [['sl-change', this.boundHandleCloudModelSelect]]) as
                        | (HTMLElement & { value?: string })
                        | undefined)
                    }
                  >
                    {modelOptions.map(model => (
                      <sl-option key={model.id} value={model.id}>
                        {model.name}
                      </sl-option>
                    ))}
                  </sl-select>
                  <sl-tooltip content="Refresh models" placement="bottom">
                    <sl-icon-button
                      class="refresh-btn"
                      name="arrow-clockwise"
                      label="Refresh cloud image models"
                      disabled={this.cloudModelsLoading}
                      onClick={() => void this.loadCloudModels(provider, true)}
                    ></sl-icon-button>
                  </sl-tooltip>
                </div>
                <sl-input
                  id="image-gen-cloud-model-input"
                  clearable
                  aria-label="Custom model ID"
                  placeholder={`Or enter custom model ID (default: ${meta.defaultModel})`}
                  value={this.cloudModel}
                  ref={(el: any) =>
                    (this.cloudModelInputEl = this.bindElementEvents(this.cloudModelInputEl, el as HTMLElement | undefined, [
                      ['sl-input', this.boundHandleCloudModelInput],
                      ['sl-change', this.boundHandleCloudModelInput],
                      ['sl-clear', this.boundHandleCloudModelInput],
                    ]) as (HTMLElement & { value?: string }) | undefined)
                  }
                ></sl-input>
                {this.cloudModelsError && (
                  <div class="setting-feedback error" role="alert">
                    <sl-icon name="exclamation-circle" aria-hidden="true"></sl-icon>
                    <span>{this.cloudModelsError}</span>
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

  private renderModelCapabilities(model: ImageGenModel) {
    const supportsText2Img = model.supportsText2Img !== false;
    const supportsImg2Img = model.supportsImg2Img !== false;
    const supportsRefEdit = model.supportsRefEdit === true;

    return (
      <div class="model-cell-capabilities">
        {supportsText2Img && <span class="cap-pill">Text-to-Image</span>}
        {supportsImg2Img && <span class="cap-pill">Img2Img</span>}
        {supportsRefEdit && <span class="cap-pill cap-pill-accent">Ref Edit</span>}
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
    const isWindows = this.status.platform === 'windows';
    const downloadDisabled = isDownloading || this.installing || this.movingStorage || this.uninstalling || this.deletingAllModels;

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

          {this.renderModelCapabilities(model)}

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
            <sl-dropdown placement="bottom-end" hoist class="model-options-dropdown">
              <sl-icon-button slot="trigger" name="three-dots" class="model-action-btn" label={`Actions for ${model.name}`}></sl-icon-button>
              <sl-menu>
                {model.installed ? (
                  <sl-menu-item class="default-model-btn" disabled={isDefault} onClick={() => !isDefault && this.setDefaultModel(model)}>
                    <sl-icon slot="prefix" name={isDefault ? 'star-fill' : 'star'}></sl-icon>
                    {isDefault ? 'Default Model' : 'Set as Default'}
                  </sl-menu-item>
                ) : (
                  <sl-menu-item class="download-model-btn" disabled={downloadDisabled} onClick={() => !downloadDisabled && this.downloadModel(model)}>
                    <sl-icon slot="prefix" name="download"></sl-icon>
                    {isDownloading ? 'Downloading…' : 'Download'}
                  </sl-menu-item>
                )}
                {isWindows && (
                  <sl-menu-item
                    class="open-explorer-btn"
                    disabled={!model.installed || !model.localPath}
                    onClick={() => model.installed && model.localPath && void this.openModelInExplorer(model)}
                  >
                    <sl-icon slot="prefix" name="folder2-open"></sl-icon>
                    Open in explorer
                  </sl-menu-item>
                )}
                {model.installed && <sl-divider></sl-divider>}
                {model.installed && (
                  <sl-menu-item class="delete-model-btn" disabled={this.isBusy} onClick={() => !this.isBusy && void this.deleteModel(model)}>
                    <sl-icon slot="prefix" name="trash"></sl-icon>
                    Delete
                  </sl-menu-item>
                )}
              </sl-menu>
            </sl-dropdown>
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
                    <span>Capabilities</span>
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
    const isCloud = isCloudProviderId(this.provider);

    return (
      <div class="settings-section">
        <div class="settings-header">Image Generation</div>

        <div class="settings-grid">
          {this.renderToggleRow('Enable image generation', 'Generate and edit images using the selected local or cloud provider.', settingsState.imageGenEnabled, 'imageGenEnabled')}
          {this.renderProviderRow()}
          {!isCloud &&
            this.renderToggleRow(
              'Unload LLM before generating',
              'Frees VRAM by unloading the active Ollama model.',
              settingsState.unloadLlmBeforeImageGen,
              'unloadLlmBeforeImageGen',
              'Recommended on GPUs under 24 GB VRAM.',
            )}
        </div>

        {isCloud ? (
          this.renderCloudProviderSection(this.provider as CloudImageGenProviderId)
        ) : (
          <div>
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
        )}
      </div>
    );
  }
}
