import { createStore } from '@stencil/store';
import {
  CloudImageGenProviderId,
  CodeExecutionSandboxMode,
  ImageGenBackendType,
  ImageGenProviderId,
  LocalMindSettings,
  PrintingSlicerId,
  SendMessageShortcut,
  SerpApiLensType,
  SerpApiSafeSearch,
  ThinkingLevel,
  TranscriptionComputeType,
  TranscriptionDeviceType,
  UnitSystem,
  UpscalerOutputFormat,
  WebSearchDepth,
  WebSearchProviderId,
  WebSearchTimeRange,
} from '../types/interfaces';
import { normalizeThemeMode, themeService } from './theme.service';
import { DEFAULT_SNOWFALL_DENSITY, DEFAULT_SNOWFALL_MODE, normalizeSnowfallDensity, normalizeSnowfallMode } from '../utils/holiday-season';
import { getImageGenSecretKey, getWebSearchSecretKey, SecretKey, secretsService } from './secrets.service';

const defaultSettings: LocalMindSettings = {
  language: 'English',
  defaultUnitSystem: 'metric',
  desktopNotificationsEnabled: true,
  sendMessageShortcut: 'enter',
  geolocationEnabled: true,
  interactiveWidgetsEnabled: true,
  pdfGenerationEnabled: true,
  pdfBrowserPath: '',
  showCloudPrivacyBadge: false,
  snowfallMode: DEFAULT_SNOWFALL_MODE,
  snowfallDensity: DEFAULT_SNOWFALL_DENSITY,
  defaultModel: '',
  theme: 'Dark',
  temperature: 0.8,
  top_p: 0.9,
  top_k: 40,
  contextWindow: 32768,
  maxTokens: -1,
  autoCompactEnabled: true,
  autoCompactCloudEnabled: false,
  autoCompactThreshold: 80,
  compactionModel: '',
  instructions: [],
  accentColor: '#4f46e5',
  saveMemories: true,
  readMemories: true,
  thinkingLevel: 'off',
  imageGenEnabled: true,
  imageGenProvider: 'local_sdcpp',
  imageGenCloudModels: {
    openrouter: 'google/gemini-3.1-flash-image',
    openai: 'gpt-image-2.6-flare',
    gemini: 'gemini-3.1-flash-image',
  },
  imageGenApiKeys: {
    openrouter: '',
    openai: '',
    gemini: '',
  },
  defaultImageModel: '',
  unloadLlmBeforeImageGen: false,
  imageGenBackend: 'auto',
  upscalerEnabled: true,
  defaultUpscaleScale: 2,
  defaultUpscalerModel: 'realesrgan-x4plus',
  upscalerTileSize: 128,
  upscalerGpuId: 'auto',
  upscalerOutputFormat: 'png',
  autoInstallUpscaler: false,
  codeExecutionEnabled: true,
  codeExecutionSandboxMode: 'wasm',
  allowPackageInstall: false,
  transcriptionModel: 'small',
  transcriptionLanguage: 'auto',
  transcriptionDevice: 'auto',
  transcriptionComputeType: 'auto',
  keepWhisperLoaded: true,
  defaultTtsVoice: '',
  webSearchProvider: 'tavily',
  webSearchApiKeys: {
    tavily: '',
    brave: '',
    serper: '',
    searxng: '',
    duckduckgo: '',
  },
  webSearchSearxngEndpoint: 'http://localhost:8080',
  webSearchIncludeAiAnswer: true,
  webSearchDepth: 'basic',
  webSearchMaxResults: 5,
  webSearchTimeRange: 'any',
  webSearchIncludeDomains: '',
  webSearchExcludeDomains: '',
  serpapiEnabled: false,
  serpapiApiKey: '',
  serpapiLensType: 'all',
  serpapiLanguage: 'en',
  serpapiCountry: '',
  serpapiSafeSearch: 'active',
  serpapiMaxResults: 8,
  serpapiNoCache: false,
  printingEnabled: false,
  printingBuildVolumeX: 220,
  printingBuildVolumeY: 220,
  printingBuildVolumeZ: 250,
  printingNozzleDiameterMm: 0.4,
  printingDefaultFilament: 'PLA',
  printingFilamentDensity: 1.24,
  printingThingiverseApiKey: '',
  printingSlicerId: 'auto',
  printingSlicerPath: '',
  printingSlicerFlatpakId: '',
  printingPrinterBrand: '',
  printingPrinterModel: '',
  printingMachineProfile: '',
  printingFilamentProfile: '',
  printingProcessProfile: '',
  ollamaCloudApiKey: '',
  blockLocalToolsOnCloud: false,
  showInlineMessageCost: true,
  customCloudPricing: {},
  conversationCostWarningUsd: 0,
};

