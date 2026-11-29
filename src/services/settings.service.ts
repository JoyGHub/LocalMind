import { createStore } from '@stencil/store';
import { DEFAULT_SYSTEM_INSTRUCTIONS, SYSTEM_INSTRUCTION } from '../constants/prompts';
import {
  ImageGenBackendType,
  LocalMindSettings,
  ThinkingLevel,
  TranscriptionComputeType,
  TranscriptionDeviceType,
  UpscalerOutputFormat,
} from '../types/interfaces';

const defaultSettings: LocalMindSettings = {
  language: 'English',
  defaultModel: '',
  theme: 'System',
  temperature: 0.8,
  top_p: 0.9,
  top_k: 40,
  contextWindow: 32000,
  maxTokens: 4096,
  instructions: DEFAULT_SYSTEM_INSTRUCTIONS,
  accentColor: '#4f46e5',
  saveMemories: true,
  readMemories: true,
  thinkingLevel: 'off',
  imageGenEnabled: true,
  defaultImageModel: '',
  unloadLlmBeforeImageGen: false,
  imageGenBackend: 'auto',
  upscalerEnabled: true,
  defaultUpscaleScale: 2,
  defaultUpscalerModel: 'realesrgan-x4plus',
  upscalerTileSize: 128,
  upscalerGpuId: 'auto',
  upscalerOutputFormat: 'png',
  autoInstallUpscaler: true,
  transcriptionModel: 'small',
  transcriptionLanguage: 'auto',
  transcriptionDevice: 'auto',
  transcriptionComputeType: 'auto',
  keepWhisperLoaded: true,
  defaultTtsVoice: '',
};

const { state: settingsState } = createStore<LocalMindSettings>(defaultSettings);

class SettingsService {
  storageKey!: string;

  constructor() {
    this.storageKey = 'localmind_user_settings';
    this.init();
    this.setupWatchers();
  }

  init() {
    this.loadSettings();
  }

  setupWatchers() {
    settingsState.imageGenEnabled = typeof settingsState.imageGenEnabled === 'boolean' ? settingsState.imageGenEnabled : defaultSettings.imageGenEnabled;
    settingsState.defaultImageModel = typeof settingsState.defaultImageModel === 'string' ? settingsState.defaultImageModel : defaultSettings.defaultImageModel;
    settingsState.unloadLlmBeforeImageGen =
      typeof settingsState.unloadLlmBeforeImageGen === 'boolean' ? settingsState.unloadLlmBeforeImageGen : defaultSettings.unloadLlmBeforeImageGen;
    const validBackends: ImageGenBackendType[] = ['auto', 'cuda', 'vulkan', 'metal', 'cpu'];
    settingsState.imageGenBackend = validBackends.includes(settingsState.imageGenBackend) ? settingsState.imageGenBackend : defaultSettings.imageGenBackend;

    settingsState.upscalerEnabled = typeof settingsState.upscalerEnabled === 'boolean' ? settingsState.upscalerEnabled : defaultSettings.upscalerEnabled;
    settingsState.defaultUpscaleScale =
      typeof settingsState.defaultUpscaleScale === 'number' &&
      Number.isFinite(settingsState.defaultUpscaleScale) &&
      settingsState.defaultUpscaleScale >= 1.5 &&
      settingsState.defaultUpscaleScale <= 8
        ? settingsState.defaultUpscaleScale
        : defaultSettings.defaultUpscaleScale;
    settingsState.defaultUpscalerModel =
      typeof settingsState.defaultUpscalerModel === 'string' && settingsState.defaultUpscalerModel.trim()
        ? settingsState.defaultUpscalerModel.trim()
        : defaultSettings.defaultUpscalerModel;
    settingsState.upscalerTileSize =
      typeof settingsState.upscalerTileSize === 'number' &&
      Number.isInteger(settingsState.upscalerTileSize) &&
      (settingsState.upscalerTileSize === 0 || settingsState.upscalerTileSize >= 32)
        ? settingsState.upscalerTileSize
        : defaultSettings.upscalerTileSize;
    settingsState.upscalerGpuId =
      typeof settingsState.upscalerGpuId === 'string' && settingsState.upscalerGpuId.trim()
        ? settingsState.upscalerGpuId.trim()
        : defaultSettings.upscalerGpuId;
    const validFormats: UpscalerOutputFormat[] = ['png', 'jpg', 'webp'];
    settingsState.upscalerOutputFormat = validFormats.includes(settingsState.upscalerOutputFormat)
      ? settingsState.upscalerOutputFormat
      : defaultSettings.upscalerOutputFormat;
    settingsState.autoInstallUpscaler =
      typeof settingsState.autoInstallUpscaler === 'boolean' ? settingsState.autoInstallUpscaler : defaultSettings.autoInstallUpscaler;

    settingsState.transcriptionModel =
      typeof settingsState.transcriptionModel === 'string' && settingsState.transcriptionModel.trim()
        ? settingsState.transcriptionModel
        : defaultSettings.transcriptionModel;
    settingsState.transcriptionLanguage =
      typeof settingsState.transcriptionLanguage === 'string' && settingsState.transcriptionLanguage.trim()
        ? settingsState.transcriptionLanguage
        : defaultSettings.transcriptionLanguage;
    const validDevices: TranscriptionDeviceType[] = ['auto', 'cuda', 'cpu'];
    settingsState.transcriptionDevice = validDevices.includes(settingsState.transcriptionDevice)
      ? settingsState.transcriptionDevice
      : defaultSettings.transcriptionDevice;
    const validComputeTypes: TranscriptionComputeType[] = ['auto', 'int8_float16', 'int8', 'float16'];
    settingsState.transcriptionComputeType = validComputeTypes.includes(settingsState.transcriptionComputeType)
      ? settingsState.transcriptionComputeType
      : defaultSettings.transcriptionComputeType;
    settingsState.keepWhisperLoaded =
      typeof settingsState.keepWhisperLoaded === 'boolean' ? settingsState.keepWhisperLoaded : defaultSettings.keepWhisperLoaded;
    settingsState.defaultTtsVoice =
      typeof settingsState.defaultTtsVoice === 'string' ? settingsState.defaultTtsVoice : defaultSettings.defaultTtsVoice;
  }

