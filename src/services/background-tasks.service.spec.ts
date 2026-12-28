import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { newSpecPage } from '@stencil/core/testing';

jest.mock('./settings.service', () => {
  const state = {
    imageGenEnabled: true,
    unloadLlmBeforeImageGen: false,
    imageGenBackend: 'auto',
    defaultImageModel: '',
    upscalerEnabled: true,
    autoInstallUpscaler: true,
    defaultUpscaleScale: 2,
    upscalerOutputFormat: 'png',
    upscalerTileSize: 128,
    upscalerGpuId: 'auto',
    defaultUpscalerModel: 'realesrgan-x4plus',
    defaultTtsVoice: 'en_US-hfc_female-medium',
    transcriptionModel: 'small',
    transcriptionLanguage: 'auto',
    transcriptionDevice: 'auto',
    transcriptionComputeType: 'auto',
    keepWhisperLoaded: true,
    webSearchProvider: 'searxng',
    webSearchApiKeys: { tavily: '', brave: '', serper: '', searxng: '', duckduckgo: '' },
    webSearchSearxngEndpoint: 'http://localhost:8080',
    ollamaCloudApiKey: '',
  };
  return {
    settingsState: state,
    settingsService: {
      updateSetting: jest.fn((key: string, value: unknown) => {
        (state as Record<string, unknown>)[key] = value;
      }),
      discardUnsavedChanges: jest.fn(),
    },
  };
});

jest.mock('./alert.service', () => ({
  Alert: {
    success: jest.fn(),
    error: jest.fn(),
    notify: jest.fn(),
  },
}));

import { Alert } from './alert.service';
import { backgroundTasksService, backgroundTasksState } from './background-tasks.service';
import { imageGenService } from './image-gen.service';
import { ollamaService } from './ollama.service';
import { searxngService } from './searxng.service';
import { audioRecorderService } from './speech-recognition.service';
import { TtsService } from './tts.service';
import { upscalerService } from './upscaler.service';
import * as ollamaModelsApi from '../components/localmind-models/ollama-models.api';
import { LocalMindSettingsImageGen } from '../components/localmind-settings/localmind-settings-image-gen/localmind-settings-image-gen';
import { LocalMindSettingsUpscaler } from '../components/localmind-settings/localmind-settings-upscaler/localmind-settings-upscaler';
import { LocalMindSettingsTts } from '../components/localmind-settings/localmind-settings-tts/localmind-settings-tts';
import { LocalMindSettingsVoice } from '../components/localmind-settings/localmind-settings-voice/localmind-settings-voice';
import { LocalMindSettingsWebSearchProvider } from '../components/localmind-settings/localmind-settings-web-search/localmind-settings-web-search-provider';
import { LocalmindModelCatalog } from '../components/localmind-model-catalog/localmind-model-catalog';
import {
  ImageGenEngineStatus,
  ImageGenModelDownloadProgress,
  SearxngInstallProgress,
  TtsVoiceDownloadProgress,
  UpscalerInstallProgress,
  UpscalerStatus,
} from '../types/interfaces';

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeImageStatus(overrides: Partial<ImageGenEngineStatus> = {}): ImageGenEngineStatus {
  return {
    backendOnline: true,
    installed: true,
    version: 'master-1151',
    backend: 'cuda',
    detectedBackend: 'cuda',
    availableBackends: ['auto', 'cuda', 'vulkan', 'cpu'],
    platform: 'windows',
    installPath: 'modules/image-gen/sdcpp',
    repoUrl: 'https://github.com/leejet/stable-diffusion.cpp',
    installState: { status: 'idle', stage: 'idle', percent: 0, message: '', error: null },
    ...overrides,
  };
}

function makeUpscalerStatus(overrides: Partial<UpscalerStatus> = {}): UpscalerStatus {
  return {
    backendOnline: true,
    installed: false,
    version: null,
    binaryPath: null,
    installPath: 'modules/upscaler/upscayl-ncnn',
    repoUrl: 'https://github.com/upscayl/upscayl-ncnn',
    installState: { status: 'idle', stage: 'idle', percent: 0, message: '', error: null },
    ...overrides,
  };
}

