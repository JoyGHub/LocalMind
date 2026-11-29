import { afterEach, describe, expect, it, jest } from '@jest/globals';
import { newSpecPage } from '@stencil/core/testing';

jest.mock('../../../services/settings.service', () => ({
  settingsState: {
    upscalerEnabled: true,
    autoInstallUpscaler: true,
    defaultUpscaleScale: 2,
    upscalerOutputFormat: 'png',
    upscalerTileSize: 128,
    upscalerGpuId: 'auto',
    defaultUpscalerModel: 'realesrgan-x4plus',
  },
  settingsService: {
    updateSetting: jest.fn(),
  },
}));

jest.mock('../../../services/alert.service', () => ({
  Alert: {
    success: jest.fn(),
    error: jest.fn(),
    notify: jest.fn(),
  },
}));

import { settingsService } from '../../../services/settings.service';
import { upscalerService } from '../../../services/upscaler.service';
import { UpscalerModelsResponse, UpscalerStatus } from '../../../types/interfaces';
import { LocalMindSettingsUpscaler } from './localmind-settings-upscaler';

function makeStatus(overrides: Partial<UpscalerStatus> = {}): UpscalerStatus {
  return {
    backendOnline: true,
    installed: false,
    version: null,
    binaryPath: null,
    installPath: 'modules/upscaler/upscayl-ncnn',
    repoUrl: 'https://github.com/upscayl/upscayl-ncnn',
    modelsDir: 'models/upscale',
    installState: {
      status: 'idle',
      stage: 'idle',
      percent: 0,
      message: '',
      error: null,
    },
    ...overrides,
  };
}

function makeModels(): UpscalerModelsResponse {
  return {
    modelsDir: 'models/upscale',
    installedCount: 2,
    models: [
      {
        id: 'realesrgan-x4plus',
        name: 'Real-ESRGAN x4plus',
        description: 'All-around 4x upscaler for photos, screenshots, and general images.',
        style: 'general',
        scale: 4,
        bundled: true,
        sizeLabel: '~33 MB',
        estimatedSizeBytes: 33_540_549,
        tags: ['General', '4x'],
        installed: true,
        isCustom: false,
      },
      {
        id: '4x-UltraSharp',
        name: '4x-UltraSharp',
        description: 'High-clarity 4x upscaler ideal for illustrations, logos, UI, and AI-generated artwork.',
        style: 'artwork',
        scale: 4,
        bundled: false,
        sizeLabel: '~33 MB',
        estimatedSizeBytes: 33_540_549,
        tags: ['Artwork', '4x'],
        installed: false,
        isCustom: false,
      },
    ],
  };
}

describe('localmind-settings-upscaler', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('renders engine install prompt when upscayl-ncnn is not installed and installs on click', async () => {
    jest.spyOn(upscalerService, 'getStatus').mockResolvedValue(makeStatus({ installed: false }));
    const installSpy = jest
      .spyOn(upscalerService, 'installEngine')
      .mockResolvedValue(makeStatus({ installed: true, version: '20251207-174704' }));
    jest.spyOn(upscalerService, 'getModels').mockResolvedValue(makeModels());

    const page = await newSpecPage({
      components: [LocalMindSettingsUpscaler],
      html: '<localmind-settings-upscaler></localmind-settings-upscaler>',
    });
    await page.waitForChanges();

    expect(page.root!.shadowRoot!.textContent).toContain('Not Installed');
    expect(page.root!.shadowRoot!.textContent).toContain('Install upscayl-ncnn above');

    await page.rootInstance.install();
    await page.waitForChanges();

    expect(installSpy).toHaveBeenCalledTimes(1);
    expect(page.root!.shadowRoot!.textContent).toContain('Installed');
    expect(page.root!.shadowRoot!.textContent).toContain('4x-UltraSharp');
  });

  it('updates scale, format, tile size, GPU ID, and default model settings', async () => {
    jest.spyOn(upscalerService, 'getStatus').mockResolvedValue(makeStatus({ installed: true, version: '20251207-174704' }));
    jest.spyOn(upscalerService, 'getModels').mockResolvedValue(makeModels());

    const page = await newSpecPage({
      components: [LocalMindSettingsUpscaler],
      html: '<localmind-settings-upscaler></localmind-settings-upscaler>',
    });
    await page.waitForChanges();

    const selects = Array.from(page.root!.shadowRoot!.querySelectorAll('sl-select')) as unknown as HTMLSelectElement[];
    expect(selects).toHaveLength(4);

    selects[0].value = '4';
    selects[0].dispatchEvent(new CustomEvent('sl-change', { bubbles: true }));
    selects[1].value = 'webp';
    selects[1].dispatchEvent(new CustomEvent('sl-change', { bubbles: true }));
    selects[2].value = '256';
    selects[2].dispatchEvent(new CustomEvent('sl-change', { bubbles: true }));
    selects[3].value = '0';
    selects[3].dispatchEvent(new CustomEvent('sl-change', { bubbles: true }));
    await page.waitForChanges();

    expect(settingsService.updateSetting).toHaveBeenCalledWith('defaultUpscaleScale', 4);
    expect(settingsService.updateSetting).toHaveBeenCalledWith('upscalerOutputFormat', 'webp');
    expect(settingsService.updateSetting).toHaveBeenCalledWith('upscalerTileSize', 256);
    expect(settingsService.updateSetting).toHaveBeenCalledWith('upscalerGpuId', '0');

    const modelCard = page.rootInstance.modelsResponse.models[1];
    page.rootInstance.setDefaultModel(modelCard);
    expect(settingsService.updateSetting).toHaveBeenCalledWith('defaultUpscalerModel', '4x-UltraSharp');
  });
});
