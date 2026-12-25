import { Component, h, Method, Prop, State, Watch } from '@stencil/core';
import { settingsService, settingsState } from '../../../services/settings.service';
import { ollamaService } from '../../../services/ollama.service';
import { t } from '../../../services/i18n.service';
import { LocalMindSettings } from '../../../types/interfaces';
import { extractModelInfoMaxContext, formatCompactTokens, parseModelParameters, ParsedModelParameters } from '../../../utils/context-window';
import { AUTO_COMPACT_THRESHOLD_OPTIONS, DEFAULT_AUTO_COMPACT_THRESHOLD } from '../../../utils/compaction';
import { cloudPricingService, cloudPricingState } from '../../../services/cloud-pricing.service';
import { formatRateCompact, isCloudModelName } from '../../../utils/cloud-cost';

interface ContextWindowOption {
  value: number;
  label: string;
  isCustom?: boolean;
}

interface ModelShowMetadata {
  model: string;
  defaults: ParsedModelParameters;
  maxContextLength?: number;
}

const DEFAULT_CONTEXT_WINDOW = 32768;
const DEFAULT_TEMPERATURE = 0.8;
const DEFAULT_TOP_P = 0.9;
const DEFAULT_TOP_K = 40;
const DEFAULT_MAX_TOKENS = -1;
const DEFAULT_FINITE_MAX_TOKENS = 4096;
const TOP_K_SLIDER_MAX = 100;
const LARGE_CONTEXT_THRESHOLD = 16384;
const AUTO_CONTEXT_OPTION_VALUE = 'auto';
const ACTIVE_MODEL_OPTION_VALUE = '__active__';
const DEFAULT_AUTO_COMPACT_ENABLED = true;
const DEFAULT_AUTO_COMPACT_CLOUD_ENABLED = false;
const DEFAULT_COMPACTION_MODEL = '';

const CONTEXT_WINDOW_PRESETS: ReadonlyArray<{ value: number; label: string }> = [
  { value: 512, label: '512' },
  { value: 2048, label: '2,048' },
  { value: 4096, label: '4,096' },
  { value: 8192, label: '8,192' },
  { value: 16384, label: '16,384' },
  { value: 32768, label: '32,768' },
  { value: 65536, label: '65,536' },
  { value: 131072, label: '131,072' },
  { value: 262144, label: '262,144' },
  { value: 1048576, label: '1M (1,048,576)' },
];

function parseDecimalInRange(raw: string, min: number, max: number): number | null {
  const trimmed = raw.trim();
  if (!trimmed || trimmed === '-' || trimmed === '.' || !/^-?\d*(?:\.\d+)?$/.test(trimmed)) return null;
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed) || parsed < min || parsed > max) return null;
  return parsed;
}

function parseNonNegativeInt(raw: string): number | null {
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const parsed = Number.parseInt(trimmed, 10);
  if (!Number.isSafeInteger(parsed) || parsed < 0) return null;
  return parsed;
}

function parsePositiveInt(raw: string): number | null {
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const parsed = Number.parseInt(trimmed, 10);
  if (!Number.isSafeInteger(parsed) || parsed < 1) return null;
  return parsed;
}

function formatSliderDecimal(value: number): string {
  return Number(value.toFixed(2)).toString();
}

