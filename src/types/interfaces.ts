import type { MapWidgetData } from '../utils/utility';

export interface CompactionMetadata {
  upToMessageId: string;
  compactedMessageCount: number;
  keptRecentMessageCount: number;
  originalTokens: number;
  summaryTokens: number;
  model: string;
  isCloudModel?: boolean;
  cost?: MessageCostBreakdown;
  createdAt: number;
  trigger: 'manual' | 'auto';
  previousCompactionId?: string;
}

export interface Message {
  id: string;
  conversationId?: string;
  role: Role;
  content: string;
  timestamp: number;
  modelUsed?: OllamaModel | null;
  generationStats?: MessageGenerationStats;
  tool_calls?: ToolCall[];
  parts?: MessagePart[];
  name?: string;
  thinking?: string;
  attachment?: MessageAttachment;
  attachments?: MessageAttachment[];
  images?: string[];
  stagedImages?: StagedImageInfo[];
  stagedFiles?: StagedFileInfo[];
  attachedFiles?: {
    name: string;
    size: number;
    type: string;
  }[];
  mapWidgets?: MapWidgetData[];
  hiddenContext?: string;
  workflowId?: string;
  workDurationMs?: number;
  isCompactionSummary?: boolean;
  compaction?: CompactionMetadata;
}

export interface WidgetAttachment {
  type: 'widget';
  id: string;
  title: string;
  subtitle?: string;
  html: string;
  css?: string;
  js?: string;
  height?: number;
  initialState?: Record<string, unknown>;
  state?: Record<string, unknown>;
  loadError?: string;
}

export interface DiffAttachment {
  type: 'diff';
  id: string;
  title: string;
  beforeLabel: string;
  afterLabel: string;
  before: string;
  after: string;
  language?: string;
  viewMode?: 'split' | 'unified';
  additions: number;
  deletions: number;
  hunkCount: number;
  isIdentical: boolean;
  truncated?: boolean;
}

export type ChartType =
  | 'bar'
  | 'horizontal_bar'
  | 'line'
  | 'area'
  | 'combo'
  | 'pie'
  | 'donut'
  | 'scatter'
  | 'bubble'
  | 'histogram'
  | 'boxplot'
  | 'heatmap'
  | 'waterfall'
  | 'funnel'
  | 'radar';

export type ChartValueFormat = 'number' | 'currency' | 'percent' | 'compact';

export interface ChartSeries {
  name: string;
  data: Array<number | null>;
  type?: 'bar' | 'line' | 'area';
  yAxis?: 'left' | 'right';
  color?: string;
  dashed?: boolean;
}

export interface ChartSlice {
  label: string;
  value: number;
  color?: string;
}

export interface ChartScatterPoint {
  x: number;
  y: number;
  size?: number;
  label?: string;
}

export interface ChartScatterSeries {
  name: string;
  points: ChartScatterPoint[];
  color?: string;
}

export interface ChartHistogramSeries {
  name: string;
  values: number[];
  color?: string;
}

export interface ChartBoxplotStats {
  min: number;
  q1: number;
  median: number;
  q3: number;
  max: number;
  mean?: number;
  count?: number;
  outliers?: number[];
}

export interface ChartBoxplotGroup {
  label: string;
  values?: number[];
  stats?: ChartBoxplotStats;
  color?: string;
}

export interface ChartHeatmapData {
  xLabels: string[];
  yLabels: string[];
  values: Array<Array<number | null>>;
  min?: number;
  max?: number;
}

export interface ChartWaterfallItem {
  label: string;
  value?: number;
  kind?: 'delta' | 'subtotal' | 'total';
}

export interface ChartReferenceLine {
  axis: 'x' | 'y' | 'y2';
  value: number | string;
  label?: string;
  color?: string;
}

export interface ChartComputedSummary {
  metrics: Array<{ label: string; value: string }>;
  regression?: {
    slope: number;
    intercept: number;
    rSquared: number;
    r: number;
    equation: string;
  };
}