describe('backgroundTasksService & cross-tab / F5 persistence', () => {
  beforeEach(() => {
    backgroundTasksService.reset();
    jest.clearAllMocks();
  });

  afterEach(() => {
    backgroundTasksService.reset();
    jest.restoreAllMocks();
  });

  it('keeps image model download progress visible across Settings tab unmount/remount and deduplicates clicks', async () => {
    const deferred = createDeferred<void>();
    let emitProgress!: (p: ImageGenModelDownloadProgress) => void;

    jest.spyOn(imageGenService, 'getStatus').mockResolvedValue(makeImageStatus());
    const modelsPayload = {
      modelsDir: 'models/image',
      installedCount: 0,
      models: [
        {
          id: 'qwen-image-2.1',
          name: 'Qwen-Image 2.1',
          family: 'Qwen',
          description: 'High quality',
          minVramGb: 16,
          sizeLabel: '20 GB',
          estimatedSizeBytes: 20_000_000_000,
          tags: [],
          defaultSteps: 20,
          defaultCfg: 4,
          defaultResolution: '1024x1024',
          installed: false,
          isCustom: false,
        },
      ],
    };
    jest.spyOn(imageGenService, 'getModels').mockResolvedValue(modelsPayload);
    const dlSpy = jest.spyOn(imageGenService, 'downloadModel').mockImplementation((_id, cb) => {
      emitProgress = cb!;
      return deferred.promise;
    });

    // Mount tab 1, start download, emit 42%
    const page1 = await newSpecPage({
      components: [LocalMindSettingsImageGen],
      html: '<localmind-settings-image-gen></localmind-settings-image-gen>',
    });
    await page1.waitForChanges();

    void page1.rootInstance.downloadModel(modelsPayload.models[0]);
    emitProgress({
      modelId: 'qwen-image-2.1',
      stage: 'downloading',
      fileIndex: 1,
      totalFiles: 3,
      fileName: 'qwen-image-Q4_K_M.gguf',
      percent: 42,
      downloadedBytes: 420,
      totalBytes: 1000,
      message: 'Downloading qwen-image-Q4_K_M.gguf',
    });
    await page1.waitForChanges();

    expect(backgroundTasksService.hasActiveTasksForTab('image-gen')).toBe(true);
    expect(page1.root!.shadowRoot!.querySelector('.model-download-progress')).not.toBeNull();

    // Simulate switching away to another tab (unmount component)
    page1.root!.remove();

    // Simulate returning to Image Generation tab (brand new component mount)
    const page2 = await newSpecPage({
      components: [LocalMindSettingsImageGen],
      html: '<localmind-settings-image-gen></localmind-settings-image-gen>',
    });
    await page2.waitForChanges();

    const progressEl = page2.root!.shadowRoot!.querySelector('.model-download-progress');
    expect(progressEl).not.toBeNull();
    expect(progressEl!.textContent).toContain('42%');
    expect(page2.root!.shadowRoot!.querySelector('.download-model-btn')?.hasAttribute('disabled')).toBe(true);

    // Clicking download again must NOT issue a second backend request
    await page2.rootInstance.downloadModel(modelsPayload.models[0]);
    expect(dlSpy).toHaveBeenCalledTimes(1);

    // Progress updates continue live on the newly mounted tab
    emitProgress({
      modelId: 'qwen-image-2.1',
      stage: 'downloading',
      fileIndex: 1,
      totalFiles: 3,
      fileName: 'qwen-image-Q4_K_M.gguf',
      percent: 87,
      downloadedBytes: 870,
      totalBytes: 1000,
      message: 'Downloading qwen-image-Q4_K_M.gguf',
    });
    await page2.waitForChanges();
    expect(page2.root!.shadowRoot!.querySelector('.model-download-progress')?.textContent).toContain('87%');

    // Completing finishes cleanly and fires toast
    deferred.resolve();
    await deferred.promise;
    await page2.waitForChanges();

    expect(backgroundTasksService.hasActiveTasksForTab('image-gen')).toBe(false);
    expect(Alert.success).toHaveBeenCalledWith('Qwen-Image 2.1 downloaded successfully.');
    page2.root!.remove();
  });

  it('re-attaches live SSE stream after F5 reload when backend reports an active image model download', async () => {
    const attachDeferred = createDeferred<boolean>();
    let emitReattach!: (p: ImageGenModelDownloadProgress) => void;

    jest.spyOn(imageGenService, 'getStatus').mockResolvedValue(makeImageStatus());
    const qwenModel = {
      id: 'qwen-image-2.1',
      name: 'Qwen-Image 2.1',
      family: 'Qwen',
      description: 'High quality',
      minVramGb: 16,
      sizeLabel: '20 GB',
      estimatedSizeBytes: 20_000_000_000,
      tags: [],
      defaultSteps: 20,
      defaultCfg: 4,
      defaultResolution: '1024x1024',
      installed: false,
      isCustom: false,
    };
    jest
      .spyOn(imageGenService, 'getModels')
      .mockResolvedValueOnce({
        modelsDir: 'models/image',
        installedCount: 0,
        models: [qwenModel],
        activeDownloads: {
          'qwen-image-2.1': {
            modelId: 'qwen-image-2.1',
            stage: 'downloading',
            fileIndex: 1,
            totalFiles: 3,
            fileName: 'qwen-image-Q4_K_M.gguf',
            percent: 55,
            downloadedBytes: 550,
            totalBytes: 1000,
            message: 'Downloading qwen-image-Q4_K_M.gguf',
          },
        },
      })
      .mockResolvedValue({
        modelsDir: 'models/image',
        installedCount: 1,
        models: [{ ...qwenModel, installed: true }],
        activeDownloads: {},
      });
    const attachSpy = jest.spyOn(imageGenService, 'attachModelDownloadStream').mockImplementation((_id, cb) => {
      emitReattach = cb!;
      return attachDeferred.promise;
    });

    const page = await newSpecPage({
      components: [LocalMindSettingsImageGen],
      html: '<localmind-settings-image-gen></localmind-settings-image-gen>',
    });
    await page.waitForChanges();

    expect(attachSpy).toHaveBeenCalledWith('qwen-image-2.1', expect.any(Function));
    expect(page.root!.shadowRoot!.querySelector('.model-download-progress')?.textContent).toContain('55%');

    emitReattach({
      modelId: 'qwen-image-2.1',
      stage: 'downloading',
      fileIndex: 2,
      totalFiles: 3,
      fileName: 'qwen_image_vae.safetensors',
      percent: 90,
      downloadedBytes: 900,
      totalBytes: 1000,
      message: 'Downloading qwen_image_vae.safetensors',
    });
    await page.waitForChanges();
    expect(page.root!.shadowRoot!.querySelector('.model-download-progress')?.textContent).toContain('90%');

    attachDeferred.resolve(true);
    await attachDeferred.promise;
    await page.waitForChanges();

    expect(backgroundTasksState.imageGenDownloads['qwen-image-2.1']).toBeUndefined();
    expect(Alert.success).toHaveBeenCalledWith('Qwen-Image 2.1 downloaded successfully.');
    page.root!.remove();
  });

  it('re-attaches upscaler engine install after F5 instead of freezing progress or leaving Install enabled', async () => {
    const attachDeferred = createDeferred<{ attached: boolean; status?: UpscalerStatus }>();
    let emitInstall!: (p: UpscalerInstallProgress) => void;

    jest
      .spyOn(upscalerService, 'getStatus')
      .mockResolvedValueOnce(
        makeUpscalerStatus({
          installState: { status: 'installing', stage: 'downloading', percent: 35, message: 'Downloading binary', error: null },
        }),
      )
      .mockResolvedValue(makeUpscalerStatus({ installed: true }));
    jest.spyOn(upscalerService, 'getModels').mockResolvedValue({
      models: [],
      modelsDir: 'models/upscale',
      installedCount: 0,
      activeDownloads: {},
    });
    const attachSpy = jest.spyOn(upscalerService, 'attachInstallStream').mockImplementation(cb => {
      emitInstall = cb!;
      return attachDeferred.promise;
    });

    const page = await newSpecPage({
      components: [LocalMindSettingsUpscaler],
      html: '<localmind-settings-upscaler></localmind-settings-upscaler>',
    });
    await page.waitForChanges();

    expect(attachSpy).toHaveBeenCalledTimes(1);
    expect(page.rootInstance.isBusy).toBe(true);
    expect(page.root!.shadowRoot!.querySelector('.progress-message')?.textContent).toContain('35%');

    emitInstall({ status: 'installing', stage: 'extracting', percent: 80, message: 'Extracting', error: null });
    await page.waitForChanges();
    expect(page.root!.shadowRoot!.querySelector('.progress-message')?.textContent).toContain('80%');

    attachDeferred.resolve({ attached: true, status: makeUpscalerStatus({ installed: true }) });
    await attachDeferred.promise;
    await page.waitForChanges();
    expect(backgroundTasksState.upscalerInstalling).toBe(false);
    page.root!.remove();
  });

  it('preserves TTS voice download across tab switch and still fires completion alert after unmount', async () => {
    const deferred = createDeferred<void>();
    let emitVoice!: (p: TtsVoiceDownloadProgress) => void;

    const voice = {
      id: 'en_US-ryan-medium',
      name: 'Ryan',
      language: 'English (US)',
      locale: 'en_US',
      gender: 'Male',
      quality: 'Medium',
      sizeLabel: '~63 MB',
      builtIn: false,
      installed: false,
    };
    jest.spyOn(TtsService, 'getVoices').mockResolvedValue({
      voices: [voice],
      builtInVoiceId: 'en_US-hfc_female-medium',
      voicesDir: 'models/tts',
      activeDownloads: {},
    });
    jest.spyOn(TtsService, 'downloadVoice').mockImplementation((_id, cb) => {
      emitVoice = cb!;
      return deferred.promise;
    });

    const page = await newSpecPage({
      components: [LocalMindSettingsTts],
      html: '<localmind-settings-tts></localmind-settings-tts>',
    });
    await page.waitForChanges();

    void page.rootInstance.installVoice(voice);
    emitVoice({
      voiceId: voice.id,
      stage: 'downloading',
      fileIndex: 1,
      totalFiles: 2,
      fileName: 'en_US-ryan-medium.onnx',
      percent: 60,
      downloadedBytes: 60,
      totalBytes: 100,
      message: 'Downloading',
    });
    await page.waitForChanges();
    expect(page.root!.shadowRoot!.querySelector('.voice-download-progress')?.textContent).toContain('60%');

    // Unmount TTS tab before completion
    page.root!.remove();

    // Finish while unmounted: toast must STILL fire!
    deferred.resolve();
    await deferred.promise;
    expect(Alert.success).toHaveBeenCalledWith('Ryan installed successfully.');
  });

  it('preserves Whisper download spinner across tab unmount/remount', async () => {
    const deferred = createDeferred<any>();
    jest.spyOn(audioRecorderService, 'getStatus').mockResolvedValue({
      backendOnline: true,
      activeModel: 'small',
      actualDevice: 'cpu',
      gpuName: null,
      computeType: 'int8',
      fallbackReason: null,
      isLoaded: false,
      activeDownloads: {},
    });
    jest.spyOn(audioRecorderService, 'getModels').mockResolvedValue([
      {
        id: 'tiny',
        repoId: 'Systran/faster-whisper-tiny',
        name: 'Tiny',
        description: 'Fast',
        sizeLabel: '~75 MB',
        vramLabel: '~0.4 GB VRAM',
        speedTier: 'Instant',
        languages: 'Multilingual',
        recommended: false,
        installed: false,
      },
    ]);
    jest.spyOn(audioRecorderService, 'downloadModel').mockReturnValue(deferred.promise);

    const page1 = await newSpecPage({
      components: [LocalMindSettingsVoice],
      html: '<localmind-settings-voice></localmind-settings-voice>',
    });
    await page1.waitForChanges();

    void page1.rootInstance.handleDownloadModel('tiny');
    await page1.waitForChanges();
    expect(backgroundTasksService.hasActiveTasksForTab('voice')).toBe(true);
    page1.root!.remove();

    const page2 = await newSpecPage({
      components: [LocalMindSettingsVoice],
      html: '<localmind-settings-voice></localmind-settings-voice>',
    });
    await page2.waitForChanges();
    expect(page2.root!.shadowRoot!.textContent).toContain('Downloading…');

    deferred.resolve({
      backendOnline: true,
      activeModel: 'tiny',
      actualDevice: 'cpu',
      gpuName: null,
      computeType: 'int8',
      fallbackReason: null,
      isLoaded: false,
    });
    await deferred.promise;
    await page2.waitForChanges();
    expect(backgroundTasksService.hasActiveTasksForTab('voice')).toBe(false);
    page2.root!.remove();
  });

  it('re-attaches SearXNG install progress live on mount after F5 instead of staying frozen', async () => {
    const attachDeferred = createDeferred<{ attached: boolean; status?: any }>();
    let emitSearxng!: (p: SearxngInstallProgress) => void;

    jest
      .spyOn(searxngService, 'getStatus')
      .mockResolvedValueOnce({
        installed: false,
        running: false,
        instanceUrl: 'http://127.0.0.1:8888',
        port: 8888,
        installPath: 'modules/searxng',
        version: null,
        installedAt: null,
        installState: { status: 'installing', stage: 'installing_deps', percent: 45, message: 'Installing deps' },
      })
      .mockResolvedValue({
        installed: true,
        running: true,
        instanceUrl: 'http://127.0.0.1:8888',
        port: 8888,
        installPath: 'modules/searxng',
        version: 'abc123',
        installedAt: '2026-12-28T00:00:00Z',
        installState: { status: 'idle', stage: 'idle', percent: 0, message: '' },
      });
    jest.spyOn(searxngService, 'attachInstallStream').mockImplementation(cb => {
      emitSearxng = cb!;
      return attachDeferred.promise;
    });

    const page = await newSpecPage({
      components: [LocalMindSettingsWebSearchProvider],
      html: '<localmind-settings-web-search-provider></localmind-settings-web-search-provider>',
    });
    await page.waitForChanges();

    expect(page.root!.shadowRoot!.querySelector('.progress-message')?.textContent).toContain('45%');

    emitSearxng({ status: 'installing', stage: 'configuring', percent: 90, message: 'Configuring SearXNG' });
    await page.waitForChanges();
    expect(page.root!.shadowRoot!.querySelector('.progress-message')?.textContent).toContain('90%');

    attachDeferred.resolve({ attached: true });
    await attachDeferred.promise;
    await page.waitForChanges();
    expect(backgroundTasksState.searxngOperation).toBeNull();
    page.root!.remove();
  });

  it('persists Ollama catalog pull progress across unmount/remount and reconciles after F5', async () => {
    const attachDeferred = createDeferred<boolean>();
    let emitPull!: (u: { status: string; progress: number }) => void;

    jest.spyOn(ollamaService, 'getModelCatalog').mockResolvedValue({
      source: 'bundled',
      updatedAt: null,
      count: 1,
      models: [
        {
          slug: 'gemma4',
          name: 'gemma4',
          description: 'Fast multimodal model.',
          capabilities: ['tools'],
          parameterPills: ['12b'],
          hasLocal: true,
          hasCloud: false,
          cloudTags: [],
        },
      ],
    });
    jest.spyOn(ollamaService, 'getActivePulls').mockResolvedValue({
      'gemma4:12b': { model: 'gemma4:12b', status: 'pulling layer', progress: 64 },
    });
    jest.spyOn(ollamaModelsApi, 'attachOllamaModelPull').mockImplementation((_model, cb) => {
      emitPull = cb;
      return attachDeferred.promise;
    });

    let appNotified = 0;
    const unsub = backgroundTasksService.onOllamaModelsUpdated(() => {
      appNotified++;
    });

    const page = await newSpecPage({
      components: [LocalmindModelCatalog],
      html: '<localmind-model-catalog></localmind-model-catalog>',
    });
    await page.waitForChanges();
    await page.waitForChanges();

    expect(page.rootInstance.activePulls['gemma4:12b']).toEqual({
      status: 'pulling layer',
      progress: 64,
    });
    expect(page.root!.shadowRoot!.querySelector('.badge-pulling')).not.toBeNull();

    // Unmount catalog modal before completion; app listener must still be notified when pull ends
    page.root!.remove();

    emitPull({ status: 'pulling layer', progress: 92 });
    expect(backgroundTasksState.ollamaPulls['gemma4:12b'].progress).toBe(92);

    attachDeferred.resolve(true);
    await attachDeferred.promise;

    expect(appNotified).toBe(1);
    expect(backgroundTasksState.ollamaPulls['gemma4:12b']).toBeUndefined();
    expect(Alert.success).toHaveBeenCalledWith('Model gemma4:12b has been successfully installed.');
    unsub();
  });
});
