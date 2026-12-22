import { newSpecPage } from '@stencil/core/testing';
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';

jest.mock('../../services/settings.service', () => ({
  settingsState: { ollamaCloudApiKey: '' },
}));

jest.mock('../localmind-models/ollama-models.api', () => ({
  installOllamaModel: jest.fn(),
}));

import { Alert } from '../../services/alert.service';
import { ollamaService } from '../../services/ollama.service';
import {
  OllamaCatalogResponse,
  OllamaCatalogTagsResponse,
  OllamaModel,
} from '../../types/interfaces';
import { installOllamaModel } from '../localmind-models/ollama-models.api';
import { LocalmindModelCatalog } from './localmind-model-catalog';

const mockedInstallOllamaModel = installOllamaModel as jest.MockedFunction<typeof installOllamaModel>;

const sampleCatalog: OllamaCatalogResponse = {
  source: 'bundled',
  updatedAt: null,
  count: 3,
  models: [
    {
      slug: 'gemma4',
      name: 'gemma4',
      description: 'Fast multimodal model.',
      capabilities: ['vision', 'tools', 'customcap'],
      parameterPills: ['e4b', '12b'],
      hasLocal: true,
      hasCloud: true,
      cloudTags: ['gemma4:cloud'],
      pulls: '1.2M',
      tagCount: 10,
      updatedLabel: '2d',
    },
    {
      slug: 'qwen',
      name: 'qwen',
      description: 'Local text model.',
      capabilities: ['thinking'],
      parameterPills: ['7b'],
      hasLocal: true,
      hasCloud: false,
      cloudTags: [],
      pulls: '500K',
      tagCount: 4,
      updatedLabel: '1w',
    },
    {
      slug: 'deepseek-cloud',
      name: 'deepseek-cloud',
      description: 'Hosted reasoning model.',
      capabilities: ['tools', 'thinking'],
      parameterPills: [],
      hasLocal: false,
      hasCloud: true,
      cloudTags: ['deepseek-v3.1:671b-cloud'],
      pulls: '900K',
      tagCount: 2,
      updatedLabel: '3d',
    },
  ],
};

const sampleGemmaTags: OllamaCatalogTagsResponse = {
  slug: 'gemma4',
  source: 'live',
  tags: [
    {
      name: 'gemma4:latest',
      tag: 'latest',
      sizeLabel: '9.6 GB',
      contextLength: '128K',
      updatedLabel: '2d ago',
      isCloud: false,
    },
    {
      name: 'gemma4:12b',
      tag: '12b',
      sizeLabel: '8.1 GB',
      contextLength: '128K',
      updatedLabel: '3d ago',
      isCloud: false,
    },
    {
      name: 'gemma4:cloud',
      tag: 'cloud',
      isCloud: true,
    },
  ],
};