export interface ChartAttachment {
  type: 'chart';
  id: string;
  chartType: ChartType;
  title: string;
  subtitle?: string;
  xLabel?: string;
  yLabel?: string;
  y2Label?: string;
  valueFormat?: ChartValueFormat;
  y2ValueFormat?: ChartValueFormat;
  currencySymbol?: string;
  unit?: string;
  y2Unit?: string;
  stacked?: boolean;
  smooth?: boolean;
  showValues?: boolean;
  showLegend?: boolean;
  showGrid?: boolean;
  showTrendline?: boolean;
  showKde?: boolean;
  bins?: number;
  colorScheme?: 'default' | 'sequential' | 'diverging';
  categories?: string[];
  series?: ChartSeries[];
  slices?: ChartSlice[];
  scatterSeries?: ChartScatterSeries[];
  histogramSeries?: ChartHistogramSeries[];
  boxplotGroups?: ChartBoxplotGroup[];
  heatmap?: ChartHeatmapData;
  waterfallItems?: ChartWaterfallItem[];
  referenceLines?: ChartReferenceLine[];
  sourceNote?: string;
  computedSummary?: ChartComputedSummary;
}

export type MathPlotType =
  | '2d_explicit'
  | '2d_parametric'
  | '2d_polar'
  | '2d_implicit'
  | '2d_vector_field'
  | '3d_surface'
  | '3d_parametric';

export type MathColormapName = 'viridis' | 'coolwarm' | 'plasma' | 'accent';

export interface MathPlotExpression {
  id: string;
  label: string;
  expr?: string;
  xExpr?: string;
  yExpr?: string;
  zExpr?: string;
  dxExpr?: string;
  dyExpr?: string;
  color: string;
  dashed?: boolean;
  latex?: string;
  simplified?: string;
  simplifiedLatex?: string;
  derivative?: string;
  derivativeLatex?: string;
  secondDerivative?: string;
  secondDerivativeLatex?: string;
  partialX?: string;
  partialXLatex?: string;
  partialY?: string;
  partialYLatex?: string;
}

export interface MathPlotParameter {
  name: string;
  value: number;
  min: number;
  max: number;
  step: number;
  label?: string;
}

export interface MathPlotPoint {
  x: number;
  y: number;
  z?: number;
  label?: string;
  color?: string;
}

export interface MathPlotKeyPoint {
  x: number;
  y: number;
  kind: 'root' | 'min' | 'max' | 'inflection' | 'intersection';
  expressionIndex: number;
  otherExpressionIndex?: number;
  label: string;
}

export interface MathPlotAnalysis {
  roots?: Array<{ x: number; expressionIndex: number; label: string }>;
  extrema?: Array<{ x: number; y: number; kind: 'min' | 'max'; expressionIndex: number; label: string }>;
  inflections?: Array<{ x: number; y: number; expressionIndex: number; label: string }>;
  intersections?: Array<{ x: number; y: number; expressions: [number, number] }>;
  integral?: { from: number; to: number; expressionIndex: number; value: number };
  tangent?: { at: number; y: number; slope: number; equation: string; expressionIndex: number };
  zStats?: {
    min: number;
    max: number;
    minAt?: [number, number];
    maxAt?: [number, number];
  };
}

export interface MathPlotAttachment {
  type: 'math-plot';
  id: string;
  plotType: MathPlotType;
  title: string;
  subtitle?: string;
  expressions: MathPlotExpression[];
  xRange: [number, number];
  yRange?: [number, number];
  zRange?: [number, number];
  tRange?: [number, number];
  uRange?: [number, number];
  vRange?: [number, number];
  xLabel?: string;
  yLabel?: string;
  zLabel?: string;
  equalAspect?: boolean;
  showGrid?: boolean;
  showDerivatives?: boolean;
  showSecondDerivatives?: boolean;
  showKeyPoints?: boolean;
  integral?: { from: number; to: number; expressionIndex?: number };
  tangent?: { at: number; expressionIndex?: number };
  points?: MathPlotPoint[];
  parameters?: MathPlotParameter[];
  resolution?: number;
  colormap?: MathColormapName;
  wireframe?: boolean;
  showContours?: boolean;
  camera?: { azimuth: number; elevation: number; zoom: number };
  analysis?: MathPlotAnalysis;
}

export interface CompressedImageMetadata {
  format: 'webp' | 'jpeg' | 'png';
  originalFormat?: string;
  originalBytes: number;
  compressedBytes: number;
  savedBytes: number;
  savedPercent: number;
  originalWidth: number;
  originalHeight: number;
  quality?: number;
  metadataStripped: boolean;
  targetSizeKb?: number;
  targetMet?: boolean;
}

