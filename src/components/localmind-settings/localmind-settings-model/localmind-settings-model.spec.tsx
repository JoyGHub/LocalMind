import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { h } from '@stencil/core';
import { newSpecPage } from '@stencil/core/testing';
import type { LocalMindSettings, OllamaModelInfoResponse } from '../../../types/interfaces';

const mockSettingsState: Partial<LocalMindSettings> = {
  language: 'English',
  defaultModel: 'qwen3:8b',
  contextWindow: 32000,
  temperature: 0.8,
  top_p: 0.9,
  top_k: 40,
  maxTokens: 4096,
};

const mockUpdateSetting = jest.fn((key: keyof LocalMindSettings, value: any) => {
  (mockSettingsState as any)[key] = value;
});

const mockGetModelInfo = jest.fn<(model: string) => Promise<OllamaModelInfoResponse | null>>(async () => null);

jest.mock('../../../services/settings.service', () => ({
  settingsState: mockSettingsState,
  settingsService: {
    updateSetting: mockUpdateSetting,
  },
}));

jest.mock('../../../services/ollama.service', () => ({
  ollamaService: {
    getModelInfo: mockGetModelInfo,
  },
}));

jest.mock('../../../services/cloud-pricing.service', () => ({
  cloudPricingState: { pricingMap: {} },
  cloudPricingService: {
    resolvePricingForModel: jest.fn(() => null),
  },
}));

import { LocalMindSettingsModel } from './localmind-settings-model';
import { extractModelInfoMaxContext, parseModelParameters } from '../../../utils/context-window';

const sampleModels = [
  { model: 'qwen3:8b', formattedSize: '5.2 GB', contextLength: 32768 },
  { model: 'gemma3:12b', formattedSize: '8.1 GB', contextLength: 131072 },
];

async function createPage(props: { models?: any[]; ollamaRunning?: boolean } = {}) {
  const models = props.models ?? sampleModels;
  const ollamaRunning = props.ollamaRunning ?? true;
  const page = await newSpecPage({
    components: [LocalMindSettingsModel],
    template: () => <localmind-settings-model models={models} ollamaRunning={ollamaRunning}></localmind-settings-model>,
  });
  await page.waitForChanges();
  return page;
}

describe('localmind-settings-model helpers', () => {
  it('parses numeric generation defaults from Ollama parameters text', () => {
    const parsed = parseModelParameters(`
      stop            "<|im_end|>"
      temperature     0.6
      top_p           0.95
      top_k           0
      num_ctx         16384
      num_predict     -1
      repeat_penalty  1.1
    `);

    expect(parsed).toEqual({
      temperature: 0.6,
      top_p: 0.95,
      top_k: 0,
      num_ctx: 16384,
      num_predict: -1,
    });
  });

  it('extracts max context_length from modelinfo without falling back to parameters num_ctx', () => {
    expect(
      extractModelInfoMaxContext({
        modelinfo: { 'general.architecture': 'qwen3', 'qwen3.context_length': 40960 },
        parameters: 'num_ctx 8192',
      }),
    ).toBe(40960);

    expect(
      extractModelInfoMaxContext({
        parameters: 'num_ctx 8192',
      }),
    ).toBeUndefined();
  });
});