function makeInstalledModel(model: string): OllamaModel {
  return {
    model,
    label: model,
    digest: 'abc',
    formattedSize: '1 GB',
    modified_at: '',
    size: 1024,
    details: {},
    capabilities: [],
  };
}

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('localmind-model-catalog', () => {
  beforeEach(() => {
    mockedInstallOllamaModel.mockReset();
    jest.spyOn(ollamaService, 'getModelCatalog').mockResolvedValue(sampleCatalog);
    jest.spyOn(ollamaService, 'refreshModelCatalog').mockResolvedValue({
      ...sampleCatalog,
      source: 'cache',
      updatedAt: '2026-12-22T23:12:41Z',
    });
    jest.spyOn(ollamaService, 'getCatalogModelTags').mockResolvedValue(sampleGemmaTags);
    jest.spyOn(Alert, 'error').mockImplementation(() => undefined);
    jest.spyOn(Alert, 'success').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('loads bundled catalog, renders pills/badges, and matches installed models accurately', async () => {
    const page = await newSpecPage({
      components: [LocalmindModelCatalog],
      html: '<localmind-model-catalog></localmind-model-catalog>',
    });

    (page.root as unknown as { installedModels: OllamaModel[] }).installedModels = [
      makeInstalledModel('gemma4:12b'),
      makeInstalledModel('qwen4:latest'),
      makeInstalledModel('deepseek-v3.1:671b-cloud'),
    ];
    await page.waitForChanges();

    const root = page.root!.shadowRoot!;
    expect(root.querySelector('.catalog-meta-label')?.textContent).toBe('Bundled list');

    const cards = Array.from(root.querySelectorAll('.catalog-card'));
    expect(cards).toHaveLength(3);

    // Hybrid gemma4 shows both Local and Cloud, e4b pill, and Installed badge.
    expect(cards[0].querySelector('.badge-local')).not.toBeNull();
    expect(cards[0].querySelector('.badge-cloud')).not.toBeNull();
    expect(cards[0].querySelector('.badge-installed')).not.toBeNull();
    expect(cards[0].textContent).toContain('e4b');

    // qwen must NOT falsely match installed qwen4:latest.
    expect(cards[1].querySelector('.badge-installed')).toBeNull();

    // deepseek-cloud matches via cloudTags.
    expect(cards[2].querySelector('.badge-installed')).not.toBeNull();
  });

  it('shows error state with retry button on initial load failure', async () => {
    jest.spyOn(ollamaService, 'getModelCatalog').mockRejectedValueOnce(new Error('Backend offline'));

    const page = await newSpecPage({
      components: [LocalmindModelCatalog],
      html: '<localmind-model-catalog></localmind-model-catalog>',
    });
    await page.waitForChanges();

    const root = page.root!.shadowRoot!;
    expect(root.querySelector('.error-state')?.textContent).toContain('Backend offline');
    expect(root.querySelector('.error-state sl-button')?.textContent).toContain('Retry');
  });

  it('filters by scope (keeping hybrid in all scopes), capability, search, and clears filters', async () => {
    const page = await newSpecPage({
      components: [LocalmindModelCatalog],
      html: '<localmind-model-catalog></localmind-model-catalog>',
    });
    await page.waitForChanges();

    const root = page.root!.shadowRoot!;
    const scopeButtons = Array.from(root.querySelectorAll('.filter-pill')) as HTMLButtonElement[];

    // Cloud scope keeps hybrid gemma4 + deepseek-cloud.
    scopeButtons[2].click();
    await page.waitForChanges();
    expect(root.querySelectorAll('.catalog-card')).toHaveLength(2);

    // Local scope keeps hybrid gemma4 + qwen.
    scopeButtons[1].click();
    await page.waitForChanges();
    expect(root.querySelectorAll('.catalog-card')).toHaveLength(2);

    // Capability filter for customcap leaves only gemma4.
    const capChips = Array.from(root.querySelectorAll('.cap-chip')) as HTMLButtonElement[];
    const customChip = capChips.find(chip => chip.textContent?.trim() === 'Customcap');
    expect(customChip).toBeDefined();
    customChip!.click();
    await page.waitForChanges();
    expect(root.querySelectorAll('.catalog-card')).toHaveLength(1);

    // Unmatched search shows empty state with Clear filters.
    page.rootInstance.searchQuery = 'no-such-model-xyz';
    await page.waitForChanges();
    expect(root.querySelector('.empty-state')).not.toBeNull();

    const clearBtn = root.querySelector('.empty-state sl-button') as HTMLElement;
    clearBtn.click();
    await page.waitForChanges();
    expect(root.querySelectorAll('.catalog-card')).toHaveLength(3);
  });

  it('keeps existing list and alerts on refresh failure', async () => {
    jest.spyOn(ollamaService, 'refreshModelCatalog').mockRejectedValueOnce(new Error('Too many requests'));

    const page = await newSpecPage({
      components: [LocalmindModelCatalog],
      html: '<localmind-model-catalog></localmind-model-catalog>',
    });
    await page.waitForChanges();

    await page.rootInstance.handleRefresh();
    await page.waitForChanges();

    const root = page.root!.shadowRoot!;
    expect(root.querySelectorAll('.catalog-card')).toHaveLength(3);
    expect(Alert.error).toHaveBeenCalledWith('Too many requests');
  });

  it('toggles, lazily fetches tags, shows loading state, and caches live tags', async () => {
    const deferred = createDeferred<OllamaCatalogTagsResponse>();
    jest.spyOn(ollamaService, 'getCatalogModelTags').mockReturnValueOnce(deferred.promise);

    const page = await newSpecPage({
      components: [LocalmindModelCatalog],
      html: '<localmind-model-catalog></localmind-model-catalog>',
    });
    await page.waitForChanges();

    const emitted: Array<string | null> = [];
    page.root!.addEventListener('selectModelEvent', (event: Event) => {
      emitted.push((event as CustomEvent<string | null>).detail);
    });

    const firstChooseBtn = page.root!.shadowRoot!.querySelector('.choose-btn') as HTMLElement;
    firstChooseBtn.click();
    await page.waitForChanges();

    expect(emitted).toEqual(['gemma4']);
    expect(ollamaService.getCatalogModelTags).toHaveBeenCalledTimes(1);
    expect(ollamaService.getCatalogModelTags).toHaveBeenCalledWith('gemma4');
    expect(page.root!.shadowRoot!.querySelector('.tag-picker-loading')).not.toBeNull();

    deferred.resolve(sampleGemmaTags);
    await deferred.promise;
    await page.waitForChanges();

    expect(page.root!.shadowRoot!.querySelector('.tag-picker-loading')).toBeNull();
    expect(page.root!.shadowRoot!.querySelectorAll('.tag-item-row')).toHaveLength(3);

    // Collapse and reopen uses cached live tags without refetching.
    firstChooseBtn.click();
    await page.waitForChanges();
    expect(emitted).toEqual(['gemma4', null]);
    expect(page.root!.shadowRoot!.querySelector('.catalog-card-expand')).toBeNull();

    firstChooseBtn.click();
    await page.waitForChanges();
    expect(ollamaService.getCatalogModelTags).toHaveBeenCalledTimes(1);
    expect(page.root!.shadowRoot!.querySelectorAll('.tag-item-row')).toHaveLength(3);
  });

  it('guards against stale tag responses when switching cards rapidly', async () => {
    const gemmaDeferred = createDeferred<OllamaCatalogTagsResponse>();
    const qwenDeferred = createDeferred<OllamaCatalogTagsResponse>();

    jest.spyOn(ollamaService, 'getCatalogModelTags').mockImplementation(slug => {
      return slug === 'gemma4' ? gemmaDeferred.promise : qwenDeferred.promise;
    });

    const page = await newSpecPage({
      components: [LocalmindModelCatalog],
      html: '<localmind-model-catalog></localmind-model-catalog>',
    });
    await page.waitForChanges();

    const chooseBtns = Array.from(page.root!.shadowRoot!.querySelectorAll('.choose-btn')) as HTMLElement[];
    chooseBtns[0].click();
    await page.waitForChanges();

    chooseBtns[1].click();
    await page.waitForChanges();

    qwenDeferred.resolve({
      slug: 'qwen',
      source: 'live',
      tags: [{ name: 'qwen:7b', tag: '7b', sizeLabel: '4.7 GB', isCloud: false }],
    });
    await qwenDeferred.promise;
    await page.waitForChanges();

    // Late response for gemma4 must NOT overwrite active qwen panel.
    gemmaDeferred.resolve(sampleGemmaTags);
    await gemmaDeferred.promise;
    await page.waitForChanges();

    const tagRows = Array.from(page.root!.shadowRoot!.querySelectorAll('.tag-item-row'));
    expect(tagRows).toHaveLength(1);
    expect(tagRows[0].getAttribute('data-tag-name')).toBe('qwen:7b');
  });

  it('renders fallback notice and error/retry hints cleanly', async () => {
    jest.spyOn(ollamaService, 'getCatalogModelTags').mockResolvedValueOnce({
      slug: 'gemma4',
      source: 'fallback',
      warning: 'Could not reach ollama.com; showing cached cloud tags.',
      tags: [{ name: 'gemma4:cloud', tag: 'cloud', isCloud: true }],
    });

    const page = await newSpecPage({
      components: [LocalmindModelCatalog],
      html: '<localmind-model-catalog></localmind-model-catalog>',
    });
    await page.waitForChanges();

    const chooseBtns = Array.from(page.root!.shadowRoot!.querySelectorAll('.choose-btn')) as HTMLElement[];
    chooseBtns[0].click();
    await Promise.resolve();
    await page.waitForChanges();

    const root = page.root!.shadowRoot!;
    expect(root.querySelector('.tag-fallback-notice')?.textContent).toContain(
      'Could not reach ollama.com; showing cached cloud tags.',
    );
    expect(root.querySelector('.tag-fallback-notice')?.textContent).toContain('manual section below');
    expect(root.querySelectorAll('.tag-item-row')).toHaveLength(1);

    // Now test error + retry on second card (fallback was NOT cached on gemma4 either).
    jest.spyOn(ollamaService, 'getCatalogModelTags').mockRejectedValueOnce(new Error('HTTP 502 Bad Gateway'));
    chooseBtns[0].click();
    await page.waitForChanges();
    chooseBtns[0].click();
    await Promise.resolve();
    await page.waitForChanges();

    const errorPanel = root.querySelector('.tag-picker-error');
    expect(errorPanel?.textContent).toContain('HTTP 502 Bad Gateway');
    expect(errorPanel?.textContent).toContain('gemma4:cloud');
    expect(errorPanel?.textContent).toContain('e4b');

    jest.spyOn(ollamaService, 'getCatalogModelTags').mockResolvedValueOnce(sampleGemmaTags);
    const retryBtn = root.querySelector('.tag-retry-btn') as HTMLElement;
    retryBtn.click();
    await Promise.resolve();
    await page.waitForChanges();

    expect(root.querySelector('.tag-picker-error')).toBeNull();
    expect(root.querySelectorAll('.tag-item-row')).toHaveLength(3);
  });

  it('distinguishes local vs cloud rows and matches :latest / exact installed status', async () => {
    const page = await newSpecPage({
      components: [LocalmindModelCatalog],
      html: '<localmind-model-catalog></localmind-model-catalog>',
    });

    (page.root as unknown as { installedModels: OllamaModel[] }).installedModels = [
      makeInstalledModel('gemma4'),
      makeInstalledModel('gemma4:cloud'),
    ];
    await page.waitForChanges();

    const firstChooseBtn = page.root!.shadowRoot!.querySelector('.choose-btn') as HTMLElement;
    firstChooseBtn.click();
    await Promise.resolve();
    await page.waitForChanges();

    const root = page.root!.shadowRoot!;
    const latestRow = root.querySelector('[data-tag-name="gemma4:latest"]')!;
    const twelveBRow = root.querySelector('[data-tag-name="gemma4:12b"]')!;
    const cloudRow = root.querySelector('[data-tag-name="gemma4:cloud"]')!;

    // gemma4 installed matches gemma4:latest
    expect(latestRow.textContent).toContain('9.6 GB');
    expect(latestRow.textContent).toContain('128K ctx');
    expect(latestRow.querySelector('.badge-installed')).not.toBeNull();

    // gemma4:12b is NOT installed
    expect(twelveBRow.querySelector('.badge-installed')).toBeNull();

    // gemma4:cloud shows Cloud badge, remote helper text, and Installed badge
    expect(cloudRow.querySelector('.badge-cloud')).not.toBeNull();
    expect(cloudRow.textContent).toContain('Remote · no local disk or VRAM weight');
    expect(cloudRow.querySelector('.badge-installed')).not.toBeNull();
  });

  it('tracks inline pull progress across card switches and refreshes on completion', async () => {
    const pullDeferred = createDeferred<void>();
    let progressCallback: ((update: { status: string; progress: number }) => void) | undefined;

    mockedInstallOllamaModel.mockImplementation((_model, onProgress) => {
      progressCallback = onProgress;
      return pullDeferred.promise;
    });

    const page = await newSpecPage({
      components: [LocalmindModelCatalog],
      html: '<localmind-model-catalog></localmind-model-catalog>',
    });
    await page.waitForChanges();

    let updatedCount = 0;
    page.root!.addEventListener('modelsUpdatedEvent', () => {
      updatedCount++;
    });

    const chooseBtns = Array.from(page.root!.shadowRoot!.querySelectorAll('.choose-btn')) as HTMLElement[];
    chooseBtns[0].click();
    await Promise.resolve();
    await page.waitForChanges();

    const installBtn = page.root!.shadowRoot!.querySelector(
      '[data-tag-name="gemma4:12b"] .tag-install-btn',
    ) as HTMLElement;
    installBtn.click();
    await page.waitForChanges();

    progressCallback?.({ status: 'pulling layer', progress: 42 });
    await page.waitForChanges();

    expect(page.rootInstance.activePulls['gemma4:12b']).toEqual({
      status: 'pulling layer',
      progress: 42,
    });

    // Switch to qwen card and back; progress remains intact.
    chooseBtns[1].click();
    await page.waitForChanges();
    expect(page.rootInstance.activePulls['gemma4:12b']).toEqual({
      status: 'pulling layer',
      progress: 42,
    });

    chooseBtns[0].click();
    await page.waitForChanges();
    const row = page.root!.shadowRoot!.querySelector('[data-tag-name="gemma4:12b"]')!;
    expect(row.querySelector('sl-progress-bar')).not.toBeNull();
    expect(row.textContent).toContain('pulling layer');
    expect(row.textContent).toContain('42%');

    // Finish pull.
    pullDeferred.resolve();
    await pullDeferred.promise;
    await page.waitForChanges();

    expect(page.rootInstance.activePulls['gemma4:12b']).toBeUndefined();
    expect(updatedCount).toBe(1);
    expect(Alert.success).toHaveBeenCalledWith('Model gemma4:12b has been successfully installed.');
  });

  it('clears pull progress and alerts on pull error', async () => {
    mockedInstallOllamaModel.mockRejectedValueOnce(new Error('Disk full'));

    const page = await newSpecPage({
      components: [LocalmindModelCatalog],
      html: '<localmind-model-catalog></localmind-model-catalog>',
    });
    await page.waitForChanges();

    const firstChooseBtn = page.root!.shadowRoot!.querySelector('.choose-btn') as HTMLElement;
    firstChooseBtn.click();
    await Promise.resolve();
    await page.waitForChanges();

    await page.rootInstance.handleInstallTag('gemma4:12b');
    await page.waitForChanges();

    expect(page.rootInstance.activePulls['gemma4:12b']).toBeUndefined();
    expect(Alert.error).toHaveBeenCalledWith('Failed to install model: Disk full');
  });
});