export interface PdfAttachment {
  type: 'pdf';
  name: string;
  url: string;
  size?: string;
  sizeBytes?: number;
  pageCount?: number;
  storedFileName?: string;
}

export interface Model3DDimensionsMm {
  x: number;
  y: number;
  z: number;
}

export interface Model3DAttachment {
  type: 'model-3d';
  name: string;
  storedFileName?: string;
  url: string;
  extension: 'stl' | '3mf' | 'obj' | 'glb' | string;
  sizeBytes?: number;
  size?: string;
  dimensionsMm?: Model3DDimensionsMm;
  buildVolumeMm?: Model3DDimensionsMm;
  fitsBuildVolume?: boolean;
  fitsRotatedZ90?: boolean;
  triangleCount?: number;
  isWatertight?: boolean;
  volumeCm3?: number;
  estimatedWeightGrams?: {
    solid: number;
    typicalPrint: number;
  };
  filamentName?: string;
  mode?: 'relief' | 'lithophane' | 'coaster' | 'keychain';
}

export interface Model3DSearchResultItem {
  title: string;
  author: string;
  source: 'printables' | 'thingiverse' | 'web';
  sourceDomain?: string;
  thumbnailUrl?: string;
  pageUrl: string;
  license?: string;
  tags?: string[];
  downloads?: number;
  likes?: number;
}

export interface Model3DSearchAttachment {
  type: 'model-3d-search';
  query: string;
  sourcesUsed: string[];
  results: Model3DSearchResultItem[];
  warnings?: string[];
}

export interface MapAttachment {
  type: 'map';
  mapData: MapWidgetData;
}

export type MessageAttachment =
  | {
      type: 'diagram';
      title: string;
      mermaidCode: string;
    }
  | WidgetAttachment
  | DiffAttachment
  | ChartAttachment
  | MathPlotAttachment
  | {
      name: string;
      size?: string;
      url: string;
      type: 'generated-image';
      prompt?: string;
      modelName?: string;
      provider?: ImageGenProviderId;
      width?: number;
      height?: number;
      seed?: number;
      steps?: number;
      mode?: 'txt2img' | 'img2img' | 'ref_edit';
      strength?: number;
      costUsd?: number;
      compression?: CompressedImageMetadata;
    }
  | PdfAttachment
  | Model3DAttachment
  | Model3DSearchAttachment
  | MapAttachment;

export interface CloudModelPricing {
  model: string;
  inputPerMillion: number;
  cachedInputPerMillion?: number;
  outputPerMillion: number;
  source: 'ollama' | 'models.dev' | 'bundled' | 'custom';
  updatedAt: string;
}

export interface CustomCloudModelRate {
  inputPerMillion: number;
  cachedInputPerMillion?: number;
  outputPerMillion: number;
}

export interface MessageCostBreakdown {
  totalUsd: number;
  inputUsd: number;
  cachedInputUsd: number;
  outputUsd: number;
  cacheSavingsUsd: number;
  uncachedInputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  isEstimated: boolean;
  roundCount?: number;
  pricingSnapshot: {
    inputPerMillion: number;
    cachedInputPerMillion?: number;
    outputPerMillion: number;
    source: CloudModelPricing['source'];
  };
}

export interface OllamaCloudCreditBalance {
  included?: {
    balance_usd?: number;
    allowance_usd?: number;
    period?: {
      from: string;
      until: string;
    };
    session?: {
      remaining_percent: number;
      resets_at: string;
    };
    weekly?: {
      remaining_percent: number;
      resets_at: string;
    };
  };
  purchased?: {
    balance_usd: number;
  };
}

export interface OllamaCloudUsageBucket {
  from: string;
  until: string;
  partial?: boolean;
  request_count: number;
  usage_usd: number;
  input_tokens: number;
  cached_input_tokens: number;
  output_tokens: number;
}

export interface OllamaCloudUsage {
  range: '24h' | '7d' | '30d';
  scope: 'self' | 'team';
  granularity: 'hour' | 'day';
  from: string;
  until: string;
  totals: {
    request_count: number;
    usage_usd: number;
    input_tokens: number;
    cached_input_tokens: number;
    output_tokens: number;
  };
  buckets: OllamaCloudUsageBucket[];
}

