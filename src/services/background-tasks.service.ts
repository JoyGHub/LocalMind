import {
  ImageGenBackendType,
  ImageGenEngineStatus,
  ImageGenInstallProgress,
  ImageGenModelDownloadProgress,
  ImageGenModelsResponse,
  ImageGenMoveProgress,
  SearxngInstallProgress,
  SearxngStatus,
  TtsVoice,
  TtsVoiceDownloadProgress,
  UpscalerInstallProgress,
  UpscalerModelDownloadProgress,
  UpscalerModelsResponse,
  UpscalerStatus,
  WhisperDownloadProgress,
  WhisperModelInfo,
  WhisperStatus,
} from '../types/interfaces';
import { Alert } from './alert.service';
import { imageGenService } from './image-gen.service';
import { ollamaService } from './ollama.service';
import { searxngService } from './searxng.service';
import { settingsService, settingsState } from './settings.service';
import { audioRecorderService } from './speech-recognition.service';
import { TtsService } from './tts.service';
import { upscalerService } from './upscaler.service';
import { attachOllamaModelPull, installOllamaModel } from '../components/localmind-models/ollama-models.api';

const LOCAL_SEARXNG_URL = 'http://127.0.0.1:8888';
const FALLBACK_POLL_INTERVAL_MS = 1500;

export type BackgroundTaskDomain = 'image-gen' | 'upscaler' | 'tts' | 'whisper' | 'searxng' | 'ollama' | 'any';

export interface OllamaPullState {
  status: string;
  progress: number;
  source: 'catalog' | 'manual';
}

export interface BackgroundTasksState {
  imageGenInstalling: boolean;
  imageGenInstallProgress: ImageGenInstallProgress | null;
  imageGenMovingStorage: boolean;
  imageGenMoveProgress: ImageGenMoveProgress | null;
  imageGenDownloads: Record<string, ImageGenModelDownloadProgress>;
  imageGenActionError: string;
  imageGenRevision: number;

  upscalerInstalling: boolean;
  upscalerInstallProgress: UpscalerInstallProgress | null;
  upscalerDownloads: Record<string, UpscalerModelDownloadProgress>;
  upscalerActionError: string;
  upscalerRevision: number;

  ttsDownloads: Record<string, TtsVoiceDownloadProgress>;
  ttsRevision: number;

  whisperDownloads: Record<string, WhisperDownloadProgress>;
  whisperRevision: number;

  searxngOperation: 'install' | 'start' | 'stop' | 'restart' | 'uninstall' | null;
  searxngInstallProgress: SearxngInstallProgress | null;
  searxngError: string;
  searxngFailedAction: 'install' | 'start';
  searxngRevision: number;

  ollamaPulls: Record<string, OllamaPullState>;
  ollamaManualPullModel: string | null;
  ollamaManualStatusMessage: string;
  ollamaManualProgress: number;
  ollamaRevision: number;
}

function createInitialState(): BackgroundTasksState {
  return {
    imageGenInstalling: false,
    imageGenInstallProgress: null,
    imageGenMovingStorage: false,
    imageGenMoveProgress: null,
    imageGenDownloads: {},
    imageGenActionError: '',
    imageGenRevision: 0,

    upscalerInstalling: false,
    upscalerInstallProgress: null,
    upscalerDownloads: {},
    upscalerActionError: '',
    upscalerRevision: 0,

    ttsDownloads: {},
    ttsRevision: 0,

    whisperDownloads: {},
    whisperRevision: 0,

    searxngOperation: null,
    searxngInstallProgress: null,
    searxngError: '',
    searxngFailedAction: 'install',
    searxngRevision: 0,

    ollamaPulls: {},
    ollamaManualPullModel: null,
    ollamaManualStatusMessage: '',
    ollamaManualProgress: 0,
    ollamaRevision: 0,
  };
}

const backgroundTasksState: BackgroundTasksState = createInitialState();

