import { newSpecPage } from '@stencil/core/testing';
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';

jest.mock('../../services/settings.service', () => ({
  settingsState: { ollamaCloudApiKey: '' },
}));

import { Alert } from '../../services/alert.service';
import { ollamaService } from '../../services/ollama.service';
import { OllamaCatalogResponse, OllamaModel } from '../../types/interfaces';
import { LocalmindModelCatalog } from './localmind-model-catalog';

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

describe('localmind-model-catalog', () => {
  beforeEach(() => {
    jest.spyOn(ollamaService, 'getModelCatalog').mockResolvedValue(sampleCatalog);
    jest.spyOn(ollamaService, 'refreshModelCatalog').mockResolvedValue({
      ...sampleCatalog,
      source: 'cache',
      updatedAt: '2026-12-22T23:12:41Z',
    });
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

  it('toggles and emits selected model slug on Choose version click', async () => {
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
    expect(page.root!.shadowRoot!.querySelector('.catalog-card-expand')).not.toBeNull();

    firstChooseBtn.click();
    await page.waitForChanges();
    expect(emitted).toEqual(['gemma4', null]);
    expect(page.root!.shadowRoot!.querySelector('.catalog-card-expand')).toBeNull();
  });
});