export interface MessageGenerationStats {
  model: string;
  inputTokens?: number;
  cachedInputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
  speedTokensPerSecond?: number;
  speedIsEstimated?: boolean;
  totalDurationSeconds?: number;
  ttftSeconds?: number;
  toolSchemaCount: number;
  agentRounds: number;
  toolCalls: number;
  isCloudModel?: boolean;
  cost?: MessageCostBreakdown;
  workflowCost?: MessageCostBreakdown;
}

type Role = 'user' | 'assistant' | 'tool' | 'system';

export type ThinkingLevel = 'off' | 'low' | 'medium' | 'high';

export interface ToolCall {
  id?: string;
  function: {
    name: string;
    arguments: Record<string, any>;
  };
}

export type MessagePart =
  | { type: 'thinking'; content: string; durationMs?: number }
  | { type: 'text'; content: string }
  | { type: 'tool_call'; call: ToolCall }
  | { type: 'map'; mapData: MapWidgetData };

export interface AlertOptions {
  message: string;
  variant?: AlertVariant;
  icon?: string;
  duration?: number;
  closable?: boolean;
}

type AlertVariant = 'primary' | 'success' | 'neutral' | 'warning' | 'danger';

export interface OllamaModel {
  details: any;
  digest: string;
  formattedSize: string;
  label: string;
  model: string;
  modified_at: string;
  size: number;
  capabilities: string[];
  contextLength?: number;
  remote_host?: string;
  remote_model?: string;
  isCloud?: boolean;
}

export interface OllamaModelDetails {
  parent_model?: string;
  format?: string;
  family?: string;
  families?: string[];
  parameter_size?: string;
  quantization_level?: string;
}

export interface OllamaModelInfoResponse {
  license?: string;
  modelfile?: string;
  parameters?: string;
  template?: string;
  system?: string;
  details?: OllamaModelDetails;
  modelinfo?: Record<string, any>;
  capabilities?: string[];
}

export interface OllamaCatalogModel {
  slug: string;
  name: string;
  description: string;
  capabilities: string[];
  parameterPills: string[];
  hasLocal: boolean;
  hasCloud: boolean;
  cloudTags: string[];
  pulls?: string;
  tagCount?: number;
  updatedLabel?: string;
  url?: string;
}

export interface OllamaCatalogResponse {
  models: OllamaCatalogModel[];
  source: 'cache' | 'bundled';
  updatedAt: string | null;
  count: number;
}

export interface OllamaCatalogTag {
  name: string;
  tag: string;
  sizeLabel?: string;
  sizeBytes?: number;
  contextLength?: string;
  updatedLabel?: string;
  isCloud: boolean;
}

export interface OllamaCatalogTagsResponse {
  slug: string;
  tags: OllamaCatalogTag[];
  source: 'live' | 'fallback';
  warning?: string;
}

export interface Conversation {
  id: string;
  name: string;
  createdAt: number;
  updatedAt: number;
  isTemporary: boolean;
  projectId?: string | null;
}

export interface Project {
  id: string;
  name: string;
  createdAt: number;
  updatedAt: number;
}

export interface ProjectSource {
  id: string;
  projectId: string;
  type: 'file' | 'link' | 'text';
  title: string;
  content: string;
  url?: string;
  fileName?: string;
  fileType?: string;
  fileSize?: number;
  createdAt: number;
}

export interface AppSetting {
  key: string;
  value: any;
}

export interface Memory {
  id: string;
  content: string;
  createdAt: number;
}

export interface LocalMindState {
  conversations: Conversation[];
  projects: Project[];
  activeProjectSources: ProjectSource[];
  projectConversations: Conversation[];
  activeProjectId: string | null;
  activeConversationId: string | null;
  activeMessages: Message[];
  activeWorkflowId: string | null;
  activeWorkflowStartedAt: number | null;
  isGenerating: boolean;
  isCompacting: boolean;
  isLoadingConversation: boolean;
  isTemporaryChat: boolean;
}