function delay(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function getErrorMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

class BackgroundTasksService {
  private inflight = new Map<string, Promise<unknown>>();
  private updateListeners = new Map<BackgroundTaskDomain, Set<() => void>>();
  private completionListeners = new Map<BackgroundTaskDomain, Set<() => void>>();

  private getListenerSet(map: Map<BackgroundTaskDomain, Set<() => void>>, domain: BackgroundTaskDomain): Set<() => void> {
    let set = map.get(domain);
    if (!set) {
      set = new Set();
      map.set(domain, set);
    }
    return set;
  }

  private invokeListeners(set: Set<() => void> | undefined) {
    if (!set || set.size === 0) return;
    for (const listener of Array.from(set)) {
      try {
        listener();
      } catch {
        set.delete(listener);
      }
    }
  }

  private notifyUpdate(domain: Exclude<BackgroundTaskDomain, 'any'>) {
    this.invokeListeners(this.updateListeners.get(domain));
    this.invokeListeners(this.updateListeners.get('any'));
  }

  private notifyCompleted(domain: Exclude<BackgroundTaskDomain, 'any'>) {
    this.invokeListeners(this.completionListeners.get(domain));
    this.invokeListeners(this.completionListeners.get('any'));
    this.notifyUpdate(domain);
  }

  subscribe(domain: BackgroundTaskDomain, listener: () => void): () => void {
    const set = this.getListenerSet(this.updateListeners, domain);
    set.add(listener);
    return () => {
      set.delete(listener);
    };
  }

  onCompleted(domain: BackgroundTaskDomain, listener: () => void): () => void {
    const set = this.getListenerSet(this.completionListeners, domain);
    set.add(listener);
    return () => {
      set.delete(listener);
    };
  }

  onOllamaModelsUpdated(listener: () => void): () => void {
    return this.onCompleted('ollama', listener);
  }

  reset() {
    this.inflight.clear();
    const initial = createInitialState();
    (Object.keys(initial) as Array<keyof BackgroundTasksState>).forEach(key => {
      (backgroundTasksState as unknown as Record<string, unknown>)[key] = initial[key];
    });
    this.invokeListeners(this.updateListeners.get('any'));
    for (const domain of ['image-gen', 'upscaler', 'tts', 'whisper', 'searxng', 'ollama'] as const) {
      this.invokeListeners(this.updateListeners.get(domain));
    }
  }

  hasActiveTasksForTab(tabId: string): boolean {
    switch (tabId) {
      case 'image-gen':
        return (
          backgroundTasksState.imageGenInstalling ||
          backgroundTasksState.imageGenMovingStorage ||
          Object.keys(backgroundTasksState.imageGenDownloads).length > 0
        );
      case 'upscaler':
        return backgroundTasksState.upscalerInstalling || Object.keys(backgroundTasksState.upscalerDownloads).length > 0;
      case 'tts':
        return Object.keys(backgroundTasksState.ttsDownloads).length > 0;
      case 'voice':
        return Object.keys(backgroundTasksState.whisperDownloads).length > 0;
      case 'web-search':
        return backgroundTasksState.searxngOperation === 'install';
      default:
        return false;
    }
  }

  // =========================================================================
  // IMAGE GENERATION
  // =========================================================================

  installImageGenEngine(backend: ImageGenBackendType, targetDrive?: string): Promise<ImageGenEngineStatus> {
    const key = 'image-gen:install';
    const existing = this.inflight.get(key) as Promise<ImageGenEngineStatus> | undefined;
    if (existing) return existing;

    backgroundTasksState.imageGenActionError = '';
    backgroundTasksState.imageGenInstalling = true;
    backgroundTasksState.imageGenInstallProgress = {
      status: 'installing',
      stage: 'fetching_release',
      percent: 0,
      message: 'Preparing stable-diffusion.cpp installation...',
      error: null,
    };
    this.notifyUpdate('image-gen');

    const task = (async () => {
      try {
        const status = await imageGenService.installEngine(
          backend,
          progress => {
            backgroundTasksState.imageGenInstallProgress = progress;
            this.notifyUpdate('image-gen');
          },
          targetDrive,
        );
        backgroundTasksState.imageGenInstallProgress = null;
        Alert.success('stable-diffusion.cpp installation completed.');
        return status;
      } catch (error) {
        const message = getErrorMessage(error, 'Engine installation failed.');
        backgroundTasksState.imageGenActionError = message;
        backgroundTasksState.imageGenInstallProgress = {
          status: 'error',
          stage: 'error',
          percent: 0,
          message,
          error: message,
        };
        throw error;
      } finally {
        backgroundTasksState.imageGenInstalling = false;
        this.inflight.delete(key);
        backgroundTasksState.imageGenRevision++;
        this.notifyCompleted('image-gen');
      }
    })();

    this.inflight.set(key, task);
    return task;
  }

  private attachImageGenInstall(initial: ImageGenInstallProgress): void {
    const key = 'image-gen:install';
    if (this.inflight.has(key)) return;

    backgroundTasksState.imageGenInstalling = true;
    backgroundTasksState.imageGenInstallProgress = initial;
    this.notifyUpdate('image-gen');

    const task = (async () => {
      try {
        let attached = false;
        if (typeof imageGenService.attachInstallStream === 'function') {
          const result = await imageGenService.attachInstallStream(progress => {
            backgroundTasksState.imageGenInstallProgress = progress;
            this.notifyUpdate('image-gen');
          });
          attached = result.attached;
        }
        if (!attached) {
          await this.pollUntilDone(async () => {
            const status = await imageGenService.getStatus();
            if (status.installState?.status === 'installing') {
              backgroundTasksState.imageGenInstallProgress = status.installState;
              this.notifyUpdate('image-gen');
              return false;
            }
            if (status.installState?.status === 'error') {
              throw new Error(status.installState.error || status.installState.message || 'Engine installation failed.');
            }
            return true;
          });
        }
        backgroundTasksState.imageGenInstallProgress = null;
        Alert.success('stable-diffusion.cpp installation completed.');
      } catch (error) {
        const message = getErrorMessage(error, 'Engine installation failed.');
        backgroundTasksState.imageGenActionError = message;
        backgroundTasksState.imageGenInstallProgress = {
          status: 'error',
          stage: 'error',
          percent: 0,
          message,
          error: message,
        };
        Alert.error(message);
      } finally {
        backgroundTasksState.imageGenInstalling = false;
        this.inflight.delete(key);
        backgroundTasksState.imageGenRevision++;
        this.notifyCompleted('image-gen');
      }
    })();

    this.inflight.set(key, task);
  }

  moveImageGenStorage(targetDrive: string, totalBytesHint = 0): Promise<ImageGenEngineStatus> {
    const key = 'image-gen:move';
    const existing = this.inflight.get(key) as Promise<ImageGenEngineStatus> | undefined;
    if (existing) return existing;

    backgroundTasksState.imageGenActionError = '';
    backgroundTasksState.imageGenMovingStorage = true;
    backgroundTasksState.imageGenMoveProgress = {
      status: 'moving',
      stage: 'preparing',
      percent: 0,
      currentItem: '',
      copiedBytes: 0,
      totalBytes: totalBytesHint,
      message: `Preparing to move files to ${targetDrive}...`,
      error: null,
    };
    this.notifyUpdate('image-gen');

    const task = (async () => {
      try {
        const status = await imageGenService.moveStorage(targetDrive, progress => {
          backgroundTasksState.imageGenMoveProgress = progress;
          this.notifyUpdate('image-gen');
        });
        const finalDrive = status.storage?.selectedDrive || targetDrive;
        Alert.success(`Moved image generation files to ${finalDrive}`);
        return status;
      } catch (error) {
        const message = getErrorMessage(error, 'Failed to move image generation files.');
        backgroundTasksState.imageGenActionError = message;
        Alert.error(message);
        throw error;
      } finally {
        backgroundTasksState.imageGenMovingStorage = false;
        backgroundTasksState.imageGenMoveProgress = null;
        this.inflight.delete(key);
        backgroundTasksState.imageGenRevision++;
        this.notifyCompleted('image-gen');
      }
    })();

    this.inflight.set(key, task);
    return task;
  }

  private attachImageGenMove(initial: ImageGenMoveProgress): void {
    const key = 'image-gen:move';
    if (this.inflight.has(key)) return;

    backgroundTasksState.imageGenMovingStorage = true;
    backgroundTasksState.imageGenMoveProgress = initial;
    this.notifyUpdate('image-gen');

    const task = (async () => {
      try {
        let attached = false;
        if (typeof imageGenService.attachMoveStorageStream === 'function') {
          const result = await imageGenService.attachMoveStorageStream(progress => {
            backgroundTasksState.imageGenMoveProgress = progress;
            this.notifyUpdate('image-gen');
          });
          attached = result.attached;
        }
        if (!attached) {
          await this.pollUntilDone(async () => {
            const status = await imageGenService.getStatus();
            if (status.moveState?.status === 'moving') {
              backgroundTasksState.imageGenMoveProgress = status.moveState;
              this.notifyUpdate('image-gen');
              return false;
            }
            return true;
          });
        }
        Alert.success('Moved image generation files.');
      } catch (error) {
        const message = getErrorMessage(error, 'Failed to move image generation files.');
        backgroundTasksState.imageGenActionError = message;
        Alert.error(message);
      } finally {
        backgroundTasksState.imageGenMovingStorage = false;
        backgroundTasksState.imageGenMoveProgress = null;
        this.inflight.delete(key);
        backgroundTasksState.imageGenRevision++;
        this.notifyCompleted('image-gen');
      }
    })();

    this.inflight.set(key, task);
  }

  downloadImageGenModel(model: { id: string; name: string }): Promise<void> {
    const key = `image-gen:model:${model.id}`;
    const existing = this.inflight.get(key) as Promise<void> | undefined;
    if (existing) return existing;

    backgroundTasksState.imageGenActionError = '';
    backgroundTasksState.imageGenDownloads = {
      ...backgroundTasksState.imageGenDownloads,
      [model.id]: {
        modelId: model.id,
        stage: 'downloading',
        fileIndex: 1,
        totalFiles: 1,
        fileName: '',
        percent: 0,
        downloadedBytes: 0,
        totalBytes: 0,
        message: `Starting download for ${model.name}...`,
      },
    };
    this.notifyUpdate('image-gen');

    const task = (async () => {
      try {
        await imageGenService.downloadModel(model.id, progress => {
          backgroundTasksState.imageGenDownloads = {
            ...backgroundTasksState.imageGenDownloads,
            [model.id]: progress,
          };
          this.notifyUpdate('image-gen');
        });
        const finalProgress = backgroundTasksState.imageGenDownloads[model.id];
        if (finalProgress?.stage === 'error') {
          const errMsg = finalProgress.error || finalProgress.message || `Failed to download ${model.name}.`;
          backgroundTasksState.imageGenActionError = errMsg;
          Alert.error(errMsg);
          return;
        }
        if (settingsState.defaultImageModel === '') {
          settingsService.updateSetting('defaultImageModel', model.id);
        }
        Alert.success(`${model.name} downloaded successfully.`);
      } catch (error) {
        const message = getErrorMessage(error, `Failed to download ${model.name}.`);
        backgroundTasksState.imageGenActionError = message;
        Alert.error(message);
      } finally {
        const next = { ...backgroundTasksState.imageGenDownloads };
        delete next[model.id];
        backgroundTasksState.imageGenDownloads = next;
        this.inflight.delete(key);
        backgroundTasksState.imageGenRevision++;
        this.notifyCompleted('image-gen');
      }
    })();

    this.inflight.set(key, task);
    return task;
  }

  private attachImageGenModelDownload(modelId: string, modelName: string, initial: ImageGenModelDownloadProgress): void {
    const key = `image-gen:model:${modelId}`;
    if (this.inflight.has(key)) return;

    backgroundTasksState.imageGenDownloads = {
      ...backgroundTasksState.imageGenDownloads,
      [modelId]: initial,
    };
    this.notifyUpdate('image-gen');

    const task = (async () => {
      try {
        let attached = false;
        if (typeof imageGenService.attachModelDownloadStream === 'function') {
          attached = await imageGenService.attachModelDownloadStream(modelId, progress => {
            backgroundTasksState.imageGenDownloads = {
              ...backgroundTasksState.imageGenDownloads,
              [modelId]: progress,
            };
            this.notifyUpdate('image-gen');
          });
        }
        if (!attached) {
          await this.pollUntilDone(async () => {
            const resp = await imageGenService.getModels();
            const active = resp.activeDownloads?.[modelId];
            if (active && active.stage === 'downloading') {
              backgroundTasksState.imageGenDownloads = {
                ...backgroundTasksState.imageGenDownloads,
                [modelId]: active,
              };
              this.notifyUpdate('image-gen');
              return false;
            }
            return true;
          });
        }
        const finalProgress = backgroundTasksState.imageGenDownloads[modelId];
        if (finalProgress?.stage === 'error') {
          const errMsg = finalProgress.error || finalProgress.message || `Failed to download ${modelName}.`;
          backgroundTasksState.imageGenActionError = errMsg;
          Alert.error(errMsg);
          return;
        }
        if (settingsState.defaultImageModel === '') {
          settingsService.updateSetting('defaultImageModel', modelId);
        }
        Alert.success(`${modelName} downloaded successfully.`);
      } catch (error) {
        const message = getErrorMessage(error, `Failed to download ${modelName}.`);
        backgroundTasksState.imageGenActionError = message;
        Alert.error(message);
      } finally {
        const next = { ...backgroundTasksState.imageGenDownloads };
        delete next[modelId];
        backgroundTasksState.imageGenDownloads = next;
        this.inflight.delete(key);
        backgroundTasksState.imageGenRevision++;
        this.notifyCompleted('image-gen');
      }
    })();

    this.inflight.set(key, task);
  }

  reconcileImageGen(status?: ImageGenEngineStatus, modelsResponse?: ImageGenModelsResponse): void {
    if (status?.installState?.status === 'installing') {
      this.attachImageGenInstall(status.installState);
    }
    if (status?.moveState?.status === 'moving') {
      this.attachImageGenMove(status.moveState);
    }
    const mergedActive: Record<string, ImageGenModelDownloadProgress> = {
      ...(status?.activeDownloads || {}),
      ...(modelsResponse?.activeDownloads || {}),
    };
    const modelNames = new Map((modelsResponse?.models || []).map(m => [m.id, m.name]));
    for (const [modelId, progress] of Object.entries(mergedActive)) {
      if (progress && progress.stage === 'downloading') {
        this.attachImageGenModelDownload(modelId, modelNames.get(modelId) || modelId, progress);
      }
    }
  }

  // =========================================================================
  // IMAGE UPSCALER
  // =========================================================================

  installUpscalerEngine(): Promise<UpscalerStatus> {
    const key = 'upscaler:install';
    const existing = this.inflight.get(key) as Promise<UpscalerStatus> | undefined;
    if (existing) return existing;

    backgroundTasksState.upscalerActionError = '';
    backgroundTasksState.upscalerInstalling = true;
    backgroundTasksState.upscalerInstallProgress = {
      status: 'installing',
      stage: 'fetching_release',
      percent: 0,
      message: 'Preparing upscayl-ncnn installation...',
      error: null,
    };
    this.notifyUpdate('upscaler');

    const task = (async () => {
      try {
        const status = await upscalerService.installEngine(progress => {
          backgroundTasksState.upscalerInstallProgress = progress;
          this.notifyUpdate('upscaler');
        });
        backgroundTasksState.upscalerInstallProgress = null;
        Alert.success('upscayl-ncnn installation completed.');
        return status;
      } catch (error) {
        const message = getErrorMessage(error, 'upscayl-ncnn installation failed.');
        backgroundTasksState.upscalerActionError = message;
        backgroundTasksState.upscalerInstallProgress = {
          status: 'error',
          stage: 'error',
          percent: 0,
          message,
          error: message,
        };
        Alert.error(message);
        throw error;
      } finally {
        backgroundTasksState.upscalerInstalling = false;
        this.inflight.delete(key);
        backgroundTasksState.upscalerRevision++;
        this.notifyCompleted('upscaler');
      }
    })();

    this.inflight.set(key, task);
    return task;
  }

  private attachUpscalerInstall(initial: UpscalerInstallProgress): void {
    const key = 'upscaler:install';
    if (this.inflight.has(key)) return;

    backgroundTasksState.upscalerInstalling = true;
    backgroundTasksState.upscalerInstallProgress = initial;
    this.notifyUpdate('upscaler');

    const task = (async () => {
      try {
        let attached = false;
        if (typeof upscalerService.attachInstallStream === 'function') {
          const result = await upscalerService.attachInstallStream(progress => {
            backgroundTasksState.upscalerInstallProgress = progress;
            this.notifyUpdate('upscaler');
          });
          attached = result.attached;
        }
        if (!attached) {
          await this.pollUntilDone(async () => {
            const status = await upscalerService.getStatus();
            if (status.installState?.status === 'installing') {
              backgroundTasksState.upscalerInstallProgress = status.installState;
              this.notifyUpdate('upscaler');
              return false;
            }
            if (status.installState?.status === 'error') {
              throw new Error(status.installState.error || status.installState.message || 'upscayl-ncnn installation failed.');
            }
            return true;
          });
        }
        backgroundTasksState.upscalerInstallProgress = null;
        Alert.success('upscayl-ncnn installation completed.');
      } catch (error) {
        const message = getErrorMessage(error, 'upscayl-ncnn installation failed.');
        backgroundTasksState.upscalerActionError = message;
        backgroundTasksState.upscalerInstallProgress = {
          status: 'error',
          stage: 'error',
          percent: 0,
          message,
          error: message,
        };
        Alert.error(message);
      } finally {
        backgroundTasksState.upscalerInstalling = false;
        this.inflight.delete(key);
        backgroundTasksState.upscalerRevision++;
        this.notifyCompleted('upscaler');
      }
    })();

    this.inflight.set(key, task);
  }

  downloadUpscalerModel(model: { id: string; name: string }): Promise<void> {
    const key = `upscaler:model:${model.id}`;
    const existing = this.inflight.get(key) as Promise<void> | undefined;
    if (existing) return existing;

    backgroundTasksState.upscalerActionError = '';
    backgroundTasksState.upscalerDownloads = {
      ...backgroundTasksState.upscalerDownloads,
      [model.id]: {
        modelId: model.id,
        stage: 'downloading',
        fileIndex: 1,
        totalFiles: 2,
        fileName: '',
        percent: 0,
        downloadedBytes: 0,
        totalBytes: 0,
        message: `Starting download for ${model.name}...`,
      },
    };
    this.notifyUpdate('upscaler');

    const task = (async () => {
      try {
        await upscalerService.downloadModel(model.id, progress => {
          backgroundTasksState.upscalerDownloads = {
            ...backgroundTasksState.upscalerDownloads,
            [model.id]: progress,
          };
          this.notifyUpdate('upscaler');
        });
        Alert.success(`${model.name} downloaded successfully.`);
      } catch (error) {
        const message = getErrorMessage(error, `Failed to download ${model.name}.`);
        backgroundTasksState.upscalerActionError = message;
        Alert.error(message);
      } finally {
        const next = { ...backgroundTasksState.upscalerDownloads };
        delete next[model.id];
        backgroundTasksState.upscalerDownloads = next;
        this.inflight.delete(key);
        backgroundTasksState.upscalerRevision++;
        this.notifyCompleted('upscaler');
      }
    })();

    this.inflight.set(key, task);
    return task;
  }

  private attachUpscalerModelDownload(modelId: string, modelName: string, initial: UpscalerModelDownloadProgress): void {
    const key = `upscaler:model:${modelId}`;
    if (this.inflight.has(key)) return;

    backgroundTasksState.upscalerDownloads = {
      ...backgroundTasksState.upscalerDownloads,
      [modelId]: initial,
    };
    this.notifyUpdate('upscaler');

    const task = (async () => {
      try {
        let attached = false;
        if (typeof upscalerService.attachModelDownloadStream === 'function') {
          attached = await upscalerService.attachModelDownloadStream(modelId, progress => {
            backgroundTasksState.upscalerDownloads = {
              ...backgroundTasksState.upscalerDownloads,
              [modelId]: progress,
            };
            this.notifyUpdate('upscaler');
          });
        }
        if (!attached) {
          await this.pollUntilDone(async () => {
            const resp = await upscalerService.getModels();
            const active = resp.activeDownloads?.[modelId];
            if (active && active.stage === 'downloading') {
              backgroundTasksState.upscalerDownloads = {
                ...backgroundTasksState.upscalerDownloads,
                [modelId]: active,
              };
              this.notifyUpdate('upscaler');
              return false;
            }
            return true;
          });
        }
        Alert.success(`${modelName} downloaded successfully.`);
      } catch (error) {
        const message = getErrorMessage(error, `Failed to download ${modelName}.`);
        backgroundTasksState.upscalerActionError = message;
        Alert.error(message);
      } finally {
        const next = { ...backgroundTasksState.upscalerDownloads };
        delete next[modelId];
        backgroundTasksState.upscalerDownloads = next;
        this.inflight.delete(key);
        backgroundTasksState.upscalerRevision++;
        this.notifyCompleted('upscaler');
      }
    })();

    this.inflight.set(key, task);
  }

  reconcileUpscaler(status?: UpscalerStatus, modelsResponse?: UpscalerModelsResponse): void {
    if (status?.installState?.status === 'installing') {
      this.attachUpscalerInstall(status.installState);
    }
    const mergedActive: Record<string, UpscalerModelDownloadProgress> = {
      ...(status?.activeDownloads || {}),
      ...(modelsResponse?.activeDownloads || {}),
    };
    const modelNames = new Map((modelsResponse?.models || []).map(m => [m.id, m.name]));
    for (const [modelId, progress] of Object.entries(mergedActive)) {
      if (progress && progress.stage === 'downloading') {
        this.attachUpscalerModelDownload(modelId, modelNames.get(modelId) || modelId, progress);
      }
    }
  }

  // =========================================================================
  // TEXT TO SPEECH (PIPER VOICES)
  // =========================================================================

  downloadTtsVoice(voice: { id: string; name: string }): Promise<void> {
    const key = `tts:voice:${voice.id}`;
    const existing = this.inflight.get(key) as Promise<void> | undefined;
    if (existing) return existing;

    backgroundTasksState.ttsDownloads = {
      ...backgroundTasksState.ttsDownloads,
      [voice.id]: {
        voiceId: voice.id,
        stage: 'downloading',
        fileIndex: 1,
        totalFiles: 2,
        fileName: `${voice.id}.onnx`,
        percent: 0,
        downloadedBytes: 0,
        totalBytes: 0,
        message: `Starting download for ${voice.name}…`,
      },
    };
    this.notifyUpdate('tts');

    const task = (async () => {
      try {
        await TtsService.downloadVoice(voice.id, progress => {
          backgroundTasksState.ttsDownloads = {
            ...backgroundTasksState.ttsDownloads,
            [voice.id]: progress,
          };
          this.notifyUpdate('tts');
        });
        const finalProgress = backgroundTasksState.ttsDownloads[voice.id];
        if (finalProgress?.stage === 'error') {
          Alert.error(finalProgress.error || finalProgress.message || `Failed to install ${voice.name}.`);
          return;
        }
        Alert.success(`${voice.name} installed successfully.`);
      } catch (error) {
        Alert.error(getErrorMessage(error, `Failed to install ${voice.name}.`));
      } finally {
        const next = { ...backgroundTasksState.ttsDownloads };
        delete next[voice.id];
        backgroundTasksState.ttsDownloads = next;
        this.inflight.delete(key);
        backgroundTasksState.ttsRevision++;
        this.notifyCompleted('tts');
      }
    })();

    this.inflight.set(key, task);
    return task;
  }

  private attachTtsVoiceDownload(voiceId: string, voiceName: string, initial: TtsVoiceDownloadProgress): void {
    const key = `tts:voice:${voiceId}`;
    if (this.inflight.has(key)) return;

    backgroundTasksState.ttsDownloads = {
      ...backgroundTasksState.ttsDownloads,
      [voiceId]: initial,
    };
    this.notifyUpdate('tts');

    const task = (async () => {
      try {
        let attached = false;
        if (typeof TtsService.attachVoiceDownloadStream === 'function') {
          attached = await TtsService.attachVoiceDownloadStream(voiceId, progress => {
            backgroundTasksState.ttsDownloads = {
              ...backgroundTasksState.ttsDownloads,
              [voiceId]: progress,
            };
            this.notifyUpdate('tts');
          });
        }
        if (!attached) {
          await this.pollUntilDone(async () => {
            const resp = await TtsService.getVoices();
            const active = resp.activeDownloads?.[voiceId];
            if (active && active.stage === 'downloading') {
              backgroundTasksState.ttsDownloads = {
                ...backgroundTasksState.ttsDownloads,
                [voiceId]: active,
              };
              this.notifyUpdate('tts');
              return false;
            }
            return true;
          });
        }
        Alert.success(`${voiceName} installed successfully.`);
      } catch (error) {
        Alert.error(getErrorMessage(error, `Failed to install ${voiceName}.`));
      } finally {
        const next = { ...backgroundTasksState.ttsDownloads };
        delete next[voiceId];
        backgroundTasksState.ttsDownloads = next;
        this.inflight.delete(key);
        backgroundTasksState.ttsRevision++;
        this.notifyCompleted('tts');
      }
    })();

    this.inflight.set(key, task);
  }

  reconcileTts(activeDownloads?: Record<string, TtsVoiceDownloadProgress>, voices?: TtsVoice[]): void {
    if (!activeDownloads) return;
    const voiceNames = new Map((voices || []).map(v => [v.id, v.name]));
    for (const [voiceId, progress] of Object.entries(activeDownloads)) {
      if (progress && progress.stage === 'downloading') {
        this.attachTtsVoiceDownload(voiceId, voiceNames.get(voiceId) || voiceId, progress);
      }
    }
  }

  // =========================================================================
  // VOICE & DICTATION (WHISPER)
  // =========================================================================

  downloadWhisperModel(modelId: string, options?: { autoSelectIfNoneInstalled?: boolean }): Promise<WhisperStatus> {
    const key = `whisper:model:${modelId}`;
    const existing = this.inflight.get(key) as Promise<WhisperStatus> | undefined;
    if (existing) return existing;

    backgroundTasksState.whisperDownloads = {
      ...backgroundTasksState.whisperDownloads,
      [modelId]: {
        modelId,
        stage: 'downloading',
        message: `Downloading ${modelId}...`,
      },
    };
    this.notifyUpdate('whisper');

    const task = (async () => {
      try {
        const status = await audioRecorderService.downloadModel(modelId);
        if (options?.autoSelectIfNoneInstalled) {
          settingsService.updateSetting('transcriptionModel', modelId);
        }
        Alert.success(`Downloaded "${modelId}".`);
        return status;
      } catch (error) {
        Alert.error(getErrorMessage(error, `Failed to download "${modelId}".`));
        throw error;
      } finally {
        const next = { ...backgroundTasksState.whisperDownloads };
        delete next[modelId];
        backgroundTasksState.whisperDownloads = next;
        this.inflight.delete(key);
        backgroundTasksState.whisperRevision++;
        this.notifyCompleted('whisper');
      }
    })();

    this.inflight.set(key, task);
    return task;
  }

  private attachWhisperDownload(modelId: string, initial: WhisperDownloadProgress, autoSelectIfNoneInstalled = false): void {
    const key = `whisper:model:${modelId}`;
    if (this.inflight.has(key)) return;

    backgroundTasksState.whisperDownloads = {
      ...backgroundTasksState.whisperDownloads,
      [modelId]: initial,
    };
    this.notifyUpdate('whisper');

    const task = (async () => {
      try {
        let attached = false;
        if (typeof audioRecorderService.attachModelDownloadStream === 'function') {
          attached = await audioRecorderService.attachModelDownloadStream(modelId, progress => {
            backgroundTasksState.whisperDownloads = {
              ...backgroundTasksState.whisperDownloads,
              [modelId]: progress,
            };
            this.notifyUpdate('whisper');
          });
        }
        if (!attached) {
          await this.pollUntilDone(async () => {
            const status = await audioRecorderService.getStatus();
            const active = status.activeDownloads?.[modelId];
            if (active && active.stage === 'downloading') {
              backgroundTasksState.whisperDownloads = {
                ...backgroundTasksState.whisperDownloads,
                [modelId]: active,
              };
              this.notifyUpdate('whisper');
              return false;
            }
            return true;
          });
        }
        if (autoSelectIfNoneInstalled) {
          settingsService.updateSetting('transcriptionModel', modelId);
        }
        Alert.success(`Downloaded "${modelId}".`);
      } catch (error) {
        Alert.error(getErrorMessage(error, `Failed to download "${modelId}".`));
      } finally {
        const next = { ...backgroundTasksState.whisperDownloads };
        delete next[modelId];
        backgroundTasksState.whisperDownloads = next;
        this.inflight.delete(key);
        backgroundTasksState.whisperRevision++;
        this.notifyCompleted('whisper');
      }
    })();

    this.inflight.set(key, task);
  }

  reconcileWhisper(status?: WhisperStatus, models?: WhisperModelInfo[]): void {
    const hasInstalled = Boolean(models?.some(m => m.installed));
    const activeMap: Record<string, WhisperDownloadProgress> = { ...(status?.activeDownloads || {}) };
    for (const model of models || []) {
      if (model.downloading && !activeMap[model.id]) {
        activeMap[model.id] = {
          modelId: model.id,
          stage: 'downloading',
          message: `Downloading ${model.id}...`,
        };
      }
    }
    for (const [modelId, progress] of Object.entries(activeMap)) {
      if (progress && progress.stage === 'downloading') {
        this.attachWhisperDownload(modelId, progress, !hasInstalled);
      }
    }
  }

  // =========================================================================
  // WEB SEARCH (LOCAL SEARXNG)
  // =========================================================================

  installSearxng(): Promise<SearxngStatus> {
    const key = 'searxng:install';
    const existing = this.inflight.get(key) as Promise<SearxngStatus> | undefined;
    if (existing) return existing;

    backgroundTasksState.searxngOperation = 'install';
    backgroundTasksState.searxngFailedAction = 'install';
    backgroundTasksState.searxngError = '';
    backgroundTasksState.searxngInstallProgress = {
      status: 'installing',
      stage: 'cloning',
      percent: 0,
      message: 'Preparing the SearXNG repository...',
    };
    this.notifyUpdate('searxng');

    const task = (async () => {
      try {
        const status = await searxngService.install(progress => {
          backgroundTasksState.searxngInstallProgress = progress;
          this.notifyUpdate('searxng');
        });
        settingsService.updateSetting('webSearchSearxngEndpoint', LOCAL_SEARXNG_URL);
        backgroundTasksState.searxngInstallProgress = null;
        Alert.success('Local SearXNG is installed and running.');
        return status;
      } catch (error) {
        const message = getErrorMessage(error, 'SearXNG installation failed.');
        backgroundTasksState.searxngError = message;
        backgroundTasksState.searxngInstallProgress = {
          status: 'error',
          stage: 'error',
          percent: 100,
          message,
          error: message,
        };
        Alert.error(`SearXNG installation failed: ${message}`);
        throw error;
      } finally {
        backgroundTasksState.searxngOperation = null;
        this.inflight.delete(key);
        backgroundTasksState.searxngRevision++;
        this.notifyCompleted('searxng');
      }
    })();

    this.inflight.set(key, task);
    return task;
  }

  private attachSearxngInstall(initial: SearxngInstallProgress): void {
    const key = 'searxng:install';
    if (this.inflight.has(key)) return;

    backgroundTasksState.searxngOperation = 'install';
    backgroundTasksState.searxngFailedAction = 'install';
    backgroundTasksState.searxngError = '';
    backgroundTasksState.searxngInstallProgress = initial;
    this.notifyUpdate('searxng');

    const task = (async () => {
      try {
        let attached = false;
        if (typeof searxngService.attachInstallStream === 'function') {
          const result = await searxngService.attachInstallStream(progress => {
            backgroundTasksState.searxngInstallProgress = progress;
            this.notifyUpdate('searxng');
          });
          attached = result.attached;
        }
        if (!attached) {
          await this.pollUntilDone(async () => {
            const status = await searxngService.getStatus();
            if (status.installState?.status === 'installing') {
              backgroundTasksState.searxngInstallProgress = status.installState;
              this.notifyUpdate('searxng');
              return false;
            }
            if (status.installState?.status === 'error') {
              throw new Error(status.installState.error || status.installState.message || 'SearXNG installation failed.');
            }
            return true;
          });
        }
        settingsService.updateSetting('webSearchSearxngEndpoint', LOCAL_SEARXNG_URL);
        backgroundTasksState.searxngInstallProgress = null;
        Alert.success('Local SearXNG is installed and running.');
      } catch (error) {
        const message = getErrorMessage(error, 'SearXNG installation failed.');
        backgroundTasksState.searxngError = message;
        backgroundTasksState.searxngInstallProgress = {
          status: 'error',
          stage: 'error',
          percent: 100,
          message,
          error: message,
        };
        Alert.error(`SearXNG installation failed: ${message}`);
      } finally {
        backgroundTasksState.searxngOperation = null;
        this.inflight.delete(key);
        backgroundTasksState.searxngRevision++;
        this.notifyCompleted('searxng');
      }
    })();

    this.inflight.set(key, task);
  }

  reconcileSearxng(status?: SearxngStatus): void {
    if (status?.installState?.status === 'installing') {
      this.attachSearxngInstall(status.installState);
    }
  }

  // =========================================================================
  // OLLAMA MODEL PULLS (MODELS MODAL & CATALOG)
  // =========================================================================

  pullOllamaModel(modelName: string, source: 'catalog' | 'manual' = 'catalog'): Promise<void> {
    const cleaned = modelName.trim();
    if (!cleaned) {
      return Promise.resolve();
    }

    const key = `ollama:pull:${cleaned}`;
    const existing = this.inflight.get(key) as Promise<void> | undefined;
    if (existing) {
      if (source === 'manual') {
        backgroundTasksState.ollamaManualPullModel = cleaned;
        this.notifyUpdate('ollama');
      }
      return existing;
    }

    backgroundTasksState.ollamaPulls = {
      ...backgroundTasksState.ollamaPulls,
      [cleaned]: {
        status: 'Starting download...',
        progress: 0,
        source,
      },
    };
    if (source === 'manual') {
      backgroundTasksState.ollamaManualPullModel = cleaned;
      backgroundTasksState.ollamaManualProgress = 0;
      backgroundTasksState.ollamaManualStatusMessage = 'Starting download...';
    }
    this.notifyUpdate('ollama');

    const task = (async () => {
      let succeeded = false;
      try {
        await installOllamaModel(cleaned, update => {
          const current = backgroundTasksState.ollamaPulls[cleaned];
          backgroundTasksState.ollamaPulls = {
            ...backgroundTasksState.ollamaPulls,
            [cleaned]: {
              status: update.status,
              progress: update.progress,
              source: current?.source || source,
            },
          };
          if (backgroundTasksState.ollamaManualPullModel === cleaned) {
            backgroundTasksState.ollamaManualStatusMessage = update.status;
            backgroundTasksState.ollamaManualProgress = update.progress;
          }
          this.notifyUpdate('ollama');
        });
        succeeded = true;
        Alert.success(`Model ${cleaned} has been successfully installed.`);
        backgroundTasksState.ollamaRevision++;
      } catch (error) {
        const message = getErrorMessage(error, String(error));
        Alert.error(`Failed to install model: ${message}`);
        if (backgroundTasksState.ollamaManualPullModel === cleaned) {
          backgroundTasksState.ollamaManualStatusMessage = 'Installation failed.';
        }
      } finally {
        const nextPulls = { ...backgroundTasksState.ollamaPulls };
        delete nextPulls[cleaned];
        backgroundTasksState.ollamaPulls = nextPulls;
        if (backgroundTasksState.ollamaManualPullModel === cleaned) {
          backgroundTasksState.ollamaManualPullModel = null;
        }
        this.inflight.delete(key);
        if (succeeded) {
          this.notifyCompleted('ollama');
        } else {
          this.notifyUpdate('ollama');
        }
      }
    })();

    this.inflight.set(key, task);
    return task;
  }

  private attachOllamaPull(modelName: string, initial: { status: string; progress: number }): void {
    const cleaned = modelName.trim();
    if (!cleaned) return;
    const key = `ollama:pull:${cleaned}`;
    if (this.inflight.has(key)) return;

    backgroundTasksState.ollamaPulls = {
      ...backgroundTasksState.ollamaPulls,
      [cleaned]: {
        status: initial.status || 'Downloading...',
        progress: Number.isFinite(initial.progress) ? initial.progress : 0,
        source: 'catalog',
      },
    };
    this.notifyUpdate('ollama');

    const task = (async () => {
      let succeeded = false;
      try {
        let attached = false;
        if (typeof attachOllamaModelPull === 'function') {
          attached = await attachOllamaModelPull(cleaned, update => {
            const current = backgroundTasksState.ollamaPulls[cleaned];
            backgroundTasksState.ollamaPulls = {
              ...backgroundTasksState.ollamaPulls,
              [cleaned]: {
                status: update.status,
                progress: update.progress,
                source: current?.source || 'catalog',
              },
            };
            this.notifyUpdate('ollama');
          });
        }
        if (!attached) {
          await this.pollUntilDone(async () => {
            const active = typeof ollamaService.getActivePulls === 'function' ? await ollamaService.getActivePulls() : {};
            const entry = active[cleaned];
            if (entry) {
              backgroundTasksState.ollamaPulls = {
                ...backgroundTasksState.ollamaPulls,
                [cleaned]: {
                  status: entry.status || 'Downloading...',
                  progress: typeof entry.progress === 'number' ? entry.progress : 0,
                  source: backgroundTasksState.ollamaPulls[cleaned]?.source || 'catalog',
                },
              };
              this.notifyUpdate('ollama');
              return false;
            }
            return true;
          });
        }
        succeeded = true;
        Alert.success(`Model ${cleaned} has been successfully installed.`);
        backgroundTasksState.ollamaRevision++;
      } catch (error) {
        Alert.error(`Failed to install model: ${getErrorMessage(error, String(error))}`);
      } finally {
        const nextPulls = { ...backgroundTasksState.ollamaPulls };
        delete nextPulls[cleaned];
        backgroundTasksState.ollamaPulls = nextPulls;
        this.inflight.delete(key);
        if (succeeded) {
          this.notifyCompleted('ollama');
        } else {
          this.notifyUpdate('ollama');
        }
      }
    })();

    this.inflight.set(key, task);
  }

  async reconcileOllamaPulls(): Promise<void> {
    if (typeof ollamaService.getActivePulls !== 'function') return;
    const activePulls = await ollamaService.getActivePulls();
    for (const [modelName, info] of Object.entries(activePulls || {})) {
      if (info && !info.error) {
        this.attachOllamaPull(modelName, {
          status: info.status || 'Downloading...',
          progress: typeof info.progress === 'number' ? info.progress : 0,
        });
      }
    }
  }

  // =========================================================================
  // POLLING FALLBACK HELPER
  // =========================================================================

  private async pollUntilDone(checkDone: () => Promise<boolean>): Promise<void> {
    while (true) {
      await delay(FALLBACK_POLL_INTERVAL_MS);
      const done = await checkDone();
      if (done) return;
    }
  }
}

export { backgroundTasksState };
export const backgroundTasksService = new BackgroundTasksService();