describe('localmind-settings-model', () => {
  beforeEach(() => {
    mockSettingsState.language = 'English';
    mockSettingsState.defaultModel = 'qwen3:8b';
    mockSettingsState.contextWindow = 32000;
    mockSettingsState.temperature = 0.8;
    mockSettingsState.top_p = 0.9;
    mockSettingsState.top_k = 40;
    mockSettingsState.maxTokens = 4096;
    mockSettingsState.autoCompactEnabled = true;
    mockSettingsState.autoCompactCloudEnabled = false;
    mockSettingsState.autoCompactThreshold = 80;
    mockSettingsState.compactionModel = '';
    mockUpdateSetting.mockClear();
    mockGetModelInfo.mockReset();
    mockGetModelInfo.mockResolvedValue(null);
  });

  it('renders the expected controls without per-parameter Auto or Reset buttons', async () => {
    const page = await createPage();
    const shadow = page.root!.shadowRoot!;

    expect(shadow.querySelectorAll('.setting-card')).toHaveLength(10);
    expect(shadow.querySelectorAll('sl-range')).toHaveLength(3);
    expect(shadow.querySelectorAll('sl-switch')).toHaveLength(3);
    expect(shadow.querySelectorAll('sl-icon-button.reset-default-btn')).toHaveLength(9);
    const rows = shadow.querySelectorAll('.setting-row');
    expect(rows[0].querySelector('sl-icon-button.reset-default-btn')).toBeNull();
    expect(shadow.querySelector('.setting-param')?.textContent).toBe('num_ctx');
    const paramCodes = Array.from(shadow.querySelectorAll('.setting-param')).map(el => el.textContent);
    expect(paramCodes).toEqual(['num_ctx', 'temperature', 'top_p', 'top_k', 'num_predict']);

    const bounds = Array.from(shadow.querySelectorAll('.slider-bounds')).map(el =>
      Array.from(el.querySelectorAll('span')).map(span => span.textContent),
    );
    expect(bounds).toEqual([
      ['0', '2'],
      ['0', '1'],
      ['0', '100'],
    ]);
  });

  it('shows all required num_ctx options, preserves custom saved values, and disables options above model max', async () => {
    mockSettingsState.contextWindow = 12288;
    mockGetModelInfo.mockResolvedValue({
      parameters: 'num_ctx 4096\ntemperature 0.7\ntop_p 0.85\ntop_k 20\nnum_predict 2048',
      modelinfo: { 'qwen3.context_length': 32768 },
    });

    const page = await newSpecPage({
      components: [LocalMindSettingsModel],
      template: () => <localmind-settings-model models={sampleModels} ollamaRunning={true}></localmind-settings-model>,
    });
    await page.waitForChanges();
    await Promise.resolve();
    await page.waitForChanges();

    const shadow = page.root!.shadowRoot!;
    const options = Array.from(shadow.querySelectorAll('sl-select.param-select sl-option'));
    const values = options.map(opt => opt.getAttribute('value'));

    expect(values).toEqual(['auto', '512', '2048', '4096', '8192', '12288', '16384', '32768', '65536', '131072', '262144', '1048576']);

    const optionLabels = options.map(opt => opt.childNodes[0]?.textContent?.trim());
    expect(optionLabels).toEqual([
      'Auto (Ollama Default)',
      '512',
      '2,048',
      '4,096',
      '8,192',
      '12,288',
      '16,384',
      '32,768',
      '65,536',
      '131,072',
      '262,144',
      '1M (1,048,576)',
    ]);

    const option1M = options.find(opt => opt.getAttribute('value') === '1048576')!;
    expect(option1M.hasAttribute('disabled')).toBe(true);
    const option64k = options.find(opt => opt.getAttribute('value') === '65536')!;
    expect(option64k.hasAttribute('disabled')).toBe(true);
    const option32k = options.find(opt => opt.getAttribute('value') === '32768')!;
    expect(option32k.hasAttribute('disabled')).toBe(false);

    const modelNotes = Array.from(shadow.querySelectorAll('.model-default-note')).map(el => el.textContent);
    expect(modelNotes).toEqual([
      'Model default: 4,096 · Max context: 32,768 (32.8k)',
      'Model default: 0.7',
      'Model default: 0.85',
      'Model default: 20',
      'Model default: 2,048',
    ]);
    expect(shadow.textContent).toContain('Options above 32,768 are disabled');
  });

  it('stores null when Auto (Ollama Default) is selected and displays contextual 512 / 16384+ warnings', async () => {
    mockSettingsState.contextWindow = 512;
    const page = await newSpecPage({
      components: [LocalMindSettingsModel],
      template: () => <localmind-settings-model models={sampleModels} ollamaRunning={true}></localmind-settings-model>,
    });

    const shadow = page.root!.shadowRoot!;
    expect(shadow.textContent).toContain('May truncate the system prompt, tools, and chat history.');

    const selectEl = shadow.querySelector('sl-select.param-select') as any;
    selectEl.value = '16384';
    selectEl.dispatchEvent(new CustomEvent('sl-change', { bubbles: true }));
    await page.waitForChanges();
    expect(mockUpdateSetting).toHaveBeenCalledWith('contextWindow', 16384);
    expect(shadow.textContent).toContain('Uses significantly more VRAM; changing this reloads the model.');

    selectEl.value = 'auto';
    selectEl.dispatchEvent(new CustomEvent('sl-change', { bubbles: true }));
    await page.waitForChanges();
    expect(mockUpdateSetting).toHaveBeenCalledWith('contextWindow', null);
    expect(mockSettingsState.contextWindow).toBeNull();
    expect(shadow.textContent).not.toContain('Uses significantly more VRAM');
    expect(shadow.textContent).not.toContain('May truncate the system prompt');
  });

  it('ignores stale getModelInfo responses when default model changes rapidly', async () => {
    let resolveFirst!: (value: OllamaModelInfoResponse | null) => void;
    let resolveSecond!: (value: OllamaModelInfoResponse | null) => void;
    mockGetModelInfo
      .mockImplementationOnce(() => new Promise(resolve => (resolveFirst = resolve)))
      .mockImplementationOnce(() => new Promise(resolve => (resolveSecond = resolve)));

    const page = await newSpecPage({
      components: [LocalMindSettingsModel],
      template: () => <localmind-settings-model models={sampleModels} ollamaRunning={true}></localmind-settings-model>,
    });

    const modelsSelect = page.root!.shadowRoot!.querySelector('sl-select.models-dropdown') as any;
    modelsSelect.value = 'gemma3:12b';
    modelsSelect.dispatchEvent(new CustomEvent('sl-change', { bubbles: true }));

    resolveSecond({ parameters: 'temperature 0.3', modelinfo: { 'gemma3.context_length': 131072 } });
    await Promise.resolve();
    await page.waitForChanges();

    resolveFirst({ parameters: 'temperature 1.9', modelinfo: { 'qwen3.context_length': 8192 } });
    await Promise.resolve();
    await page.waitForChanges();

    const text = page.root!.shadowRoot!.textContent ?? '';
    expect(text).toContain('Model default: 0.3');
    expect(text).not.toContain('Model default: 1.9');
  });

  it('preserves top_k values above 100 while resting the slider thumb at 100', async () => {
    const page = await newSpecPage({
      components: [LocalMindSettingsModel],
      template: () => <localmind-settings-model models={sampleModels} ollamaRunning={true}></localmind-settings-model>,
    });

    const shadow = page.root!.shadowRoot!;
    const topKInput = shadow.querySelector('sl-input[aria-label="Top-k value"]') as any;
    const topKRange = shadow.querySelector('sl-range[aria-label="Top-k slider"]') as any;

    topKInput.value = '250';
    topKInput.dispatchEvent(new CustomEvent('sl-input', { bubbles: true }));
    await page.waitForChanges();

    expect(mockSettingsState.top_k).toBe(250);
    expect(topKInput.value).toBe('250');
    expect(Number(topKRange.value ?? topKRange.getAttribute('value'))).toBe(100);

    const committed = await page.rootInstance.commitCurrentValues();
    expect(committed.top_k).toBe(250);
  });

  it('syncs temperature and top_p sliders with numeric inputs', async () => {
    const page = await newSpecPage({
      components: [LocalMindSettingsModel],
      template: () => <localmind-settings-model models={sampleModels} ollamaRunning={true}></localmind-settings-model>,
    });

    const shadow = page.root!.shadowRoot!;
    const tempRange = shadow.querySelector('sl-range[aria-label="Temperature slider"]') as any;
    const tempInput = shadow.querySelector('sl-input[aria-label="Temperature value"]') as any;
    const topPRange = shadow.querySelector('sl-range[aria-label="Top-p slider"]') as any;
    const topPInput = shadow.querySelector('sl-input[aria-label="Top-p value"]') as any;

    tempRange.value = 1.35;
    tempRange.dispatchEvent(new CustomEvent('sl-input', { bubbles: true }));
    topPInput.value = '0.42';
    topPInput.dispatchEvent(new CustomEvent('sl-input', { bubbles: true }));
    await page.waitForChanges();

    expect(mockSettingsState.temperature).toBe(1.35);
    expect(String(tempInput.value ?? tempInput.getAttribute('value'))).toBe('1.35');
    expect(mockSettingsState.top_p).toBe(0.42);
    expect(Number(topPRange.value ?? topPRange.getAttribute('value'))).toBe(0.42);
  });

  it('toggles Unlimited (-1) for num_predict and rejects invalid values without saving them', async () => {
    const page = await newSpecPage({
      components: [LocalMindSettingsModel],
      template: () => <localmind-settings-model models={sampleModels} ollamaRunning={true}></localmind-settings-model>,
    });

    const shadow = page.root!.shadowRoot!;
    const unlimitedSwitch = shadow.querySelector('sl-switch.unlimited-switch') as any;
    let maxTokensInput = shadow.querySelector('sl-input.output-length-input') as any;
    expect(maxTokensInput).not.toBeNull();

    for (const invalidValue of ['0', '-5', '12.5', '', 'abc']) {
      mockUpdateSetting.mockClear();
      maxTokensInput.value = invalidValue;
      maxTokensInput.dispatchEvent(new CustomEvent('sl-input', { bubbles: true }));
      await page.waitForChanges();

      expect(mockUpdateSetting).not.toHaveBeenCalled();
      expect(mockSettingsState.maxTokens).toBe(4096);
      expect(shadow.querySelector('.setting-feedback.error')).not.toBeNull();
    }

    // Committing while input is still invalid keeps the last valid positive integer.
    const committedWhileInvalid = await page.rootInstance.commitCurrentValues();
    expect(committedWhileInvalid.maxTokens).toBe(4096);
    expect(mockSettingsState.maxTokens).toBe(4096);

    // Valid large value with no artificial max is accepted.
    maxTokensInput = shadow.querySelector('sl-input.output-length-input') as any;
    maxTokensInput.value = '16384';
    maxTokensInput.dispatchEvent(new CustomEvent('sl-input', { bubbles: true }));
    await page.waitForChanges();
    expect(mockSettingsState.maxTokens).toBe(16384);
    expect(shadow.querySelector('.setting-feedback.error')).toBeNull();

    // Turning Unlimited ON hides input and stores -1.
    unlimitedSwitch.checked = true;
    unlimitedSwitch.dispatchEvent(new CustomEvent('sl-change', { bubbles: true }));
    await page.waitForChanges();
    expect(mockSettingsState.maxTokens).toBe(-1);
    expect(shadow.querySelector('sl-input.output-length-input')).toBeNull();

    // Turning Unlimited OFF restores the previous positive integer.
    unlimitedSwitch.checked = false;
    unlimitedSwitch.dispatchEvent(new CustomEvent('sl-change', { bubbles: true }));
    await page.waitForChanges();
    expect(mockSettingsState.maxTokens).toBe(16384);
    maxTokensInput = shadow.querySelector('sl-input.output-length-input') as any;
    expect(maxTokensInput).not.toBeNull();
    expect(maxTokensInput.getAttribute('value') ?? maxTokensInput.value).toBe('16384');
  });

  it('defaults to 32768 context window and unlimited output length (-1)', async () => {
    mockSettingsState.contextWindow = undefined;
    mockSettingsState.maxTokens = undefined;

    const page = await newSpecPage({
      components: [LocalMindSettingsModel],
      template: () => <localmind-settings-model models={sampleModels} ollamaRunning={true}></localmind-settings-model>,
    });

    const shadow = page.root!.shadowRoot!;
    const contextSelect = shadow.querySelector('sl-select.param-select') as any;
    const unlimitedSwitch = shadow.querySelector('sl-switch.unlimited-switch') as any;

    expect(String(contextSelect.value ?? contextSelect.getAttribute('value'))).toBe('32768');
    expect(unlimitedSwitch.hasAttribute('checked') || unlimitedSwitch.checked).toBe(true);
    expect(shadow.querySelector('sl-input.output-length-input')).toBeNull();

    unlimitedSwitch.checked = false;
    unlimitedSwitch.dispatchEvent(new CustomEvent('sl-change', { bubbles: true }));
    await page.waitForChanges();

    const maxTokensInput = shadow.querySelector('sl-input.output-length-input') as any;
    expect(maxTokensInput).not.toBeNull();
    expect(String(maxTokensInput.value ?? maxTokensInput.getAttribute('value'))).toBe('4096');
    expect(mockSettingsState.maxTokens).toBe(4096);
  });

  it('resets each parameter card to its default when Reset to Default is clicked', async () => {
    mockSettingsState.contextWindow = 65536;
    mockSettingsState.temperature = 1.6;
    mockSettingsState.top_p = 0.25;
    mockSettingsState.top_k = 200;
    mockSettingsState.maxTokens = 512;
    mockSettingsState.autoCompactEnabled = false;
    mockSettingsState.autoCompactCloudEnabled = true;
    mockSettingsState.autoCompactThreshold = 90;
    mockSettingsState.compactionModel = 'gemma3:12b';

    const page = await newSpecPage({
      components: [LocalMindSettingsModel],
      template: () => <localmind-settings-model models={sampleModels} ollamaRunning={true}></localmind-settings-model>,
    });

    const resetButtons = Array.from(page.root!.shadowRoot!.querySelectorAll('sl-icon-button.reset-default-btn')) as HTMLElement[];
    expect(resetButtons).toHaveLength(9);
    resetButtons.forEach(btn => btn.click());
    await page.waitForChanges();

    expect(mockSettingsState.contextWindow).toBe(32768);
    expect(mockSettingsState.temperature).toBe(0.8);
    expect(mockSettingsState.top_p).toBe(0.9);
    expect(mockSettingsState.top_k).toBe(40);
    expect(mockSettingsState.maxTokens).toBe(-1);
    expect(mockSettingsState.autoCompactEnabled).toBe(true);
    expect(mockSettingsState.autoCompactCloudEnabled).toBe(false);
    expect(mockSettingsState.autoCompactThreshold).toBe(80);
    expect(mockSettingsState.compactionModel).toBe('');
  });

  it('updates compaction settings and warns when a saved compaction model is missing', async () => {
    mockSettingsState.compactionModel = 'missing-model:7b';
    const page = await createPage();
    const shadow = page.root!.shadowRoot!;

    expect(shadow.textContent).toContain('Saved model "missing-model:7b" is not installed');

    const localSwitch = shadow.querySelector('sl-switch.auto-compact-switch') as any;
    localSwitch.checked = false;
    localSwitch.dispatchEvent(new CustomEvent('sl-change', { bubbles: true }));

    const cloudSwitch = shadow.querySelector('sl-switch.auto-compact-cloud-switch') as any;
    cloudSwitch.checked = true;
    cloudSwitch.dispatchEvent(new CustomEvent('sl-change', { bubbles: true }));

    const thresholdSelect = shadow.querySelector('sl-select.threshold-select') as any;
    thresholdSelect.value = '85';
    thresholdSelect.dispatchEvent(new CustomEvent('sl-change', { bubbles: true }));

    const compactionModelSelect = shadow.querySelector('sl-select.compaction-model-select') as any;
    compactionModelSelect.value = 'gemma3:12b';
    compactionModelSelect.dispatchEvent(new CustomEvent('sl-change', { bubbles: true }));

    await page.waitForChanges();

    expect(mockSettingsState.autoCompactEnabled).toBe(false);
    expect(mockSettingsState.autoCompactCloudEnabled).toBe(true);
    expect(mockSettingsState.autoCompactThreshold).toBe(85);
    expect(mockSettingsState.compactionModel).toBe('gemma3:12b');
    expect(shadow.textContent).not.toContain('Saved model "missing-model:7b" is not installed');

    compactionModelSelect.value = '__active__';
    compactionModelSelect.dispatchEvent(new CustomEvent('sl-change', { bubbles: true }));
    await page.waitForChanges();
    expect(mockSettingsState.compactionModel).toBe('');
  });
});