export interface LocalMindSettings {
  language: string;
  defaultUnitSystem: UnitSystem;
  desktopNotificationsEnabled: boolean;
  sendMessageShortcut: SendMessageShortcut;
  geolocationEnabled: boolean;
  interactiveWidgetsEnabled: boolean;
  pdfGenerationEnabled: boolean;
  pdfBrowserPath: string;
  showCloudPrivacyBadge: boolean;
  snowfallMode: SnowfallMode;
  snowfallDensity: number;
  defaultModel: string;
  theme: 'System' | 'Light' | 'Dark';
  temperature: number;
  top_p: number;
  top_k: number;
  contextWindow: number | null;
  maxTokens: number;
  autoCompactEnabled: boolean;
  autoCompactCloudEnabled: boolean;
  autoCompactThreshold: number;
  compactionModel: string;
  instructions: string[];
  accentColor: string;
  saveMemories: boolean;
  readMemories: boolean;
  thinkingLevel: ThinkingLevel;
  imageGenEnabled: boolean;
  imageGenProvider: ImageGenProviderId;
  imageGenCloudModels: Record<CloudImageGenProviderId, string>;
  imageGenApiKeys: Record<CloudImageGenProviderId, string>;
  defaultImageModel: string;
  unloadLlmBeforeImageGen: boolean;
  imageGenBackend: ImageGenBackendType;
  upscalerEnabled: boolean;
  defaultUpscaleScale: number;
  defaultUpscalerModel: string;
  upscalerTileSize: number;
  upscalerGpuId: string;
  upscalerOutputFormat: UpscalerOutputFormat;
  autoInstallUpscaler: boolean;
  codeExecutionEnabled: boolean;
  codeExecutionSandboxMode: CodeExecutionSandboxMode;
  allowPackageInstall: boolean;
  transcriptionModel: string;
  transcriptionLanguage: string;
  transcriptionDevice: TranscriptionDeviceType;
  transcriptionComputeType: TranscriptionComputeType;
  keepWhisperLoaded: boolean;
  defaultTtsVoice: string;
  webSearchProvider: WebSearchProviderId;
  webSearchApiKeys: Record<WebSearchProviderId, string>;
  webSearchSearxngEndpoint: string;
  webSearchIncludeAiAnswer: boolean;
  webSearchDepth: WebSearchDepth;
  webSearchMaxResults: number;
  webSearchTimeRange: WebSearchTimeRange;
  webSearchIncludeDomains: string;
  webSearchExcludeDomains: string;
  serpapiEnabled: boolean;
  serpapiApiKey: string;
  serpapiLensType: SerpApiLensType;
  serpapiLanguage: string;
  serpapiCountry: string;
  serpapiSafeSearch: SerpApiSafeSearch;
  serpapiMaxResults: number;
  serpapiNoCache: boolean;
  printingEnabled: boolean;
  printingBuildVolumeX: number;
  printingBuildVolumeY: number;
  printingBuildVolumeZ: number;
  printingNozzleDiameterMm: number;
  printingDefaultFilament: string;
  printingFilamentDensity: number;
  printingThingiverseApiKey: string;
  printingSlicerId: PrintingSlicerId;
  printingSlicerPath: string;
  printingSlicerFlatpakId: string;
  printingPrinterBrand: string;
  printingPrinterModel: string;
  printingMachineProfile: string;
  printingFilamentProfile: string;
  printingProcessProfile: string;
  ollamaCloudApiKey: string;
  blockLocalToolsOnCloud: boolean;
  showInlineMessageCost: boolean;
  customCloudPricing: Record<string, CustomCloudModelRate>;
  conversationCostWarningUsd: number;
}

export type UnitSystem = 'metric' | 'imperial';

export type PrintingSlicerId = 'auto' | 'orcaslicer' | 'bambustudio' | 'prusaslicer' | 'crealityprint' | 'cura' | '';

export type CodeExecutionSandboxMode = 'wasm' | 'auto' | 'container' | 'local';

export type SendMessageShortcut = 'enter' | 'ctrl_enter';

export type SnowfallMode = 'seasonal' | 'always' | 'off';

export type WebSearchProviderId = 'tavily' | 'brave' | 'serper' | 'searxng' | 'duckduckgo';
export type WebSearchDepth = 'basic' | 'advanced';
export type WebSearchTimeRange = 'any' | 'day' | 'week' | 'month' | 'year';

export type SerpApiLensType = 'all' | 'visual_matches' | 'exact_matches';
export type SerpApiSafeSearch = 'active' | 'off';