export function normalizeSearxngEndpoint(rawEndpoint: unknown, fallback = 'http://localhost:8080'): string {
  if (typeof rawEndpoint !== 'string') return fallback;
  const trimmed = rawEndpoint.trim();
  if (!trimmed) return fallback;
  try {
    const parsed = new URL(trimmed);
    if (
      (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') ||
      !parsed.hostname ||
      parsed.username ||
      parsed.password ||
      parsed.search ||
      parsed.hash
    ) {
      return fallback;
    }
    return trimmed.replace(/\/+$/, '');
  } catch {
    return fallback;
  }
}

const { state: settingsState, onChange: onSettingsChange } = createStore<LocalMindSettings>(defaultSettings);
const webSearchProviders: WebSearchProviderId[] = ['tavily', 'brave', 'serper', 'searxng', 'duckduckgo'];
const cloudImageGenProviders: CloudImageGenProviderId[] = ['openrouter', 'openai', 'gemini'];
const imageGenProviders: ImageGenProviderId[] = ['local_sdcpp', ...cloudImageGenProviders];
const webSearchDepths: WebSearchDepth[] = ['basic', 'advanced'];
const webSearchTimeRanges: WebSearchTimeRange[] = ['any', 'day', 'week', 'month', 'year'];
const webSearchResultCounts = [3, 5, 8, 10];
const serpApiLensTypes: SerpApiLensType[] = ['all', 'visual_matches', 'exact_matches'];
const serpApiSafeValues: SerpApiSafeSearch[] = ['active', 'off'];
const serpApiResultCounts = [5, 8, 10, 15, 20];
const validPrintingSlicerIds: PrintingSlicerId[] = ['auto', 'orcaslicer', 'bambustudio', 'prusaslicer', 'crealityprint', 'cura', ''];
const validFlatpakSlicerIds = new Set(['', 'com.orcaslicer.OrcaSlicer', 'com.bambulab.BambuStudio', 'com.prusa3d.PrusaSlicer']);

class SettingsService {
  storageKey!: string;

  constructor() {
    this.storageKey = 'localmind_user_settings';
    this.init();
    this.setupWatchers();
    onSettingsChange('theme', value => {
      themeService.applyTheme(value);
    });
  }

  init() {
    this.loadSettings();
    themeService.init(settingsState.theme);
  }

  setupWatchers() {
    settingsState.theme = normalizeThemeMode(settingsState.theme);
    settingsState.contextWindow =
      settingsState.contextWindow === null
        ? null
        : typeof settingsState.contextWindow === 'number' && Number.isFinite(settingsState.contextWindow) && settingsState.contextWindow > 0
          ? Math.floor(settingsState.contextWindow)
          : defaultSettings.contextWindow;
    settingsState.temperature =
      typeof settingsState.temperature === 'number' && Number.isFinite(settingsState.temperature) && settingsState.temperature >= 0 && settingsState.temperature <= 2
        ? settingsState.temperature
        : defaultSettings.temperature;
    settingsState.top_p =
      typeof settingsState.top_p === 'number' && Number.isFinite(settingsState.top_p) && settingsState.top_p >= 0 && settingsState.top_p <= 1
        ? settingsState.top_p
        : defaultSettings.top_p;
    settingsState.top_k =
      typeof settingsState.top_k === 'number' && Number.isInteger(settingsState.top_k) && settingsState.top_k >= 0
        ? settingsState.top_k
        : defaultSettings.top_k;
    settingsState.maxTokens =
      typeof settingsState.maxTokens === 'number' && Number.isInteger(settingsState.maxTokens) && (settingsState.maxTokens === -1 || settingsState.maxTokens >= 1)
        ? settingsState.maxTokens
        : defaultSettings.maxTokens;
    settingsState.autoCompactEnabled =
      typeof settingsState.autoCompactEnabled === 'boolean' ? settingsState.autoCompactEnabled : defaultSettings.autoCompactEnabled;
    settingsState.autoCompactCloudEnabled =
      typeof settingsState.autoCompactCloudEnabled === 'boolean' ? settingsState.autoCompactCloudEnabled : defaultSettings.autoCompactCloudEnabled;
    settingsState.autoCompactThreshold =
      typeof settingsState.autoCompactThreshold === 'number' &&
      Number.isFinite(settingsState.autoCompactThreshold) &&
      settingsState.autoCompactThreshold >= 50 &&
      settingsState.autoCompactThreshold <= 95
        ? Math.round(settingsState.autoCompactThreshold)
        : defaultSettings.autoCompactThreshold;
    settingsState.compactionModel =
      typeof settingsState.compactionModel === 'string' ? settingsState.compactionModel.trim() : defaultSettings.compactionModel;
    const validUnitSystems: UnitSystem[] = ['metric', 'imperial'];
    settingsState.defaultUnitSystem = validUnitSystems.includes(settingsState.defaultUnitSystem)
      ? settingsState.defaultUnitSystem
      : defaultSettings.defaultUnitSystem;
    settingsState.desktopNotificationsEnabled =
      typeof settingsState.desktopNotificationsEnabled === 'boolean'
        ? settingsState.desktopNotificationsEnabled
        : defaultSettings.desktopNotificationsEnabled;
    const validShortcuts: SendMessageShortcut[] = ['enter', 'ctrl_enter'];
    settingsState.sendMessageShortcut = validShortcuts.includes(settingsState.sendMessageShortcut)
      ? settingsState.sendMessageShortcut
      : defaultSettings.sendMessageShortcut;
    settingsState.geolocationEnabled =
      typeof settingsState.geolocationEnabled === 'boolean' ? settingsState.geolocationEnabled : defaultSettings.geolocationEnabled;
    settingsState.interactiveWidgetsEnabled =
      typeof settingsState.interactiveWidgetsEnabled === 'boolean'
        ? settingsState.interactiveWidgetsEnabled
        : defaultSettings.interactiveWidgetsEnabled;
    settingsState.pdfGenerationEnabled =
      typeof settingsState.pdfGenerationEnabled === 'boolean'
        ? settingsState.pdfGenerationEnabled
        : defaultSettings.pdfGenerationEnabled;
    settingsState.pdfBrowserPath =
      typeof settingsState.pdfBrowserPath === 'string'
        ? settingsState.pdfBrowserPath.trim()
        : defaultSettings.pdfBrowserPath;
    settingsState.showCloudPrivacyBadge =
      typeof settingsState.showCloudPrivacyBadge === 'boolean' ? settingsState.showCloudPrivacyBadge : defaultSettings.showCloudPrivacyBadge;
    settingsState.snowfallMode = normalizeSnowfallMode(settingsState.snowfallMode);
    settingsState.snowfallDensity = normalizeSnowfallDensity(settingsState.snowfallDensity);
    settingsState.imageGenEnabled = typeof settingsState.imageGenEnabled === 'boolean' ? settingsState.imageGenEnabled : defaultSettings.imageGenEnabled;
    settingsState.imageGenProvider = imageGenProviders.includes(settingsState.imageGenProvider)
      ? settingsState.imageGenProvider
      : defaultSettings.imageGenProvider;
    const storedCloudImageModels = settingsState.imageGenCloudModels as Partial<Record<CloudImageGenProviderId, unknown>> | undefined;
    const normalizedCloudImageModels = { ...defaultSettings.imageGenCloudModels };
    cloudImageGenProviders.forEach(provider => {
      const value = storedCloudImageModels?.[provider];
      normalizedCloudImageModels[provider] =
        typeof value === 'string' && value.trim() ? value.trim() : defaultSettings.imageGenCloudModels[provider];
    });
    settingsState.imageGenCloudModels = normalizedCloudImageModels;
    const storedImageGenApiKeys = settingsState.imageGenApiKeys as Partial<Record<CloudImageGenProviderId, unknown>> | undefined;
    const normalizedImageGenApiKeys = { ...defaultSettings.imageGenApiKeys };
    cloudImageGenProviders.forEach(provider => {
      const key = storedImageGenApiKeys?.[provider];
      normalizedImageGenApiKeys[provider] = typeof key === 'string' ? key : '';
    });
    settingsState.imageGenApiKeys = normalizedImageGenApiKeys;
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
    settingsState.codeExecutionEnabled =
      typeof settingsState.codeExecutionEnabled === 'boolean' ? settingsState.codeExecutionEnabled : defaultSettings.codeExecutionEnabled;
    const validSandboxModes: CodeExecutionSandboxMode[] = ['wasm', 'auto', 'container', 'local'];
    settingsState.codeExecutionSandboxMode = validSandboxModes.includes(settingsState.codeExecutionSandboxMode)
      ? settingsState.codeExecutionSandboxMode
      : defaultSettings.codeExecutionSandboxMode;
    settingsState.allowPackageInstall =
      typeof settingsState.allowPackageInstall === 'boolean' ? settingsState.allowPackageInstall : defaultSettings.allowPackageInstall;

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
    settingsState.webSearchProvider = webSearchProviders.includes(settingsState.webSearchProvider) ? settingsState.webSearchProvider : defaultSettings.webSearchProvider;
    const storedApiKeys = settingsState.webSearchApiKeys as Partial<Record<WebSearchProviderId, unknown>> | undefined;
    const normalizedApiKeys = { ...defaultSettings.webSearchApiKeys };
    webSearchProviders.forEach(provider => {
      const key = storedApiKeys?.[provider];
      normalizedApiKeys[provider] = typeof key === 'string' ? key : '';
    });
    settingsState.webSearchApiKeys = normalizedApiKeys;
    settingsState.webSearchSearxngEndpoint = normalizeSearxngEndpoint(
      settingsState.webSearchSearxngEndpoint,
      defaultSettings.webSearchSearxngEndpoint,
    );
    settingsState.webSearchIncludeAiAnswer =
      typeof settingsState.webSearchIncludeAiAnswer === 'boolean' ? settingsState.webSearchIncludeAiAnswer : defaultSettings.webSearchIncludeAiAnswer;
    settingsState.webSearchDepth = webSearchDepths.includes(settingsState.webSearchDepth) ? settingsState.webSearchDepth : defaultSettings.webSearchDepth;
    settingsState.webSearchMaxResults = webSearchResultCounts.includes(settingsState.webSearchMaxResults)
      ? settingsState.webSearchMaxResults
      : defaultSettings.webSearchMaxResults;
    settingsState.webSearchTimeRange = webSearchTimeRanges.includes(settingsState.webSearchTimeRange)
      ? settingsState.webSearchTimeRange
      : defaultSettings.webSearchTimeRange;
    settingsState.webSearchIncludeDomains =
      typeof settingsState.webSearchIncludeDomains === 'string' ? settingsState.webSearchIncludeDomains : defaultSettings.webSearchIncludeDomains;
    settingsState.webSearchExcludeDomains =
      typeof settingsState.webSearchExcludeDomains === 'string' ? settingsState.webSearchExcludeDomains : defaultSettings.webSearchExcludeDomains;
    settingsState.serpapiEnabled =
      typeof settingsState.serpapiEnabled === 'boolean' ? settingsState.serpapiEnabled : defaultSettings.serpapiEnabled;
    settingsState.serpapiApiKey =
      typeof settingsState.serpapiApiKey === 'string' ? settingsState.serpapiApiKey : defaultSettings.serpapiApiKey;
    settingsState.serpapiLensType = serpApiLensTypes.includes(settingsState.serpapiLensType)
      ? settingsState.serpapiLensType
      : defaultSettings.serpapiLensType;
    settingsState.serpapiLanguage =
      typeof settingsState.serpapiLanguage === 'string' ? settingsState.serpapiLanguage.trim() : defaultSettings.serpapiLanguage;
    settingsState.serpapiCountry =
      typeof settingsState.serpapiCountry === 'string' ? settingsState.serpapiCountry.trim() : defaultSettings.serpapiCountry;
    settingsState.serpapiSafeSearch = serpApiSafeValues.includes(settingsState.serpapiSafeSearch)
      ? settingsState.serpapiSafeSearch
      : defaultSettings.serpapiSafeSearch;
    settingsState.serpapiMaxResults = serpApiResultCounts.includes(settingsState.serpapiMaxResults)
      ? settingsState.serpapiMaxResults
      : defaultSettings.serpapiMaxResults;
    settingsState.serpapiNoCache =
      typeof settingsState.serpapiNoCache === 'boolean' ? settingsState.serpapiNoCache : defaultSettings.serpapiNoCache;
    settingsState.printingEnabled =
      typeof settingsState.printingEnabled === 'boolean' ? settingsState.printingEnabled : defaultSettings.printingEnabled;
    const clampDim = (val: unknown, fallback: number) =>
      typeof val === 'number' && Number.isFinite(val) && val >= 10 && val <= 2000 ? Math.round(val * 10) / 10 : fallback;
    settingsState.printingBuildVolumeX = clampDim(settingsState.printingBuildVolumeX, defaultSettings.printingBuildVolumeX);
    settingsState.printingBuildVolumeY = clampDim(settingsState.printingBuildVolumeY, defaultSettings.printingBuildVolumeY);
    settingsState.printingBuildVolumeZ = clampDim(settingsState.printingBuildVolumeZ, defaultSettings.printingBuildVolumeZ);
    settingsState.printingNozzleDiameterMm =
      typeof settingsState.printingNozzleDiameterMm === 'number' &&
      Number.isFinite(settingsState.printingNozzleDiameterMm) &&
      settingsState.printingNozzleDiameterMm >= 0.1 &&
      settingsState.printingNozzleDiameterMm <= 2.0
        ? Math.round(settingsState.printingNozzleDiameterMm * 100) / 100
        : defaultSettings.printingNozzleDiameterMm;
    settingsState.printingDefaultFilament =
      typeof settingsState.printingDefaultFilament === 'string' && settingsState.printingDefaultFilament.trim()
        ? settingsState.printingDefaultFilament.trim().slice(0, 40)
        : defaultSettings.printingDefaultFilament;
    settingsState.printingFilamentDensity =
      typeof settingsState.printingFilamentDensity === 'number' &&
      Number.isFinite(settingsState.printingFilamentDensity) &&
      settingsState.printingFilamentDensity >= 0.1 &&
      settingsState.printingFilamentDensity <= 25
        ? Math.round(settingsState.printingFilamentDensity * 1000) / 1000
        : defaultSettings.printingFilamentDensity;
    settingsState.printingThingiverseApiKey =
      typeof settingsState.printingThingiverseApiKey === 'string'
        ? settingsState.printingThingiverseApiKey
        : defaultSettings.printingThingiverseApiKey;
    settingsState.printingSlicerId = validPrintingSlicerIds.includes(settingsState.printingSlicerId)
      ? settingsState.printingSlicerId
      : defaultSettings.printingSlicerId;
    settingsState.printingSlicerPath =
      typeof settingsState.printingSlicerPath === 'string'
        ? settingsState.printingSlicerPath.trim()
        : defaultSettings.printingSlicerPath;
    const rawFlatpakId = typeof settingsState.printingSlicerFlatpakId === 'string' ? settingsState.printingSlicerFlatpakId.trim() : '';
    settingsState.printingSlicerFlatpakId = validFlatpakSlicerIds.has(rawFlatpakId) ? rawFlatpakId : '';
    settingsState.printingPrinterBrand =
      typeof settingsState.printingPrinterBrand === 'string' ? settingsState.printingPrinterBrand.trim() : '';
    settingsState.printingPrinterModel =
      typeof settingsState.printingPrinterModel === 'string' ? settingsState.printingPrinterModel.trim() : '';
    settingsState.printingMachineProfile =
      typeof settingsState.printingMachineProfile === 'string' ? settingsState.printingMachineProfile.trim() : '';
    settingsState.printingFilamentProfile =
      typeof settingsState.printingFilamentProfile === 'string' ? settingsState.printingFilamentProfile.trim() : '';
    settingsState.printingProcessProfile =
      typeof settingsState.printingProcessProfile === 'string' ? settingsState.printingProcessProfile.trim() : '';
    settingsState.ollamaCloudApiKey =
      typeof settingsState.ollamaCloudApiKey === 'string' ? settingsState.ollamaCloudApiKey : defaultSettings.ollamaCloudApiKey;
    settingsState.blockLocalToolsOnCloud =
      typeof settingsState.blockLocalToolsOnCloud === 'boolean'
        ? settingsState.blockLocalToolsOnCloud
        : defaultSettings.blockLocalToolsOnCloud;
    settingsState.showInlineMessageCost =
      typeof settingsState.showInlineMessageCost === 'boolean' ? settingsState.showInlineMessageCost : defaultSettings.showInlineMessageCost;
    settingsState.customCloudPricing =
      settingsState.customCloudPricing && typeof settingsState.customCloudPricing === 'object' && !Array.isArray(settingsState.customCloudPricing)
        ? settingsState.customCloudPricing
        : {};
    settingsState.conversationCostWarningUsd =
      typeof settingsState.conversationCostWarningUsd === 'number' && Number.isFinite(settingsState.conversationCostWarningUsd)
        ? Math.max(0, settingsState.conversationCostWarningUsd)
        : 0;
  }

  loadSettings() {
    Object.assign(settingsState, defaultSettings, {
      instructions: [...defaultSettings.instructions],
      webSearchApiKeys: { ...defaultSettings.webSearchApiKeys },
      imageGenCloudModels: { ...defaultSettings.imageGenCloudModels },
      imageGenApiKeys: { ...defaultSettings.imageGenApiKeys },
      customCloudPricing: {},
    });
    const stored =
      typeof localStorage !== 'undefined' && typeof localStorage.getItem === 'function'
        ? localStorage.getItem(this.storageKey)
        : null;
    if (stored) {
      try {
        const parsed: unknown = JSON.parse(stored);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          throw new Error('Stored settings must be an object');
        }

        const storedSettings = { ...(parsed as Record<string, unknown>) };
        const legacySystemPrompt = storedSettings.systemPrompt;
        delete storedSettings.systemPrompt;
        delete storedSettings.webSearchEnabledByDefault;

        // Collect and strip any legacy plaintext API keys from localStorage so they migrate to backend keyring storage.
        const legacySecretsToMigrate: Partial<Record<SecretKey, string>> = {};
        if (typeof storedSettings.ollamaCloudApiKey === 'string' && storedSettings.ollamaCloudApiKey.trim()) {
          legacySecretsToMigrate.ollama_cloud_api_key = storedSettings.ollamaCloudApiKey.trim();
        }
        if (typeof storedSettings.serpapiApiKey === 'string' && storedSettings.serpapiApiKey.trim()) {
          legacySecretsToMigrate.serpapi_api_key = storedSettings.serpapiApiKey.trim();
        }
        if (typeof storedSettings.printingThingiverseApiKey === 'string' && storedSettings.printingThingiverseApiKey.trim()) {
          legacySecretsToMigrate.printing_thingiverse_api_key = storedSettings.printingThingiverseApiKey.trim();
        }
        if (storedSettings.webSearchApiKeys && typeof storedSettings.webSearchApiKeys === 'object' && !Array.isArray(storedSettings.webSearchApiKeys)) {
          const rawMap = storedSettings.webSearchApiKeys as Record<string, unknown>;
          for (const provider of webSearchProviders) {
            const secretKey = getWebSearchSecretKey(provider);
            const rawVal = rawMap[provider];
            if (secretKey && typeof rawVal === 'string' && rawVal.trim()) {
              legacySecretsToMigrate[secretKey] = rawVal.trim();
            }
          }
        }
        if (storedSettings.imageGenApiKeys && typeof storedSettings.imageGenApiKeys === 'object' && !Array.isArray(storedSettings.imageGenApiKeys)) {
          const rawMap = storedSettings.imageGenApiKeys as Record<string, unknown>;
          for (const provider of cloudImageGenProviders) {
            const secretKey = getImageGenSecretKey(provider);
            const rawVal = rawMap[provider];
            if (secretKey && typeof rawVal === 'string' && rawVal.trim()) {
              legacySecretsToMigrate[secretKey] = rawVal.trim();
            }
          }
        }
        const hadLegacySecretFields =
          'ollamaCloudApiKey' in storedSettings ||
          'serpapiApiKey' in storedSettings ||
          'printingThingiverseApiKey' in storedSettings ||
          'webSearchApiKeys' in storedSettings ||
          'imageGenApiKeys' in storedSettings;
        delete storedSettings.ollamaCloudApiKey;
        delete storedSettings.serpapiApiKey;
        delete storedSettings.printingThingiverseApiKey;
        delete storedSettings.webSearchApiKeys;
        delete storedSettings.imageGenApiKeys;

        const instructions = Array.isArray(storedSettings.instructions)
          ? storedSettings.instructions.filter((instruction): instruction is string => typeof instruction === 'string')
          : typeof legacySystemPrompt === 'string' && legacySystemPrompt.trim()
            ? [legacySystemPrompt]
            : [];
        const thinkingLevel: ThinkingLevel =
          storedSettings.thinkingLevel === 'low' || storedSettings.thinkingLevel === 'medium' || storedSettings.thinkingLevel === 'high' ? storedSettings.thinkingLevel : 'off';

        Object.assign(settingsState, {
          ...defaultSettings,
          ...storedSettings,
          theme: normalizeThemeMode(storedSettings.theme),
          instructions,
          saveMemories: typeof storedSettings.saveMemories === 'boolean' ? storedSettings.saveMemories : defaultSettings.saveMemories,
          readMemories: typeof storedSettings.readMemories === 'boolean' ? storedSettings.readMemories : defaultSettings.readMemories,
          thinkingLevel,
        });

        if (Object.keys(legacySecretsToMigrate).length > 0) {
          void secretsService.saveSecrets(legacySecretsToMigrate).then(ok => {
            if (ok) {
              this.persistNonSecretSettingsToStorage();
            }
          });
        } else if (hadLegacySecretFields) {
          this.persistNonSecretSettingsToStorage();
        }
      } catch (error) {
        console.error('Failed to parse settings from local storage:', error);
      }
    }
    this.setupWatchers();
    themeService.applyTheme(settingsState.theme);
  }

  private persistNonSecretSettingsToStorage() {
    const sanitized: Record<string, unknown> = { ...settingsState };
    // Never write raw API keys into browser localStorage (stored server-side in OS keyring / 0o600 file).
    delete sanitized.ollamaCloudApiKey;
    delete sanitized.serpapiApiKey;
    delete sanitized.printingThingiverseApiKey;
    delete sanitized.webSearchApiKeys;
    delete sanitized.imageGenApiKeys;
    const dataToSave = JSON.stringify(sanitized);
    if (typeof localStorage !== 'undefined' && typeof localStorage.setItem === 'function') {
      localStorage.setItem(this.storageKey, dataToSave);
    }
  }

  saveSettings() {
    settingsState.theme = normalizeThemeMode(settingsState.theme);
    settingsState.instructions = (settingsState.instructions ?? [])
      .map(instruction => instruction.trim())
      .filter(instruction => instruction.length > 0);
    settingsState.webSearchSearxngEndpoint = normalizeSearxngEndpoint(
      settingsState.webSearchSearxngEndpoint,
      defaultSettings.webSearchSearxngEndpoint,
    );

    // Push any newly entered draft API keys to the backend secret store.
    const secretUpdates: Partial<Record<SecretKey, string>> = {};
    if (settingsState.ollamaCloudApiKey?.trim()) {
      secretUpdates.ollama_cloud_api_key = settingsState.ollamaCloudApiKey.trim();
    }
    if (settingsState.serpapiApiKey?.trim()) {
      secretUpdates.serpapi_api_key = settingsState.serpapiApiKey.trim();
    }
    if (settingsState.printingThingiverseApiKey?.trim()) {
      secretUpdates.printing_thingiverse_api_key = settingsState.printingThingiverseApiKey.trim();
    }
    for (const provider of webSearchProviders) {
      const secretKey = getWebSearchSecretKey(provider);
      const draft = settingsState.webSearchApiKeys?.[provider];
      if (secretKey && typeof draft === 'string' && draft.trim()) {
        secretUpdates[secretKey] = draft.trim();
      }
    }
    for (const provider of cloudImageGenProviders) {
      const secretKey = getImageGenSecretKey(provider);
      const draft = settingsState.imageGenApiKeys?.[provider];
      if (secretKey && typeof draft === 'string' && draft.trim()) {
        secretUpdates[secretKey] = draft.trim();
      }
    }
    if (Object.keys(secretUpdates).length > 0) {
      void secretsService.saveSecrets(secretUpdates).then(ok => {
        if (!ok) return;
        if (secretUpdates.ollama_cloud_api_key) settingsState.ollamaCloudApiKey = '';
        if (secretUpdates.serpapi_api_key) settingsState.serpapiApiKey = '';
        if (secretUpdates.printing_thingiverse_api_key) settingsState.printingThingiverseApiKey = '';
        const nextDrafts = { ...settingsState.webSearchApiKeys };
        let changed = false;
        for (const provider of webSearchProviders) {
          const secretKey = getWebSearchSecretKey(provider);
          if (secretKey && secretUpdates[secretKey]) {
            nextDrafts[provider] = '';
            changed = true;
          }
        }
        if (changed) settingsState.webSearchApiKeys = nextDrafts;
        const nextImageDrafts = { ...settingsState.imageGenApiKeys };
        let imageDraftsChanged = false;
        for (const provider of cloudImageGenProviders) {
          const secretKey = getImageGenSecretKey(provider);
          if (secretKey && secretUpdates[secretKey]) {
            nextImageDrafts[provider] = '';
            imageDraftsChanged = true;
          }
        }
        if (imageDraftsChanged) settingsState.imageGenApiKeys = nextImageDrafts;
      });
    }

    this.persistNonSecretSettingsToStorage();
  }

  updateSetting<K extends keyof LocalMindSettings>(key: K, value: LocalMindSettings[K]) {
    if (key === 'theme') {
      const normalized = normalizeThemeMode(value);
      settingsState.theme = normalized;
      themeService.applyTheme(normalized);
      return;
    }
    settingsState[key] = value;
  }

  discardUnsavedChanges() {
    this.loadSettings();
  }
}

export const settingsService = new SettingsService();
export { settingsState };