  loadSettings() {
    const stored = localStorage.getItem(this.storageKey);
    if (stored) {
      try {
        const parsed: unknown = JSON.parse(stored);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          throw new Error('Stored settings must be an object');
        }

        const storedSettings = { ...(parsed as Record<string, unknown>) };
        const legacySystemPrompt = storedSettings.systemPrompt;
        delete storedSettings.systemPrompt;

        const instructions = Array.isArray(storedSettings.instructions)
          ? storedSettings.instructions.filter((instruction): instruction is string => typeof instruction === 'string')
          : typeof legacySystemPrompt === 'string'
            ? legacySystemPrompt === SYSTEM_INSTRUCTION.content
              ? DEFAULT_SYSTEM_INSTRUCTIONS
              : [legacySystemPrompt]
            : DEFAULT_SYSTEM_INSTRUCTIONS;
        const thinkingLevel: ThinkingLevel =
          storedSettings.thinkingLevel === 'low' || storedSettings.thinkingLevel === 'medium' || storedSettings.thinkingLevel === 'high' ? storedSettings.thinkingLevel : 'off';

        Object.assign(settingsState, {
          ...defaultSettings,
          ...storedSettings,
          instructions,
          saveMemories: typeof storedSettings.saveMemories === 'boolean' ? storedSettings.saveMemories : defaultSettings.saveMemories,
          readMemories: typeof storedSettings.readMemories === 'boolean' ? storedSettings.readMemories : defaultSettings.readMemories,
          thinkingLevel,
        });
      } catch (error) {
        console.error('Failed to parse settings from local storage:', error);
      }
    }
  }

  saveSettings() {
    const dataToSave = JSON.stringify(settingsState);
    localStorage.setItem(this.storageKey, dataToSave);
  }

  updateSetting<K extends keyof LocalMindSettings>(key: K, value: LocalMindSettings[K]) {
    settingsState[key] = value;
  }

  discardUnsavedChanges() {
    this.loadSettings();
  }
}

export const settingsService = new SettingsService();
export { settingsState };