export interface SerpApiAccountInfo {
  status: 'success';
  accountStatus: string;
  planName: string;
  searchesPerMonth: number | null;
  thisMonthUsage: number | null;
  planSearchesLeft: number | null;
  extraCredits: number | null;
  totalSearchesLeft: number | null;
  hourlyRateLimit: number | null;
  renewalDate: string | null;
}

export interface SerpApiKnowledgeGraphEntry {
  title: string;
  subtitle?: string;
  type?: string;
  description?: string;
  link?: string;
  sourceName?: string;
  sourceLink?: string;
}

export interface SerpApiMatchItem {
  position: number;
  title: string;
  url: string;
  source?: string;
  domain?: string;
  thumbnail?: string;
  price?: string;
}

export interface SerpApiRelatedSearch {
  query: string;
  url?: string;
}

export interface SerpApiReverseImageResponse {
  status: 'success';
  provider: 'serpapi';
  engine: 'google_lens';
  searchType: SerpApiLensType;
  width: number;
  height: number;
  uploadedBytes: number;
  wasResized: boolean;
  knowledgeGraph: SerpApiKnowledgeGraphEntry[];
  exactMatches: SerpApiMatchItem[];
  visualMatches: SerpApiMatchItem[];
  relatedContent: string[];
  relatedSearches: SerpApiRelatedSearch[];
  googleLensUrl?: string;
  totalMatches: number;
}

export interface SearxngInstallProgress {
  status: 'idle' | 'installing' | 'completed' | 'error';
  stage: 'idle' | 'cloning' | 'creating_venv' | 'installing_deps' | 'configuring' | 'starting' | 'completed' | 'error';
  percent: number;
  message: string;
  error?: string | null;
}

export interface SearxngStatus {
  installed: boolean;
  running: boolean;
  instanceUrl: string;
  port: number;
  installPath: string;
  version: string | null;
  installedAt: string | null;
  installState: SearxngInstallProgress;
}

export interface TtsVoice {
  id: string;
  name: string;
  language: string;
  locale: string;
  gender: string;
  quality: string;
  sizeLabel: string;
  installed: boolean;
}

export interface TtsVoicesResponse {
  voices: TtsVoice[];
  voicesDir?: string;
  activeDownloads?: Record<string, TtsVoiceDownloadProgress>;
}

export interface TtsVoiceDownloadProgress {
  voiceId: string;
  stage: 'downloading' | 'completed' | 'error';
  fileIndex: number;
  totalFiles: number;
  fileName: string;
  percent: number;
  downloadedBytes: number;
  totalBytes: number;
  message: string;
  error?: string;
}

export type TranscriptionDeviceType = 'auto' | 'cuda' | 'cpu';

export type TranscriptionComputeType = 'auto' | 'int8_float16' | 'int8' | 'float16';

export interface WhisperDownloadProgress {
  modelId: string;
  stage: 'downloading' | 'completed' | 'error';
  message: string;
  error?: string;
}

export interface WhisperStatus {
  backendOnline: boolean;
  activeModel: string;
  actualDevice: 'cuda' | 'cpu';
  gpuName: string | null;
  computeType: string | null;
  fallbackReason: string | null;
  isLoaded: boolean;
  activeDownloads?: Record<string, WhisperDownloadProgress>;
}

export interface WhisperModelInfo {
  id: string;
  repoId: string;
  name: string;
  description: string;
  sizeLabel: string;
  vramLabel: string;
  speedTier: string;
  languages: string;
  recommended: boolean;
  installed: boolean;
  downloading?: boolean;
}

export interface OllamaActivePull {
  model: string;
  status: string;
  progress?: number;
  completed?: number;
  total?: number;
  error?: string;
}

export interface TranscribeResult {
  text: string;
  durationMs?: number;
  device?: string;
  model?: string;
}

export type ImageGenBackendType = 'auto' | 'cuda' | 'vulkan' | 'metal' | 'cpu';

export type CloudImageGenProviderId = 'openrouter' | 'openai' | 'gemini';
export type ImageGenProviderId = 'local_sdcpp' | CloudImageGenProviderId;

export interface ImageGenProviderInfo {
  id: ImageGenProviderId;
  name: string;
  isLocal: boolean;
  supportsRefEdit: boolean;
  secretKey: string | null;
  configured: boolean;
  last4: string;
  defaultModel: string;
}

