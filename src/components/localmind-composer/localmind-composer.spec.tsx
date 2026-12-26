import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { newSpecPage } from '@stencil/core/testing';

const mockPricingMap = new Map<string, { inputPerMillion: number; outputPerMillion: number }>();

jest.mock('../../services/settings.service', () => ({
  settingsState: {
    sendMessageShortcut: 'enter',
    showCloudPrivacyBadge: false,
    blockLocalToolsOnCloud: false,
    contextWindow: 32768,
    imageGenEnabled: false,
    upscalerEnabled: false,
  },
}));

jest.mock('../../services/cloud-pricing.service', () => ({
  cloudPricingState: {
    pricingMap: {},
  },
  cloudPricingService: {
    resolvePricingForModel: (name: string) => mockPricingMap.get(name) || null,
  },
}));

jest.mock('../../services/alert.service', () => ({
  Alert: {
    error: jest.fn(),
    success: jest.fn(),
  },
}));

import { LocalMindComposer } from './localmind-composer';
import type { OllamaModel } from '../../types/interfaces';

describe('localmind-composer models dropdown', () => {
  beforeEach(() => {
    mockPricingMap.clear();
  });

  it('omits the redundant "Cloud" text while keeping prices for cloud models and sizes for local models', async () => {
    mockPricingMap.set('beam:cloud', { inputPerMillion: 0.2, outputPerMillion: 0.6 });

    const models = [
      { model: 'beam:cloud', name: 'beam:cloud', formattedSize: '—', capabilities: [] },
      { model: 'mystery:cloud', name: 'mystery:cloud', formattedSize: '—', capabilities: [] },
      { model: 'llama3:8b', name: 'llama3:8b', formattedSize: '4.7 GB', capabilities: [] },
    ] as unknown as OllamaModel[];

    const page = await newSpecPage({
      components: [LocalMindComposer],
      html: '<localmind-composer></localmind-composer>',
    });

    page.root!.ollamaRunning = true;
    page.root!.models = models;
    page.root!.selectedModel = models[0];
    await page.waitForChanges();

    const shadow = page.root!.shadowRoot!;
    expect(shadow.querySelector('.selected-name')?.textContent).toBe('beam:cloud');
    expect(shadow.querySelector('.selected-divider')).not.toBeNull();
    expect(shadow.querySelector('.selected-size')?.textContent).toBe('$0.2/$0.6');

    const options = Array.from(shadow.querySelectorAll('sl-option .dropdown-option'));
    expect(options).toHaveLength(3);
    expect(options[0].querySelector('.dropdown-option-size')?.textContent).toBe('$0.2/$0.6');
    expect(options[1].querySelector('.dropdown-option-size')).toBeNull();
    expect(options[2].querySelector('.dropdown-option-size')?.textContent).toBe('4.7 GB');
    expect(shadow.querySelector('sl-select.models-dropdown')?.textContent).not.toContain('Cloud');

    // Selecting a cloud model without a known price hides the trailing divider too
    page.root!.selectedModel = models[1];
    await page.waitForChanges();
    expect(shadow.querySelector('.selected-divider')).toBeNull();
    expect(shadow.querySelector('.selected-size')).toBeNull();
  });
});