function isPositiveContextWindow(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

@Component({
  tag: 'localmind-settings-model',
  styleUrl: 'localmind-settings-model.css',
  shadow: true,
})
export class LocalMindSettingsModel {
  @Prop() models!: any[];
  @Prop() ollamaRunning!: boolean;

  @State() formValues: Partial<LocalMindSettings> = {};
  @State() temperatureInput: string = String(DEFAULT_TEMPERATURE);
  @State() topPInput: string = String(DEFAULT_TOP_P);
  @State() topKInput: string = String(DEFAULT_TOP_K);
  @State() maxTokensInput: string = String(DEFAULT_FINITE_MAX_TOKENS);
  @State() maxTokensUnlimited: boolean = true;
  @State() maxTokensError: string | null = null;
  @State() modelInfo: ModelShowMetadata | null = null;

  private lastFiniteMaxTokens: number = DEFAULT_FINITE_MAX_TOKENS;
  private preservedCustomContextWindow: number | null = null;
  private modelInfoRequestId = 0;
  private lastRequestedModel = '';
  private isDisconnected = false;

  modelsSelectEl?: HTMLElement & { value?: string };
  contextSelectEl?: HTMLElement & { value?: string };
  temperatureRangeEl?: HTMLElement & { value?: number };
  temperatureInputEl?: HTMLElement & { value?: string };
  topPRangeEl?: HTMLElement & { value?: number };
  topPInputEl?: HTMLElement & { value?: string };
  topKRangeEl?: HTMLElement & { value?: number };
  topKInputEl?: HTMLElement & { value?: string };
  maxTokensSwitchEl?: HTMLElement & { checked?: boolean };
  maxTokensInputEl?: HTMLElement & { value?: string };
  autoCompactSwitchEl?: HTMLElement & { checked?: boolean };
  autoCompactCloudSwitchEl?: HTMLElement & { checked?: boolean };
  autoCompactThresholdSelectEl?: HTMLElement & { value?: string };
  compactionModelSelectEl?: HTMLElement & { value?: string };

  private boundHandleModelChange = (event: any) => {
    const nextModel = event.target?.value ?? '';
    this.handleSettingChange('defaultModel', nextModel);
    void this.loadModelInfo(nextModel);
  };

  private boundHandleContextChange = (event: any) => {
    const raw = String(event.target?.value ?? AUTO_CONTEXT_OPTION_VALUE);
    if (raw === AUTO_CONTEXT_OPTION_VALUE || raw === '') {
      this.handleSettingChange('contextWindow', null);
      return;
    }
    const parsed = parsePositiveInt(raw);
    if (parsed !== null) {
      this.handleSettingChange('contextWindow', parsed);
    }
  };

  private boundHandleTempRange = (event: any) => this.handleRangeUpdate('temperature', event.target?.value, 0, 2);
  private boundHandleTempInput = (event: any) => this.handleDecimalInput('temperature', String(event.target?.value ?? ''), 0, 2);
  private boundHandleTempBlur = () => {
    const current = typeof this.formValues.temperature === 'number' && Number.isFinite(this.formValues.temperature) ? this.formValues.temperature : DEFAULT_TEMPERATURE;
    this.temperatureInput = String(current);
  };

  private boundHandleTopPRange = (event: any) => this.handleRangeUpdate('top_p', event.target?.value, 0, 1);
  private boundHandleTopPInput = (event: any) => this.handleDecimalInput('top_p', String(event.target?.value ?? ''), 0, 1);
  private boundHandleTopPBlur = () => {
    const current = typeof this.formValues.top_p === 'number' && Number.isFinite(this.formValues.top_p) ? this.formValues.top_p : DEFAULT_TOP_P;
    this.topPInput = String(current);
  };

  private boundHandleTopKRange = (event: any) => {
    const parsed = parseNonNegativeInt(String(event.target?.value ?? ''));
    if (parsed === null) return;
    this.topKInput = String(parsed);
    this.handleSettingChange('top_k', parsed);
  };
  private boundHandleTopKInput = (event: any) => {
    const raw = String(event.target?.value ?? '');
    this.topKInput = raw;
    const parsed = parseNonNegativeInt(raw);
    if (parsed !== null) {
      this.handleSettingChange('top_k', parsed);
    }
  };
  private boundHandleTopKBlur = () => {
    const current = typeof this.formValues.top_k === 'number' && Number.isInteger(this.formValues.top_k) && this.formValues.top_k >= 0 ? this.formValues.top_k : DEFAULT_TOP_K;
    this.topKInput = String(current);
  };

  private boundHandleUnlimitedChange = (event: any) => {
    const unlimited = Boolean(event.target?.checked);
    this.maxTokensUnlimited = unlimited;
    this.maxTokensError = null;
    if (unlimited) {
      this.handleSettingChange('maxTokens', -1);
    } else {
      const restored = this.lastFiniteMaxTokens >= 1 ? this.lastFiniteMaxTokens : DEFAULT_FINITE_MAX_TOKENS;
      this.maxTokensInput = String(restored);
      this.handleSettingChange('maxTokens', restored);
    }
  };

  private boundHandleMaxTokensInput = (event: any) => {
    const raw = String(event.target?.value ?? '');
    this.handleMaxTokensRawValue(raw);
  };

  private boundHandleAutoCompactChange = (event: any) => {
    this.handleSettingChange('autoCompactEnabled', Boolean(event.target?.checked));
  };

  private boundHandleAutoCompactCloudChange = (event: any) => {
    this.handleSettingChange('autoCompactCloudEnabled', Boolean(event.target?.checked));
  };

  private boundHandleAutoCompactThresholdChange = (event: any) => {
    const parsed = parsePositiveInt(String(event.target?.value ?? ''));
    if (parsed !== null && parsed >= 50 && parsed <= 95) {
      this.handleSettingChange('autoCompactThreshold', parsed);
    }
  };

  private boundHandleCompactionModelChange = (event: any) => {
    const raw = String(event.target?.value ?? ACTIVE_MODEL_OPTION_VALUE);
    this.handleSettingChange('compactionModel', raw === ACTIVE_MODEL_OPTION_VALUE ? '' : raw);
  };

  private bindElementEvents(current: HTMLElement | undefined, next: HTMLElement | undefined, bindings: ReadonlyArray<[string, EventListener]>): HTMLElement | undefined {
    if (current === next) return current;
    for (const [eventName, handler] of bindings) {
      current?.removeEventListener(eventName, handler);
      next?.addEventListener(eventName, handler);
    }
    return next;
  }

  disconnectedCallback() {
    this.isDisconnected = true;
    this.modelInfoRequestId++;
    this.bindElementEvents(this.modelsSelectEl, undefined, [['sl-change', this.boundHandleModelChange]]);
    this.bindElementEvents(this.contextSelectEl, undefined, [['sl-change', this.boundHandleContextChange]]);
    this.bindElementEvents(this.temperatureRangeEl, undefined, [
      ['sl-input', this.boundHandleTempRange],
      ['sl-change', this.boundHandleTempRange],
    ]);
    this.bindElementEvents(this.temperatureInputEl, undefined, [
      ['sl-input', this.boundHandleTempInput],
      ['sl-change', this.boundHandleTempInput],
      ['sl-blur', this.boundHandleTempBlur],
    ]);
    this.bindElementEvents(this.topPRangeEl, undefined, [
      ['sl-input', this.boundHandleTopPRange],
      ['sl-change', this.boundHandleTopPRange],
    ]);
    this.bindElementEvents(this.topPInputEl, undefined, [
      ['sl-input', this.boundHandleTopPInput],
      ['sl-change', this.boundHandleTopPInput],
      ['sl-blur', this.boundHandleTopPBlur],
    ]);
    this.bindElementEvents(this.topKRangeEl, undefined, [
      ['sl-input', this.boundHandleTopKRange],
      ['sl-change', this.boundHandleTopKRange],
    ]);
    this.bindElementEvents(this.topKInputEl, undefined, [
      ['sl-input', this.boundHandleTopKInput],
      ['sl-change', this.boundHandleTopKInput],
      ['sl-blur', this.boundHandleTopKBlur],
    ]);
    this.bindElementEvents(this.maxTokensSwitchEl, undefined, [['sl-change', this.boundHandleUnlimitedChange]]);
    this.bindElementEvents(this.maxTokensInputEl, undefined, [
      ['sl-input', this.boundHandleMaxTokensInput],
      ['sl-change', this.boundHandleMaxTokensInput],
    ]);
    this.bindElementEvents(this.autoCompactSwitchEl, undefined, [['sl-change', this.boundHandleAutoCompactChange]]);
    this.bindElementEvents(this.autoCompactCloudSwitchEl, undefined, [['sl-change', this.boundHandleAutoCompactCloudChange]]);
    this.bindElementEvents(this.autoCompactThresholdSelectEl, undefined, [['sl-change', this.boundHandleAutoCompactThresholdChange]]);
    this.bindElementEvents(this.compactionModelSelectEl, undefined, [['sl-change', this.boundHandleCompactionModelChange]]);
  }

  @Watch('ollamaRunning')
  handleOllamaRunningChange(running: boolean) {
    if (!running) {
      this.modelInfoRequestId++;
      this.lastRequestedModel = '';
      this.modelInfo = null;
      return;
    }
    void this.loadModelInfo(this.getCurrentModel());
  }

  @Watch('models')
  handleModelsChange() {
    if (!this.formValues.defaultModel && !settingsState.defaultModel && this.models?.length) {
      const firstModel = this.models[0].model;
      this.handleSettingChange('defaultModel', firstModel);
      void this.loadModelInfo(firstModel);
      return;
    }
    const currentModel = this.getCurrentModel();
    if (this.ollamaRunning && currentModel && currentModel !== this.lastRequestedModel) {
      void this.loadModelInfo(currentModel);
    }
  }

  componentWillLoad() {
    this.isDisconnected = false;
    if (!settingsState.defaultModel && this.models?.length) {
      settingsService.updateSetting('defaultModel', this.models[0].model);
    }

    const initialContextWindow =
      settingsState.contextWindow === null ? null : isPositiveContextWindow(settingsState.contextWindow) ? Math.floor(settingsState.contextWindow) : DEFAULT_CONTEXT_WINDOW;
    if (initialContextWindow !== null && !CONTEXT_WINDOW_PRESETS.some(preset => preset.value === initialContextWindow)) {
      this.preservedCustomContextWindow = initialContextWindow;
    }

    const initialTemp =
      typeof settingsState.temperature === 'number' && Number.isFinite(settingsState.temperature) && settingsState.temperature >= 0 && settingsState.temperature <= 2
        ? settingsState.temperature
        : DEFAULT_TEMPERATURE;
    const initialTopP =
      typeof settingsState.top_p === 'number' && Number.isFinite(settingsState.top_p) && settingsState.top_p >= 0 && settingsState.top_p <= 1 ? settingsState.top_p : DEFAULT_TOP_P;
    const initialTopK = typeof settingsState.top_k === 'number' && Number.isInteger(settingsState.top_k) && settingsState.top_k >= 0 ? settingsState.top_k : DEFAULT_TOP_K;
    const initialMaxTokens =
      typeof settingsState.maxTokens === 'number' && Number.isInteger(settingsState.maxTokens) && (settingsState.maxTokens === -1 || settingsState.maxTokens >= 1)
        ? settingsState.maxTokens
        : DEFAULT_MAX_TOKENS;

    this.maxTokensUnlimited = initialMaxTokens === -1;
    this.lastFiniteMaxTokens = initialMaxTokens >= 1 ? initialMaxTokens : DEFAULT_FINITE_MAX_TOKENS;

    this.temperatureInput = String(initialTemp);
    this.topPInput = String(initialTopP);
    this.topKInput = String(initialTopK);
    this.maxTokensInput = String(this.lastFiniteMaxTokens);
    this.maxTokensError = null;

    this.formValues = {
      defaultModel: settingsState.defaultModel || '',
      contextWindow: initialContextWindow,
      temperature: initialTemp,
      top_p: initialTopP,
      top_k: initialTopK,
      maxTokens: initialMaxTokens,
      autoCompactEnabled: typeof settingsState.autoCompactEnabled === 'boolean' ? settingsState.autoCompactEnabled : DEFAULT_AUTO_COMPACT_ENABLED,
      autoCompactCloudEnabled: typeof settingsState.autoCompactCloudEnabled === 'boolean' ? settingsState.autoCompactCloudEnabled : DEFAULT_AUTO_COMPACT_CLOUD_ENABLED,
      autoCompactThreshold:
        typeof settingsState.autoCompactThreshold === 'number' &&
        Number.isFinite(settingsState.autoCompactThreshold) &&
        settingsState.autoCompactThreshold >= 50 &&
        settingsState.autoCompactThreshold <= 95
          ? Math.round(settingsState.autoCompactThreshold)
          : DEFAULT_AUTO_COMPACT_THRESHOLD,
      compactionModel: typeof settingsState.compactionModel === 'string' ? settingsState.compactionModel.trim() : DEFAULT_COMPACTION_MODEL,
    };

    void this.loadModelInfo(this.formValues.defaultModel || '');
  }

  private getCurrentModel(): string {
    return this.formValues.defaultModel || settingsState.defaultModel || '';
  }

  private async loadModelInfo(modelName: string) {
    const trimmed = modelName.trim();
    if (!this.ollamaRunning || !trimmed) {
      this.modelInfoRequestId++;
      this.lastRequestedModel = '';
      this.modelInfo = null;
      return;
    }
    if (trimmed === this.lastRequestedModel && this.modelInfo?.model === trimmed) {
      return;
    }

    const requestId = ++this.modelInfoRequestId;
    this.lastRequestedModel = trimmed;
    this.modelInfo = null;

    try {
      const info = await ollamaService.getModelInfo(trimmed);
      if (this.isDisconnected || requestId !== this.modelInfoRequestId) return;
      if (!info) {
        this.modelInfo = null;
        return;
      }
      this.modelInfo = {
        model: trimmed,
        defaults: parseModelParameters(info.parameters),
        maxContextLength: extractModelInfoMaxContext(info),
      };
    } catch {
      if (this.isDisconnected || requestId !== this.modelInfoRequestId) return;
      this.modelInfo = null;
    }
  }

  private handleRangeUpdate(key: 'temperature' | 'top_p', rawValue: unknown, min: number, max: number) {
    const parsed = parseDecimalInRange(String(rawValue ?? ''), min, max);
    if (parsed === null) return;
    const rounded = Number(parsed.toFixed(2));
    const formatted = formatSliderDecimal(rounded);
    if (key === 'temperature') {
      this.temperatureInput = formatted;
    } else {
      this.topPInput = formatted;
    }
    this.handleSettingChange(key, rounded);
  }

  private handleDecimalInput(key: 'temperature' | 'top_p', raw: string, min: number, max: number) {
    if (key === 'temperature') {
      this.temperatureInput = raw;
    } else {
      this.topPInput = raw;
    }
    const parsed = parseDecimalInRange(raw, min, max);
    if (parsed !== null) {
      this.handleSettingChange(key, parsed);
    }
  }

  private handleMaxTokensRawValue(raw: string) {
    this.maxTokensInput = raw;
    const parsed = parsePositiveInt(raw);
    if (parsed === null) {
      this.maxTokensError = 'Enter a whole number of at least 1.';
      return;
    }
    this.maxTokensError = null;
    this.lastFiniteMaxTokens = parsed;
    this.handleSettingChange('maxTokens', parsed);
  }

  private getModelMeta(model: any): string {
    if (isCloudModelName(model.model, model)) {
      void cloudPricingState.pricingMap;
      const rate = cloudPricingService.resolvePricingForModel(model.model);
      return rate ? `Cloud · ${formatRateCompact(rate)}` : 'Cloud';
    }
    return model.formattedSize || '';
  }

  private getContextWindowOptions(currentContextWindow: number | null): ContextWindowOption[] {
    const options: ContextWindowOption[] = CONTEXT_WINDOW_PRESETS.map(preset => ({ ...preset }));
    const customValues = new Set<number>();
    if (this.preservedCustomContextWindow !== null && !options.some(option => option.value === this.preservedCustomContextWindow)) {
      customValues.add(this.preservedCustomContextWindow);
    }
    if (currentContextWindow !== null && !options.some(option => option.value === currentContextWindow)) {
      customValues.add(currentContextWindow);
    }

    customValues.forEach(customValue => {
      options.push({ value: customValue, label: customValue.toLocaleString('en-US'), isCustom: true });
    });
    options.sort((a, b) => a.value - b.value);
    return options;
  }

  handleSettingChange<K extends keyof LocalMindSettings>(key: K, value: LocalMindSettings[K]) {
    this.formValues = { ...this.formValues, [key]: value };
    settingsService.updateSetting(key, value);
  }

  @Method()
  async commitCurrentValues() {
    const rawContext = this.contextSelectEl?.value;
    let contextWindow: number | null;
    if (rawContext === AUTO_CONTEXT_OPTION_VALUE) {
      contextWindow = null;
    } else if (typeof rawContext === 'string' && rawContext.trim()) {
      contextWindow = parsePositiveInt(rawContext) ?? this.formValues.contextWindow ?? null;
    } else {
      contextWindow = this.formValues.contextWindow !== undefined ? this.formValues.contextWindow : (settingsState.contextWindow ?? null);
    }

    const tempFallback = typeof this.formValues.temperature === 'number' && Number.isFinite(this.formValues.temperature) ? this.formValues.temperature : DEFAULT_TEMPERATURE;
    const temperature = parseDecimalInRange(String(this.temperatureInputEl?.value ?? this.temperatureInput), 0, 2) ?? tempFallback;

    const topPFallback = typeof this.formValues.top_p === 'number' && Number.isFinite(this.formValues.top_p) ? this.formValues.top_p : DEFAULT_TOP_P;
    const top_p = parseDecimalInRange(String(this.topPInputEl?.value ?? this.topPInput), 0, 1) ?? topPFallback;

    const topKFallback = typeof this.formValues.top_k === 'number' && Number.isInteger(this.formValues.top_k) && this.formValues.top_k >= 0 ? this.formValues.top_k : DEFAULT_TOP_K;
    const top_k = parseNonNegativeInt(String(this.topKInputEl?.value ?? this.topKInput)) ?? topKFallback;

    const unlimited = this.maxTokensSwitchEl?.checked ?? this.maxTokensUnlimited;
    let maxTokens: number;
    if (unlimited) {
      maxTokens = -1;
      this.maxTokensError = null;
    } else {
      const parsedMaxTokens = parsePositiveInt(String(this.maxTokensInputEl?.value ?? this.maxTokensInput));
      if (parsedMaxTokens !== null) {
        maxTokens = parsedMaxTokens;
        this.lastFiniteMaxTokens = parsedMaxTokens;
        this.maxTokensError = null;
      } else {
        maxTokens = this.lastFiniteMaxTokens >= 1 ? this.lastFiniteMaxTokens : DEFAULT_FINITE_MAX_TOKENS;
        this.maxTokensInput = String(maxTokens);
        this.maxTokensError = null;
      }
    }

    this.maxTokensUnlimited = unlimited;
    this.temperatureInput = String(temperature);
    this.topPInput = String(top_p);
    this.topKInput = String(top_k);

    const autoCompactEnabled =
      this.autoCompactSwitchEl?.checked ?? this.formValues.autoCompactEnabled ?? settingsState.autoCompactEnabled ?? DEFAULT_AUTO_COMPACT_ENABLED;
    const autoCompactCloudEnabled =
      this.autoCompactCloudSwitchEl?.checked ??
      this.formValues.autoCompactCloudEnabled ??
      settingsState.autoCompactCloudEnabled ??
      DEFAULT_AUTO_COMPACT_CLOUD_ENABLED;
    const rawThreshold = this.autoCompactThresholdSelectEl?.value;
    const parsedThreshold = typeof rawThreshold === 'string' && rawThreshold.trim() ? parsePositiveInt(rawThreshold) : null;
    const autoCompactThreshold =
      parsedThreshold !== null && parsedThreshold >= 50 && parsedThreshold <= 95
        ? parsedThreshold
        : (this.formValues.autoCompactThreshold ?? settingsState.autoCompactThreshold ?? DEFAULT_AUTO_COMPACT_THRESHOLD);
    const rawCompactionModel = this.compactionModelSelectEl?.value;
    const compactionModel =
      typeof rawCompactionModel === 'string'
        ? rawCompactionModel === ACTIVE_MODEL_OPTION_VALUE
          ? ''
          : rawCompactionModel.trim()
        : (this.formValues.compactionModel ?? settingsState.compactionModel ?? DEFAULT_COMPACTION_MODEL);

    const values: Partial<LocalMindSettings> = {
      defaultModel: this.modelsSelectEl?.value ?? this.formValues.defaultModel ?? settingsState.defaultModel ?? '',
      contextWindow,
      temperature,
      top_p,
      top_k,
      maxTokens,
      autoCompactEnabled,
      autoCompactCloudEnabled,
      autoCompactThreshold,
      compactionModel,
    };
    this.formValues = values;
    Object.entries(values).forEach(([key, value]) => {
      settingsService.updateSetting(key as keyof LocalMindSettings, value as never);
    });
    return values;
  }

  private handleResetParameter(
    key:
      | 'contextWindow'
      | 'temperature'
      | 'top_p'
      | 'top_k'
      | 'maxTokens'
      | 'autoCompactEnabled'
      | 'autoCompactCloudEnabled'
      | 'autoCompactThreshold'
      | 'compactionModel',
  ) {
    switch (key) {
      case 'contextWindow':
        this.handleSettingChange('contextWindow', DEFAULT_CONTEXT_WINDOW);
        break;
      case 'temperature':
        this.temperatureInput = String(DEFAULT_TEMPERATURE);
        this.handleSettingChange('temperature', DEFAULT_TEMPERATURE);
        break;
      case 'top_p':
        this.topPInput = String(DEFAULT_TOP_P);
        this.handleSettingChange('top_p', DEFAULT_TOP_P);
        break;
      case 'top_k':
        this.topKInput = String(DEFAULT_TOP_K);
        this.handleSettingChange('top_k', DEFAULT_TOP_K);
        break;
      case 'maxTokens':
        this.maxTokensUnlimited = true;
        this.maxTokensError = null;
        this.handleSettingChange('maxTokens', DEFAULT_MAX_TOKENS);
        break;
      case 'autoCompactEnabled':
        this.handleSettingChange('autoCompactEnabled', DEFAULT_AUTO_COMPACT_ENABLED);
        break;
      case 'autoCompactCloudEnabled':
        this.handleSettingChange('autoCompactCloudEnabled', DEFAULT_AUTO_COMPACT_CLOUD_ENABLED);
        break;
      case 'autoCompactThreshold':
        this.handleSettingChange('autoCompactThreshold', DEFAULT_AUTO_COMPACT_THRESHOLD);
        break;
      case 'compactionModel':
        this.handleSettingChange('compactionModel', DEFAULT_COMPACTION_MODEL);
        break;
    }
  }

  private renderResetButton(
    key:
      | 'contextWindow'
      | 'temperature'
      | 'top_p'
      | 'top_k'
      | 'maxTokens'
      | 'autoCompactEnabled'
      | 'autoCompactCloudEnabled'
      | 'autoCompactThreshold'
      | 'compactionModel',
  ) {
    return (
      <div class="reset-btn-slot">
        <sl-tooltip content="Reset to Default" placement="bottom">
          <sl-icon-button
            name="arrow-counterclockwise"
            label="Reset to Default"
            class="reset-default-btn"
            onClick={(event: MouseEvent) => {
              this.handleResetParameter(key);
              (event.currentTarget as HTMLElement | null)?.blur?.();
            }}
          ></sl-icon-button>
        </sl-tooltip>
      </div>
    );
  }

  private renderModelDefaultNote(text: string | null) {
    if (!text) return null;
    return <div class="model-default-note">{text}</div>;
  }

  render() {
    const locale = settingsState.language || 'English';
    const currentModel = this.getCurrentModel();
    const selectedModelObj = this.models?.find((model: any) => model.model === currentModel);
    const activeModelInfo = this.modelInfo?.model === currentModel ? this.modelInfo : null;
    const modelDefaults = activeModelInfo?.defaults ?? {};
    const modelMaxContext =
      activeModelInfo?.maxContextLength ??
      (!activeModelInfo && typeof selectedModelObj?.contextLength === 'number' && selectedModelObj.contextLength > 0 ? Math.floor(selectedModelObj.contextLength) : undefined);

    const currentContextWindow = this.formValues.contextWindow === undefined ? (settingsState.contextWindow ?? null) : this.formValues.contextWindow;
    const contextSelectValue = currentContextWindow === null ? AUTO_CONTEXT_OPTION_VALUE : String(currentContextWindow);
    const contextOptions = this.getContextWindowOptions(currentContextWindow);
    const hasDisabledContextOptions = modelMaxContext !== undefined && contextOptions.some(option => option.value > modelMaxContext);
    const selectedContextExceedsMax = modelMaxContext !== undefined && currentContextWindow !== null && currentContextWindow > modelMaxContext;
    const isLowContext = currentContextWindow === 512;
    const isLargeContext = currentContextWindow !== null && currentContextWindow >= LARGE_CONTEXT_THRESHOLD;

    const currentTemp = typeof this.formValues.temperature === 'number' && Number.isFinite(this.formValues.temperature) ? this.formValues.temperature : DEFAULT_TEMPERATURE;
    const currentTopP = typeof this.formValues.top_p === 'number' && Number.isFinite(this.formValues.top_p) ? this.formValues.top_p : DEFAULT_TOP_P;
    const currentTopK = typeof this.formValues.top_k === 'number' && Number.isInteger(this.formValues.top_k) && this.formValues.top_k >= 0 ? this.formValues.top_k : DEFAULT_TOP_K;
    const topKSliderValue = Math.min(TOP_K_SLIDER_MAX, currentTopK);

    const autoCompactEnabled = this.formValues.autoCompactEnabled ?? settingsState.autoCompactEnabled ?? DEFAULT_AUTO_COMPACT_ENABLED;
    const autoCompactCloudEnabled = this.formValues.autoCompactCloudEnabled ?? settingsState.autoCompactCloudEnabled ?? DEFAULT_AUTO_COMPACT_CLOUD_ENABLED;
    const autoCompactThreshold = this.formValues.autoCompactThreshold ?? settingsState.autoCompactThreshold ?? DEFAULT_AUTO_COMPACT_THRESHOLD;
    const thresholdOptions = Array.from(new Set([...AUTO_COMPACT_THRESHOLD_OPTIONS, autoCompactThreshold])).sort((a, b) => a - b);
    const compactionModel = (this.formValues.compactionModel ?? settingsState.compactionModel ?? DEFAULT_COMPACTION_MODEL).trim();
    const compactionModelObj = compactionModel ? this.models?.find((model: any) => model.model === compactionModel) : undefined;
    const compactionModelMissing = Boolean(compactionModel && this.ollamaRunning && this.models?.length && !compactionModelObj);
    const compactionSelectValue = compactionModel || ACTIVE_MODEL_OPTION_VALUE;

    const contextDefaultParts: string[] = [];
    if (modelDefaults.num_ctx !== undefined) {
      contextDefaultParts.push(`Model default: ${modelDefaults.num_ctx.toLocaleString('en-US')}`);
    }
    if (modelMaxContext !== undefined) {
      contextDefaultParts.push(`Max context: ${modelMaxContext.toLocaleString('en-US')} (${formatCompactTokens(modelMaxContext)})`);
    }
    const contextDefaultNote = contextDefaultParts.length > 0 ? contextDefaultParts.join(' · ') : null;
    const tempDefaultNote = modelDefaults.temperature !== undefined ? `Model default: ${modelDefaults.temperature}` : null;
    const topPDefaultNote = modelDefaults.top_p !== undefined ? `Model default: ${modelDefaults.top_p}` : null;
    const topKDefaultNote = modelDefaults.top_k !== undefined ? `Model default: ${modelDefaults.top_k}` : null;
    const maxTokensDefaultNote =
      modelDefaults.num_predict !== undefined
        ? modelDefaults.num_predict === -1
          ? 'Model default: Unlimited (-1)'
          : `Model default: ${modelDefaults.num_predict.toLocaleString('en-US')}`
        : null;

    return (
      <div class="settings-section">
        <div class="settings-header">{t('tabModel', locale)}</div>
        <div class="settings-grid">
          <div class="setting-row">
            <div class="setting-card">
            <div class="setting-info">
              <div class="setting-title">{t('settingTitleDefaultModel', locale)}</div>
              <div class="setting-description">{t('settingDescriptionDefaultModel', locale)}</div>
            </div>
            <div class="setting-control">
              <sl-select
                class="models-dropdown"
                value={currentModel}
                ref={(el: any) => (this.modelsSelectEl = this.bindElementEvents(this.modelsSelectEl, el as HTMLElement | undefined, [['sl-change', this.boundHandleModelChange]]))}
                placement="bottom"
                disabled={!this.models || !this.ollamaRunning}
              >
                <div slot="prefix" class="selected-value-display">
                  <span class="selected-name">{selectedModelObj?.model || currentModel || 'Choose a model'}</span>
                  {selectedModelObj && <span class="selected-divider">|</span>}
                  {selectedModelObj && <span class="selected-size">{this.getModelMeta(selectedModelObj)}</span>}
                </div>

                {this.models?.map((model: any) => (
                  <sl-option key={model.model} value={model.model}>
                    <div class="dropdown-option">
                      <span class="dropdown-option-label">{model.model}</span>
                      <span class="dropdown-option-size">{this.getModelMeta(model)}</span>
                    </div>
                  </sl-option>
                ))}
              </sl-select>
            </div>
          </div>
          <div class="reset-btn-slot reset-btn-spacer" aria-hidden="true"></div>
          </div>
          <div class="setting-row">
          <div class="setting-card">
            <div class="setting-info">
              <div class="setting-title">
                {t('settingTitleContextLength', locale)}
                <code class="setting-param">num_ctx</code>
              </div>
              <div class="setting-description">{t('settingDescriptionContextLength', locale)}</div>
              {this.renderModelDefaultNote(contextDefaultNote)}
            </div>
            <div class="setting-control">
              <sl-select
                class="param-select"
                value={contextSelectValue}
                placement="bottom"
                ref={(el: any) =>
                  (this.contextSelectEl = this.bindElementEvents(this.contextSelectEl, el as HTMLElement | undefined, [['sl-change', this.boundHandleContextChange]]))
                }
              >
                <sl-option value={AUTO_CONTEXT_OPTION_VALUE}>Auto (Ollama Default)</sl-option>
                {contextOptions.map(option => {
                  const exceedsMax = modelMaxContext !== undefined && option.value > modelMaxContext;
                  const isSelected = currentContextWindow === option.value;
                  const badgeText = exceedsMax && option.isCustom ? 'Custom · Exceeds max' : exceedsMax ? 'Exceeds max' : option.isCustom ? 'Custom' : '';
                  return (
                    <sl-option key={String(option.value)} value={String(option.value)} disabled={exceedsMax && !isSelected}>
                      {option.label}
                      {badgeText && (
                        <span slot="suffix" class={{ 'option-badge': true, 'option-badge-warning': exceedsMax }}>
                          {badgeText}
                        </span>
                      )}
                    </sl-option>
                  );
                })}
              </sl-select>
              {isLowContext && (
                <div class="setting-feedback warning">
                  <sl-icon name="exclamation-triangle" aria-hidden="true"></sl-icon>
                  <span>May truncate the system prompt, tools, and chat history.</span>
                </div>
              )}
              {isLargeContext && (
                <div class="setting-feedback warning">
                  <sl-icon name="exclamation-triangle" aria-hidden="true"></sl-icon>
                  <span>Uses significantly more VRAM; changing this reloads the model.</span>
                </div>
              )}
              {selectedContextExceedsMax && (
                <div class="setting-feedback warning">
                  <sl-icon name="info-circle" aria-hidden="true"></sl-icon>
                  <span>
                    Saved value ({currentContextWindow!.toLocaleString('en-US')}) exceeds {currentModel}'s reported max context_length ({modelMaxContext!.toLocaleString('en-US')}).
                  </span>
                </div>
              )}
              {!selectedContextExceedsMax && hasDisabledContextOptions && (
                <div class="setting-feedback subtle">
                  Options above {modelMaxContext!.toLocaleString('en-US')} are disabled because {currentModel} reports a max context_length of{' '}
                  {modelMaxContext!.toLocaleString('en-US')}.
                </div>
              )}
            </div>
          </div>
          {this.renderResetButton('contextWindow')}
          </div>
          <div class="setting-row">
          <div class="setting-card">
            <div class="setting-info">
              <div class="setting-title">
                {t('settingTitleTemperature', locale)}
                <code class="setting-param">temperature</code>
              </div>
              <div class="setting-description">{t('settingDescriptionTemperature', locale)}</div>
              <div class="setting-hint">
                <code>0</code> = deterministic/greedy (can cause repetition loops on thinking models); higher = more creative.
              </div>
              {this.renderModelDefaultNote(tempDefaultNote)}
            </div>
            <div class="setting-control">
              <div class="slider-control">
                <div class="slider-track-wrap">
                  <sl-range
                    class="param-range"
                    min={0}
                    max={2}
                    step={0.01}
                    value={currentTemp}
                    tooltip="none"
                    aria-label="Temperature slider"
                    ref={(el: any) =>
                      (this.temperatureRangeEl = this.bindElementEvents(this.temperatureRangeEl, el as HTMLElement | undefined, [
                        ['sl-input', this.boundHandleTempRange],
                        ['sl-change', this.boundHandleTempRange],
                      ]))
                    }
                  ></sl-range>
                  <div class="slider-bounds" aria-hidden="true">
                    <span>0</span>
                    <span>2</span>
                  </div>
                </div>
                <sl-input
                  class="param-number-input"
                  type="number"
                  min="0"
                  max="2"
                  step="0.01"
                  value={this.temperatureInput}
                  aria-label="Temperature value"
                  ref={(el: any) =>
                    (this.temperatureInputEl = this.bindElementEvents(this.temperatureInputEl, el as HTMLElement | undefined, [
                      ['sl-input', this.boundHandleTempInput],
                      ['sl-change', this.boundHandleTempInput],
                      ['sl-blur', this.boundHandleTempBlur],
                    ]))
                  }
                ></sl-input>
              </div>
            </div>
          </div>
          {this.renderResetButton('temperature')}
          </div>
          <div class="setting-row">
          <div class="setting-card">
            <div class="setting-info">
              <div class="setting-title">
                {t('settingTitleTopP', locale)}
                <code class="setting-param">top_p</code>
              </div>
              <div class="setting-description">{t('settingDescriptionTopP', locale)}</div>
              <div class="setting-hint">
                <code>1.0</code> = disabled; <code>0</code> narrows to the top token only.
              </div>
              {this.renderModelDefaultNote(topPDefaultNote)}
            </div>
            <div class="setting-control">
              <div class="slider-control">
                <div class="slider-track-wrap">
                  <sl-range
                    class="param-range"
                    min={0}
                    max={1}
                    step={0.01}
                    value={currentTopP}
                    tooltip="none"
                    aria-label="Top-p slider"
                    ref={(el: any) =>
                      (this.topPRangeEl = this.bindElementEvents(this.topPRangeEl, el as HTMLElement | undefined, [
                        ['sl-input', this.boundHandleTopPRange],
                        ['sl-change', this.boundHandleTopPRange],
                      ]))
                    }
                  ></sl-range>
                  <div class="slider-bounds" aria-hidden="true">
                    <span>0</span>
                    <span>1</span>
                  </div>
                </div>
                <sl-input
                  class="param-number-input"
                  type="number"
                  min="0"
                  max="1"
                  step="0.01"
                  value={this.topPInput}
                  aria-label="Top-p value"
                  ref={(el: any) =>
                    (this.topPInputEl = this.bindElementEvents(this.topPInputEl, el as HTMLElement | undefined, [
                      ['sl-input', this.boundHandleTopPInput],
                      ['sl-change', this.boundHandleTopPInput],
                      ['sl-blur', this.boundHandleTopPBlur],
                    ]))
                  }
                ></sl-input>
              </div>
            </div>
          </div>
          {this.renderResetButton('top_p')}
          </div>
          <div class="setting-row">
          <div class="setting-card">
            <div class="setting-info">
              <div class="setting-title">
                {t('settingTitleTopK', locale)}
                <code class="setting-param">top_k</code>
              </div>
              <div class="setting-description">{t('settingDescriptionTopK', locale)}</div>
              <div class="setting-hint">
                <code>0</code> = disabled; <code>1</code> = top token only.
              </div>
              {this.renderModelDefaultNote(topKDefaultNote)}
            </div>
            <div class="setting-control">
              <div class="slider-control">
                <div class="slider-track-wrap">
                  <sl-range
                    class="param-range"
                    min={0}
                    max={TOP_K_SLIDER_MAX}
                    step={1}
                    value={topKSliderValue}
                    tooltip="none"
                    aria-label="Top-k slider"
                    ref={(el: any) =>
                      (this.topKRangeEl = this.bindElementEvents(this.topKRangeEl, el as HTMLElement | undefined, [
                        ['sl-input', this.boundHandleTopKRange],
                        ['sl-change', this.boundHandleTopKRange],
                      ]))
                    }
                  ></sl-range>
                  <div class="slider-bounds" aria-hidden="true">
                    <span>0</span>
                    <span>{TOP_K_SLIDER_MAX}</span>
                  </div>
                </div>
                <sl-input
                  class="param-number-input"
                  type="number"
                  inputmode="numeric"
                  min="0"
                  step="1"
                  value={this.topKInput}
                  aria-label="Top-k value"
                  ref={(el: any) =>
                    (this.topKInputEl = this.bindElementEvents(this.topKInputEl, el as HTMLElement | undefined, [
                      ['sl-input', this.boundHandleTopKInput],
                      ['sl-change', this.boundHandleTopKInput],
                      ['sl-blur', this.boundHandleTopKBlur],
                    ]))
                  }
                ></sl-input>
              </div>
              {currentTopK > TOP_K_SLIDER_MAX && (
                <div class="setting-feedback subtle">
                  Value above {TOP_K_SLIDER_MAX} is preserved; slider rests at {TOP_K_SLIDER_MAX}.
                </div>
              )}
            </div>
          </div>
          {this.renderResetButton('top_k')}
          </div>
          <div class="setting-row">
          <div class="setting-card">
            <div class="setting-info">
              <div class="setting-title">
                {t('settingTitleMaxTokens', locale)}
                <code class="setting-param">num_predict</code>
              </div>
              <div class="setting-description">{t('settingDescriptionMaxTokens', locale)}</div>
              <div class="setting-hint">
                Counts output tokens only, including internal <code>{'<think>'}</code> tokens on reasoning models.
              </div>
              {this.renderModelDefaultNote(maxTokensDefaultNote)}
            </div>
            <div class="setting-control">
              <div class="output-length-control">
                {!this.maxTokensUnlimited && (
                  <sl-input
                    class={{ 'param-number-input': true, 'output-length-input': true, 'is-invalid': Boolean(this.maxTokensError) }}
                    type="number"
                    inputmode="numeric"
                    min="1"
                    step="1"
                    value={this.maxTokensInput}
                    aria-label="Output length tokens"
                    aria-invalid={this.maxTokensError ? 'true' : 'false'}
                    ref={(el: any) =>
                      (this.maxTokensInputEl = this.bindElementEvents(this.maxTokensInputEl, el as HTMLElement | undefined, [
                        ['sl-input', this.boundHandleMaxTokensInput],
                        ['sl-change', this.boundHandleMaxTokensInput],
                      ]))
                    }
                  ></sl-input>
                )}
                <sl-switch
                  class="unlimited-switch"
                  checked={this.maxTokensUnlimited}
                  ref={(el: any) =>
                    (this.maxTokensSwitchEl = this.bindElementEvents(this.maxTokensSwitchEl, el as HTMLElement | undefined, [['sl-change', this.boundHandleUnlimitedChange]]))
                  }
                >
                  Unlimited
                </sl-switch>
              </div>
              {!this.maxTokensUnlimited && this.maxTokensError && (
                <div class="setting-feedback error" role="alert">
                  <sl-icon name="exclamation-circle" aria-hidden="true"></sl-icon>
                  <span>{this.maxTokensError}</span>
                </div>
              )}
            </div>
          </div>
          {this.renderResetButton('maxTokens')}
          </div>
        </div>

        <div class="settings-subsection-header">{t('sectionCompaction', locale)}</div>
        <div class="settings-grid">
          <div class="setting-row">
            <div class="setting-card">
              <div class="setting-info">
                <div class="setting-title">{t('settingTitleAutoCompact', locale)}</div>
                <div class="setting-description">{t('settingDescriptionAutoCompact', locale)}</div>
                <div class="setting-hint">Older turns are summarized into a system note without deleting visible chat history.</div>
              </div>
              <div class="setting-control switch-control">
                <sl-switch
                  class="auto-compact-switch"
                  checked={autoCompactEnabled}
                  aria-label="Auto-compact for local models"
                  ref={(el: any) =>
                    (this.autoCompactSwitchEl = this.bindElementEvents(this.autoCompactSwitchEl, el as HTMLElement | undefined, [['sl-change', this.boundHandleAutoCompactChange]]))
                  }
                >
                  {autoCompactEnabled ? 'Enabled' : 'Disabled'}
                </sl-switch>
              </div>
            </div>
            {this.renderResetButton('autoCompactEnabled')}
          </div>

          <div class="setting-row">
            <div class="setting-card">
              <div class="setting-info">
                <div class="setting-title">{t('settingTitleAutoCompactCloud', locale)}</div>
                <div class="setting-description">{t('settingDescriptionAutoCompactCloud', locale)}</div>
                <div class="setting-hint">Off by default to avoid surprise billing — compacting makes an extra model call.</div>
              </div>
              <div class="setting-control switch-control">
                <sl-switch
                  class="auto-compact-cloud-switch"
                  checked={autoCompactCloudEnabled}
                  aria-label="Auto-compact for cloud models"
                  ref={(el: any) =>
                    (this.autoCompactCloudSwitchEl = this.bindElementEvents(this.autoCompactCloudSwitchEl, el as HTMLElement | undefined, [
                      ['sl-change', this.boundHandleAutoCompactCloudChange],
                    ]))
                  }
                >
                  {autoCompactCloudEnabled ? 'Enabled' : 'Disabled'}
                </sl-switch>
              </div>
            </div>
            {this.renderResetButton('autoCompactCloudEnabled')}
          </div>

          <div class="setting-row">
            <div class="setting-card">
              <div class="setting-info">
                <div class="setting-title">{t('settingTitleAutoCompactThreshold', locale)}</div>
                <div class="setting-description">{t('settingDescriptionAutoCompactThreshold', locale)}</div>
                <div class="setting-hint">The last 2 exchanges (up to ~20% of the context window) are kept verbatim.</div>
              </div>
              <div class="setting-control">
                <sl-select
                  class="threshold-select"
                  value={String(autoCompactThreshold)}
                  placement="bottom"
                  aria-label="Auto-compact threshold"
                  ref={(el: any) =>
                    (this.autoCompactThresholdSelectEl = this.bindElementEvents(this.autoCompactThresholdSelectEl, el as HTMLElement | undefined, [
                      ['sl-change', this.boundHandleAutoCompactThresholdChange],
                    ]))
                  }
                >
                  {thresholdOptions.map(threshold => (
                    <sl-option key={String(threshold)} value={String(threshold)}>
                      {threshold}%{threshold === DEFAULT_AUTO_COMPACT_THRESHOLD ? ' (Recommended)' : ''}
                    </sl-option>
                  ))}
                </sl-select>
              </div>
            </div>
            {this.renderResetButton('autoCompactThreshold')}
          </div>

          <div class="setting-row">
            <div class="setting-card">
              <div class="setting-info">
                <div class="setting-title">{t('settingTitleCompactionModel', locale)}</div>
                <div class="setting-description">{t('settingDescriptionCompactionModel', locale)}</div>
                <div class="setting-hint">Choosing a different local model may briefly load or swap it in VRAM.</div>
              </div>
              <div class="setting-control">
                <sl-select
                  class="compaction-model-select"
                  value={compactionSelectValue}
                  placement="bottom"
                  aria-label="Compaction model"
                  ref={(el: any) =>
                    (this.compactionModelSelectEl = this.bindElementEvents(this.compactionModelSelectEl, el as HTMLElement | undefined, [
                      ['sl-change', this.boundHandleCompactionModelChange],
                    ]))
                  }
                >
                  <sl-option value={ACTIVE_MODEL_OPTION_VALUE}>Use active chat model (default)</sl-option>
                  {this.models?.map((model: any) => (
                    <sl-option key={model.model} value={model.model}>
                      <div class="dropdown-option">
                        <span class="dropdown-option-label">{model.model}</span>
                        <span class="dropdown-option-size">{this.getModelMeta(model)}</span>
                      </div>
                    </sl-option>
                  ))}
                  {compactionModelMissing && (
                    <sl-option key={compactionModel} value={compactionModel} disabled>
                      {compactionModel}
                      <span slot="suffix" class="option-badge option-badge-warning">
                        Not installed
                      </span>
                    </sl-option>
                  )}
                </sl-select>
                {compactionModelMissing && (
                  <div class="setting-feedback warning">
                    <sl-icon name="info-circle" aria-hidden="true"></sl-icon>
                    <span>Saved model "{compactionModel}" is not installed; compaction will fall back to the active chat model.</span>
                  </div>
                )}
              </div>
            </div>
            {this.renderResetButton('compactionModel')}
          </div>
        </div>
      </div>
    );
  }
}