export interface ImageGenCloudModel {
  id: string;
  name: string;
  supportsText2Img?: boolean;
  supportsRefEdit?: boolean;
}

export interface ImageGenCloudModelsResponse {
  provider: ImageGenProviderId;
  defaultModel: string;
  models: ImageGenCloudModel[];
}

export interface ImageGenInstallProgress {
  status: 'idle' | 'installing' | 'error';
  stage: 'fetching_release' | 'downloading' | 'extracting' | 'completed' | 'error' | 'idle';
  percent: number;
  message: string;
  downloadedBytes?: number;
  totalBytes?: number;
  error?: string | null;
}

export interface ImageGenModelDownloadProgress {
  modelId: string;
  stage: 'downloading' | 'completed' | 'error';
  fileIndex: number;
  totalFiles: number;
  fileName: string;
  percent: number;
  downloadedBytes: number;
  totalBytes: number;
  message: string;
  error?: string;
}

export interface ImageGenDriveInfo {
  id: string;
  label: string;
  volumeName: string;
  driveType: string;
  isAppDrive: boolean;
  writable?: boolean;
  storageRoot: string;
  freeBytes: number;
  totalBytes: number;
}

export interface ImageGenStorageStatus {
  selectedDrive: string;
  storageMode: 'default' | 'custom';
  storageRoot: string;
  installDir: string;
  modelsDir: string;
  generatedImagesDir: string;
  driveAvailable: boolean;
  driveFreeBytes: number;
  driveTotalBytes: number;
  engineSizeBytes: number;
  modelsSizeBytes: number;
  generatedImagesSizeBytes: number;
  totalUsedBytes: number;
  installedModelCount: number;
  hasInstalledData: boolean;
  drives: ImageGenDriveInfo[];
}

export interface ImageGenMoveProgress {
  status: 'moving' | 'completed' | 'error';
  stage: 'preparing' | 'copying' | 'verifying' | 'cleaning_up' | 'completed' | 'error';
  percent: number;
  currentItem: string;
  copiedBytes: number;
  totalBytes: number;
  message: string;
  error?: string | null;
}

export interface ImageGenEngineStatus {
  backendOnline: boolean;
  installed: boolean;
  version: string | null;
  backend: string | null;
  detectedBackend: ImageGenBackendType;
  availableBackends: ImageGenBackendType[];
  platform: string;
  installPath: string;
  repoUrl: string;
  storage?: ImageGenStorageStatus;
  installState: ImageGenInstallProgress;
  moveState?: ImageGenMoveProgress | null;
  activeDownloads?: Record<string, ImageGenModelDownloadProgress>;
}

export interface ImageGenModel {
  id: string;
  name: string;
  family: string;
  description: string;
  minVramGb: number;
  sizeLabel: string;
  estimatedSizeBytes: number;
  tags: string[];
  supportsText2Img?: boolean;
  supportsImg2Img?: boolean;
  supportsRefEdit?: boolean;
  defaultSteps: number;
  defaultCfg: number;
  defaultResolution: string;
  localPath?: string;
  installed: boolean;
  isCustom: boolean;
}

export interface ImageGenModelsResponse {
  models: ImageGenModel[];
  modelsDir: string;
  installedCount: number;
  activeDownloads?: Record<string, ImageGenModelDownloadProgress>;
}

export type ImageGenEditMode = 'auto' | 'img2img' | 'ref';

export interface ImageGenRequest {
  prompt: string;
  negative_prompt?: string;
  provider?: ImageGenProviderId;
  model_id?: string;
  width?: number;
  height?: number;
  aspect_ratio?: string;
  steps?: number;
  cfg_scale?: number;
  seed?: number;
  input_image?: string;
  reference_images?: string[];
  strength?: number;
  edit_mode?: ImageGenEditMode;
  unload_ollama?: boolean;
  ollama_model?: string;
  request_id?: string;
}

export interface ImageGenResult {
  imageId: string;
  fileName: string;
  imageUrl: string;
  prompt: string;
  modelId: string;
  modelName: string;
  provider?: ImageGenProviderId;
  width: number;
  height: number;
  steps?: number;
  seed?: number;
  mode?: 'txt2img' | 'img2img' | 'ref_edit';
  strength?: number;
  costUsd?: number;
}

export type UpscalerStyle = 'general' | 'artwork' | 'anime';

export type UpscalerOutputFormat = 'png' | 'jpg' | 'webp';

export interface StagedImageInfo {
  imageId: string;
  fileName: string;
  imageUrl?: string;
  width: number;
  height: number;
}

export type StagedFileCategory = 'text' | 'code' | 'document' | 'spreadsheet' | 'presentation' | 'ebook' | 'audio' | 'video' | 'model_3d';

export interface StagedFileInfo {
  fileId: string;
  fileName: string;
  originalName: string;
  fileUrl: string;
  extension: string;
  mimeType: string;
  category: StagedFileCategory;
  sizeBytes: number;
  lineCount?: number;
  pageCount?: number;
}

export interface UpscalerInstallProgress {
  status: 'idle' | 'installing' | 'error';
  stage: 'fetching_release' | 'downloading' | 'extracting' | 'downloading_models' | 'completed' | 'error' | 'idle';
  percent: number;
  message: string;
  downloadedBytes?: number;
  totalBytes?: number;
  error?: string | null;
}

export interface UpscalerGpuDevice {
  id: string;
  name: string;
  type: 'integrated' | 'discrete' | 'virtual' | 'cpu' | 'other';
}

export interface UpscalerStatus {
  backendOnline: boolean;
  installed: boolean;
  version: string | null;
  binaryPath: string | null;
  installPath: string;
  repoUrl: string;
  platform?: string;
  modelsDir?: string;
  gpus?: UpscalerGpuDevice[];
  installState: UpscalerInstallProgress;
  activeDownloads?: Record<string, UpscalerModelDownloadProgress>;
}

export interface UpscalerModel {
  id: string;
  name: string;
  description: string;
  style: UpscalerStyle;
  scale: number;
  bundled: boolean;
  sizeLabel: string;
  estimatedSizeBytes: number;
  tags: string[];
  installed: boolean;
  isCustom: boolean;
  source?: string;
  modelsDir?: string;
}

export interface UpscalerModelsResponse {
  models: UpscalerModel[];
  modelsDir: string;
  installedCount: number;
  activeDownloads?: Record<string, UpscalerModelDownloadProgress>;
}

export interface UpscalerModelDownloadProgress {
  modelId: string;
  stage: 'downloading' | 'completed' | 'error';
  fileIndex: number;
  totalFiles: number;
  fileName: string;
  percent: number;
  downloadedBytes: number;
  totalBytes: number;
  message: string;
  error?: string;
}

export interface UpscalerUploadResult {
  imageId: string;
  fileName: string;
  imageUrl: string;
  width: number;
  height: number;
}

export interface UpscaleImageRequest {
  source_image_id?: string;
  image_base64?: string;
  scale?: number;
  style?: UpscalerStyle;
  model_id?: string;
  default_model_id?: string;
  tile_size?: number;
  gpu_id?: string;
  output_format?: UpscalerOutputFormat;
  auto_install?: boolean;
  request_id?: string;
}

export interface UpscaleImageResult {
  imageId: string;
  fileName: string;
  imageUrl: string;
  modelName: string;
  originalWidth: number;
  originalHeight: number;
  width: number;
  height: number;
  scale: number;
}

export interface OllamaRunningModel {
  name: string;
  model: string;
  size: number;
  sizeVram: number;
  contextLength: number | null;
  expiresAt: string | null;
  family: string | null;
  parameterSize: string | null;
  quantizationLevel: string | null;
}

export interface OllamaStatusResponse {
  checkedAt: string;
  running: boolean;
  host: string;
  hostSource: 'OLLAMA_HOST' | 'default' | string;
  latencyMs: number | null;
  version: string | null;
  installedBinary: boolean;
  cliVersion: string | null;
  installedModelsCount: number | null;
  localModelsCount: number | null;
  cloudModelsCount: number | null;
  totalModelsSizeBytes: number | null;
  runningModelsCount: number;
  totalLoadedSizeBytes: number;
  totalVramBytes: number;
  runningModels: OllamaRunningModel[];
  error: string | null;
  warnings: string[];
  debug: {
    ollamaSdkVersion: string | null;
    env: Record<string, string>;
  };
}
