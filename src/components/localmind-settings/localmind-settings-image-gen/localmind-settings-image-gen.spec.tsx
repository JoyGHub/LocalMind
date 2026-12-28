import { afterEach, describe, expect, it, jest } from '@jest/globals';
import { newSpecPage } from '@stencil/core/testing';

jest.mock('../../../services/settings.service', () => ({
  settingsState: {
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
    unloadLlmBeforeImageGen: false,
    imageGenBackend: 'auto',
    defaultImageModel: '',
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

import { imageGenService } from '../../../services/image-gen.service';
import { settingsService, settingsState } from '../../../services/settings.service';
import { ImageGenEngineStatus } from '../../../types/interfaces';
import { LocalMindSettingsImageGen } from './localmind-settings-image-gen';

function makeStatus(overrides: Partial<ImageGenEngineStatus> = {}): ImageGenEngineStatus {
  return {
    backendOnline: true,
    installed: false,
    version: null,
    backend: null,
    detectedBackend: 'cuda',
    availableBackends: ['auto', 'cuda', 'vulkan', 'cpu'],
    platform: 'windows',
    installPath: 'D:\\Projects\\LocalMind\\modules\\image-gen\\sdcpp',
    repoUrl: 'https://github.com/leejet/stable-diffusion.cpp',
    storage: {
      selectedDrive: 'D:\\',
      storageMode: 'default',
      storageRoot: 'D:\\Projects\\LocalMind',
      installDir: 'D:\\Projects\\LocalMind\\modules\\image-gen\\sdcpp',
      modelsDir: 'D:\\Projects\\LocalMind\\models\\image',
      generatedImagesDir: 'D:\\Projects\\LocalMind\\data\\generated_images',
      driveAvailable: true,
      driveFreeBytes: 150 * 1024 ** 3,
      driveTotalBytes: 500 * 1024 ** 3,
      engineSizeBytes: 0,
      modelsSizeBytes: 0,
      generatedImagesSizeBytes: 0,
      totalUsedBytes: 0,
      installedModelCount: 0,
      hasInstalledData: false,
      drives: [
        {
          id: 'C:\\',
          label: 'C:\\ — Local Disk (4.0 GB free)',
          volumeName: '',
          driveType: 'fixed',
          isAppDrive: false,
          storageRoot: 'C:\\LocalMind\\image-gen',
          freeBytes: 4 * 1024 ** 3,
          totalBytes: 240 * 1024 ** 3,
        },
        {
          id: 'D:\\',
          label: 'D:\\ — App Folder (150 GB free)',
          volumeName: '',
          driveType: 'fixed',
          isAppDrive: true,
          storageRoot: 'D:\\Projects\\LocalMind',
          freeBytes: 150 * 1024 ** 3,
          totalBytes: 500 * 1024 ** 3,
        },
        {
          id: 'E:\\',
          label: 'E:\\ — Local Disk (850 GB free)',
          volumeName: '',
          driveType: 'fixed',
          isAppDrive: false,
          storageRoot: 'E:\\LocalMind\\image-gen',
          freeBytes: 850 * 1024 ** 3,
          totalBytes: 1000 * 1024 ** 3,
        },
      ],
    },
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

describe('localmind-settings-image-gen', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('allows selecting a drive before installation and updates storage location', async () => {
    const initialStatus = makeStatus();
    const updatedStatus = makeStatus({
      installPath: 'E:\\LocalMind\\image-gen\\sdcpp',
      storage: {
        ...initialStatus.storage!,
        selectedDrive: 'E:\\',
        storageMode: 'custom',
        storageRoot: 'E:\\LocalMind\\image-gen',
        installDir: 'E:\\LocalMind\\image-gen\\sdcpp',
        modelsDir: 'E:\\LocalMind\\image-gen\\models',
        generatedImagesDir: 'E:\\LocalMind\\image-gen\\generated_images',
      },
    });

    jest.spyOn(imageGenService, 'getStatus').mockResolvedValue(initialStatus);
    const setDriveSpy = jest.spyOn(imageGenService, 'setStorageDrive').mockResolvedValue(updatedStatus);
    const installSpy = jest.spyOn(imageGenService, 'installEngine').mockResolvedValue({
      ...updatedStatus,
      installed: true,
      version: 'master-1151',
      backend: 'cuda',
    });
    jest.spyOn(imageGenService, 'getModels').mockResolvedValue({
      models: [],
      modelsDir: updatedStatus.storage!.modelsDir,
      installedCount: 0,
    });

    const page = await newSpecPage({
      components: [LocalMindSettingsImageGen],
      html: '<localmind-settings-image-gen></localmind-settings-image-gen>',
    });
    await page.waitForChanges();

    const driveSelect = page.root!.shadowRoot!.querySelector('.storage-panel sl-select') as HTMLSelectElement;
    const options = Array.from(driveSelect.querySelectorAll('sl-option'));
    expect(options.map(opt => opt.getAttribute('value'))).toEqual(['C:\\', 'D:\\', 'E:\\']);

    // Simulate real Shoelace sl-change event on the <sl-select> element
    driveSelect.value = 'E:\\';
    driveSelect.dispatchEvent(new CustomEvent('sl-change', { bubbles: true }));
    await page.waitForChanges();
    await page.waitForChanges();

    expect(setDriveSpy).toHaveBeenCalledWith('E:\\');
    expect(page.root!.shadowRoot!.textContent).toContain('E:\\LocalMind\\image-gen');

    await page.rootInstance.install();
    expect(installSpy).toHaveBeenCalledWith('auto', expect.any(Function), 'E:\\');
  });

  it('shows move confirmation when changing drive while installed and calls moveStorage', async () => {
    const base = makeStatus();
    const installedStatus = makeStatus({
      installed: true,
      version: 'master-1151',
      backend: 'cuda',
      storage: {
        ...base.storage!,
        engineSizeBytes: 1.3 * 1024 ** 3,
        modelsSizeBytes: 4.9 * 1024 ** 3,
        totalUsedBytes: 6.2 * 1024 ** 3,
        installedModelCount: 1,
        hasInstalledData: true,
      },
    });
    const movedStatus = makeStatus({
      installed: true,
      version: 'master-1151',
      backend: 'cuda',
      installPath: 'E:\\LocalMind\\image-gen\\sdcpp',
      storage: {
        ...installedStatus.storage!,
        selectedDrive: 'E:\\',
        storageMode: 'custom',
        storageRoot: 'E:\\LocalMind\\image-gen',
        installDir: 'E:\\LocalMind\\image-gen\\sdcpp',
        modelsDir: 'E:\\LocalMind\\image-gen\\models',
        generatedImagesDir: 'E:\\LocalMind\\image-gen\\generated_images',
      },
    });

    jest.spyOn(imageGenService, 'getStatus').mockResolvedValue(installedStatus);
    jest.spyOn(imageGenService, 'getModels').mockResolvedValue({
      models: [],
      modelsDir: installedStatus.storage!.modelsDir,
      installedCount: 1,
    });
    const moveSpy = jest.spyOn(imageGenService, 'moveStorage').mockResolvedValue(movedStatus);

    const page = await newSpecPage({
      components: [LocalMindSettingsImageGen],
      html: '<localmind-settings-image-gen></localmind-settings-image-gen>',
    });
    await page.waitForChanges();

    const driveSelect = page.root!.shadowRoot!.querySelector('.storage-panel sl-select') as HTMLSelectElement;
    driveSelect.value = 'E:\\';
    driveSelect.dispatchEvent(new CustomEvent('sl-change', { bubbles: true }));
    await page.waitForChanges();

    expect(page.root!.shadowRoot!.textContent).toContain('Move to E:\\');
    await page.rootInstance.moveToSelectedDrive();
    await page.waitForChanges();

    expect(moveSpy).toHaveBeenCalledWith('E:\\', expect.any(Function));
    expect(page.rootInstance.selectedDrive).toBe('E:\\');
  });

  it('prompts to also delete models on uninstall when models exist and passes includeModels', async () => {
    const base = makeStatus();
    const installedStatus = makeStatus({
      installed: true,
      version: 'master-1151',
      backend: 'cuda',
      storage: {
        ...base.storage!,
        engineSizeBytes: 1.3 * 1024 ** 3,
        modelsSizeBytes: 4.9 * 1024 ** 3,
        totalUsedBytes: 6.2 * 1024 ** 3,
        installedModelCount: 1,
        hasInstalledData: true,
      },
    });
    const uninstalledStatus = makeStatus();

    jest.spyOn(imageGenService, 'getStatus').mockResolvedValue(installedStatus);
    jest.spyOn(imageGenService, 'getModels').mockResolvedValue({
      models: [],
      modelsDir: installedStatus.storage!.modelsDir,
      installedCount: 1,
    });
    const uninstallSpy = jest.spyOn(imageGenService, 'uninstallEngine').mockResolvedValue(uninstalledStatus);

    const page = await newSpecPage({
      components: [LocalMindSettingsImageGen],
      html: '<localmind-settings-image-gen></localmind-settings-image-gen>',
    });
    await page.waitForChanges();

    page.rootInstance.requestUninstall();
    await page.waitForChanges();

    expect(page.rootInstance.confirmUninstall).toBe(true);
    expect(page.root!.shadowRoot!.textContent).toContain('Uninstall Engine & Delete Models');

    await page.rootInstance.uninstall(true);
    await page.waitForChanges();

    expect(uninstallSpy).toHaveBeenCalledWith(true);
    expect(page.rootInstance.status.installed).toBe(false);
  });

  it('disables read-only drives and ignores selection changes for unwritable drives', async () => {
    const base = makeStatus();
    const statusWithReadOnly = makeStatus({
      storage: {
        ...base.storage!,
        drives: [
          { ...base.storage!.drives[0], writable: false, label: 'C:\\ — Local Disk (No write access)' },
          { ...base.storage!.drives[1], writable: true },
          { ...base.storage!.drives[2], writable: true },
        ],
      },
    });

    jest.spyOn(imageGenService, 'getStatus').mockResolvedValue(statusWithReadOnly);
    const setDriveSpy = jest.spyOn(imageGenService, 'setStorageDrive');

    const page = await newSpecPage({
      components: [LocalMindSettingsImageGen],
      html: '<localmind-settings-image-gen></localmind-settings-image-gen>',
    });
    await page.waitForChanges();

    const driveSelect = page.root!.shadowRoot!.querySelector('.storage-panel sl-select') as HTMLSelectElement;
    const cOption = driveSelect.querySelector('sl-option[value="C:\\\\"]');
    expect(cOption?.hasAttribute('disabled')).toBe(true);

    driveSelect.value = 'C:\\';
    driveSelect.dispatchEvent(new CustomEvent('sl-change', { bubbles: true }));
    await page.waitForChanges();

    expect(setDriveSpy).not.toHaveBeenCalled();
    expect(page.rootInstance.selectedDrive).toBe('D:\\');
  });

  it('shows a low disk space warning when selecting a drive under 10 GB free', async () => {
    const initialStatus = makeStatus();
    const lowSpaceDriveStatus = makeStatus({
      installPath: 'C:\\Users\\tester\\AppData\\Local\\LocalMind\\image-gen\\sdcpp',
      storage: {
        ...initialStatus.storage!,
        selectedDrive: 'C:\\',
        storageMode: 'custom',
        storageRoot: 'C:\\Users\\tester\\AppData\\Local\\LocalMind\\image-gen',
        driveFreeBytes: 4 * 1024 ** 3,
      },
    });

    jest.spyOn(imageGenService, 'getStatus').mockResolvedValue(initialStatus);
    jest.spyOn(imageGenService, 'setStorageDrive').mockResolvedValue(lowSpaceDriveStatus);

    const page = await newSpecPage({
      components: [LocalMindSettingsImageGen],
      html: '<localmind-settings-image-gen></localmind-settings-image-gen>',
    });
    await page.waitForChanges();

    const driveSelect = page.root!.shadowRoot!.querySelector('.storage-panel sl-select') as HTMLSelectElement;
    driveSelect.value = 'C:\\';
    driveSelect.dispatchEvent(new CustomEvent('sl-change', { bubbles: true }));
    await page.waitForChanges();
    await page.waitForChanges();

    const warning = page.root!.shadowRoot!.querySelector('.storage-notice.warning');
    expect(warning?.textContent).toContain("shouldn't install on C:\\");
    expect(warning?.textContent).toContain('Clean up C:\\');
  });

  it('renders image models with capability pills and uses a dropdown menu with Open in explorer on Windows', async () => {
    const base = makeStatus();
    const installedStatus = makeStatus({
      installed: true,
      version: 'master-1151',
      backend: 'cuda',
      platform: 'windows',
      storage: {
        ...base.storage!,
        engineSizeBytes: 1.3 * 1024 ** 3,
        modelsSizeBytes: 3.5 * 1024 ** 3,
        totalUsedBytes: 4.8 * 1024 ** 3,
        installedModelCount: 1,
        hasInstalledData: true,
      },
    });

    const openExplorerSpy = jest.spyOn(imageGenService, 'openModelInExplorer').mockResolvedValue(undefined);
    jest.spyOn(imageGenService, 'getStatus').mockResolvedValue(installedStatus);
    jest.spyOn(imageGenService, 'getModels').mockResolvedValue({
      modelsDir: installedStatus.storage!.modelsDir,
      installedCount: 1,
      models: [
        {
          id: 'sd-turbo',
          name: 'SD Turbo',
          family: 'Stable Diffusion',
          description: 'Fast single-step generation.',
          minVramGb: 4,
          sizeLabel: '2-4 GB',
          estimatedSizeBytes: 3_500_000_000,
          tags: ['Turbo', 'Fast'],
          supportsText2Img: true,
          supportsImg2Img: true,
          supportsRefEdit: false,
          defaultSteps: 4,
          defaultCfg: 1,
          defaultResolution: '512x512',
          localPath: 'D:\\Projects\\LocalMind\\models\\image\\checkpoints\\sd_turbo.safetensors',
          installed: true,
          isCustom: false,
        },
        {
          id: 'flux2-klein-4b',
          name: 'FLUX.2 Klein 4B',
          family: 'FLUX.2',
          description: 'Text-to-image and reference-image editing.',
          minVramGb: 8,
          sizeLabel: '10-11 GB',
          estimatedSizeBytes: 10_850_000_000,
          tags: ['FLUX', 'Editing'],
          supportsText2Img: true,
          supportsImg2Img: true,
          supportsRefEdit: true,
          defaultSteps: 20,
          defaultCfg: 3.5,
          defaultResolution: '1024x1024',
          installed: false,
          isCustom: false,
        },
      ],
    });

    const page = await newSpecPage({
      components: [LocalMindSettingsImageGen],
      html: '<localmind-settings-image-gen></localmind-settings-image-gen>',
    });
    await page.waitForChanges();

    const shadow = page.root!.shadowRoot!;
    expect(shadow.querySelector('.models-table')).not.toBeNull();
    expect(shadow.querySelector('.models-table-header')?.textContent).toContain('Capabilities');
    expect(shadow.querySelector('.range-segmented')).toBeNull();
    expect(shadow.querySelector('.model-search-input')).toBeNull();

    const rows = Array.from(shadow.querySelectorAll('.model-row'));
    expect(rows).toHaveLength(2);
    expect(rows[0].querySelector('.model-cell-capabilities')?.textContent).toContain('Text-to-Image');
    expect(rows[0].querySelector('.model-cell-capabilities')?.textContent).toContain('Img2Img');
    expect(rows[0].querySelector('.model-cell-capabilities')?.textContent).not.toContain('Ref Edit');
    expect(rows[1].querySelector('.model-cell-capabilities')?.textContent).toContain('Ref Edit');

    expect(rows[0].querySelector('.model-cell-status')?.textContent?.trim()).toBe('Installed');
    expect(rows[1].querySelector('.model-cell-status')?.textContent?.trim()).toBe('');

    const installedMenuItems = Array.from(rows[0].querySelectorAll('sl-menu-item'));
    expect(rows[0].querySelector('sl-dropdown sl-icon-button[name="three-dots"]')).not.toBeNull();
    expect(installedMenuItems.map(item => item.textContent?.trim())).toEqual([
      'Set as Default',
      'Open in explorer',
      'Delete',
    ]);

    const openExplorerItem = installedMenuItems[1] as HTMLElement;
    openExplorerItem.click();
    await page.waitForChanges();
    expect(openExplorerSpy).toHaveBeenCalledWith('D:\\Projects\\LocalMind\\models\\image\\checkpoints\\sd_turbo.safetensors');

    const uninstalledMenuItems = Array.from(rows[1].querySelectorAll('sl-menu-item'));
    expect(uninstalledMenuItems.map(item => item.textContent?.trim())).toEqual(['Download', 'Open in explorer']);
    expect(uninstalledMenuItems[1].hasAttribute('disabled')).toBe(true);
  });

  it('hides Open in explorer on non-Windows platforms', async () => {
    const installedStatus = makeStatus({
      installed: true,
      platform: 'macos',
      storage: { ...makeStatus().storage!, installedModelCount: 1, hasInstalledData: true },
    });
    jest.spyOn(imageGenService, 'getStatus').mockResolvedValue(installedStatus);
    jest.spyOn(imageGenService, 'getModels').mockResolvedValue({
      modelsDir: installedStatus.storage!.modelsDir,
      installedCount: 1,
      models: [
        {
          id: 'sd-turbo',
          name: 'SD Turbo',
          family: 'Stable Diffusion',
          description: 'Fast.',
          minVramGb: 4,
          sizeLabel: '2-4 GB',
          estimatedSizeBytes: 3_500_000_000,
          tags: [],
          supportsText2Img: true,
          supportsImg2Img: true,
          supportsRefEdit: false,
          defaultSteps: 4,
          defaultCfg: 1,
          defaultResolution: '512x512',
          localPath: '/models/sd_turbo.safetensors',
          installed: true,
          isCustom: false,
        },
      ],
    });

    const page = await newSpecPage({
      components: [LocalMindSettingsImageGen],
      html: '<localmind-settings-image-gen></localmind-settings-image-gen>',
    });
    await page.waitForChanges();

    const menuText = page.root!.shadowRoot!.querySelector('.model-row')?.textContent || '';
    expect(menuText).not.toContain('Open in explorer');
  });

  it('switches to a cloud provider, hides local engine controls, and commits draft key/model', async () => {
    (settingsService.updateSetting as jest.Mock).mockClear();
    jest.spyOn(imageGenService, 'getStatus').mockResolvedValue(makeStatus());
    const modelsSpy = jest.spyOn(imageGenService, 'getProviderModels').mockResolvedValue({
      provider: 'openrouter',
      defaultModel: 'google/gemini-3.1-flash-image',
      models: [{ id: 'google/gemini-3.1-flash-image', name: 'Google: Gemini 3.1 Flash Image', supportsRefEdit: true }],
    });
    const testSpy = jest.spyOn(imageGenService, 'testProvider').mockResolvedValue({ ok: true, message: 'Connected to OpenRouter.' });

    const page = await newSpecPage({
      components: [LocalMindSettingsImageGen],
      html: '<localmind-settings-image-gen></localmind-settings-image-gen>',
    });
    await page.waitForChanges();

    const providerSelect = page.root!.shadowRoot!.querySelector('#image-gen-provider') as HTMLSelectElement;
    providerSelect.value = 'openrouter';
    providerSelect.dispatchEvent(new CustomEvent('sl-change', { bubbles: true }));
    await page.waitForChanges();

    const shadow = page.root!.shadowRoot!;
    expect(modelsSpy).toHaveBeenCalledWith('openrouter', false);
    expect(shadow.querySelector('.engine-card')).toBeNull();
    expect(shadow.querySelector('.models-table')).toBeNull();
    expect(shadow.querySelector('#image-gen-cloud-api-key')).not.toBeNull();
    expect(shadow.textContent).not.toContain('Unload LLM before generating');

    const keyInput = shadow.querySelector('#image-gen-cloud-api-key') as HTMLInputElement;
    keyInput.value = '  sk-or-draft-123  ';
    keyInput.dispatchEvent(new CustomEvent('sl-input', { bubbles: true }));
    await page.waitForChanges();

    await page.rootInstance.testCloudConnection('openrouter');
    await page.waitForChanges();
    expect(testSpy).toHaveBeenCalledWith('openrouter', 'sk-or-draft-123');
    expect(shadow.textContent).toContain('Connected to OpenRouter.');

    await page.rootInstance.commitCurrentValues();
    expect(settingsService.updateSetting).toHaveBeenCalledWith('imageGenApiKeys', expect.objectContaining({ openrouter: 'sk-or-draft-123' }));
  });

  it('sorts the default model first, followed by other installed models, then uninstalled models', async () => {
    const previousDefault = settingsState.defaultImageModel;
    settingsState.defaultImageModel = 'qwen-image-2.1';
    try {
      const base = makeStatus();
      const installedStatus = makeStatus({
        installed: true,
        storage: { ...base.storage!, installedModelCount: 2, hasInstalledData: true },
      });
      jest.spyOn(imageGenService, 'getStatus').mockResolvedValue(installedStatus);
      jest.spyOn(imageGenService, 'getModels').mockResolvedValue({
        modelsDir: installedStatus.storage!.modelsDir,
        installedCount: 2,
        models: [
          {
            id: 'sd-turbo',
            name: 'SD Turbo',
            family: 'Stable Diffusion',
            description: 'Fast.',
            minVramGb: 4,
            sizeLabel: '2-4 GB',
            estimatedSizeBytes: 3_500_000_000,
            tags: [],
            defaultSteps: 4,
            defaultCfg: 1,
            defaultResolution: '512x512',
            installed: false,
            isCustom: false,
          },
          {
            id: 'sdxl-turbo',
            name: 'SDXL Turbo',
            family: 'SDXL',
            description: 'Fast SDXL.',
            minVramGb: 6,
            sizeLabel: '6-7 GB',
            estimatedSizeBytes: 7_000_000_000,
            tags: [],
            defaultSteps: 4,
            defaultCfg: 1,
            defaultResolution: '1024x1024',
            installed: true,
            isCustom: false,
          },
          {
            id: 'flux1-schnell',
            name: 'FLUX.1 Schnell',
            family: 'FLUX',
            description: 'Quick.',
            minVramGb: 12,
            sizeLabel: '12 GB',
            estimatedSizeBytes: 12_000_000_000,
            tags: [],
            defaultSteps: 4,
            defaultCfg: 1,
            defaultResolution: '1024x1024',
            installed: false,
            isCustom: false,
          },
          {
            id: 'qwen-image-2.1',
            name: 'Qwen-Image 2.1',
            family: 'Qwen',
            description: 'High quality.',
            minVramGb: 16,
            sizeLabel: '20 GB',
            estimatedSizeBytes: 20_000_000_000,
            tags: [],
            defaultSteps: 20,
            defaultCfg: 4,
            defaultResolution: '1024x1024',
            installed: true,
            isCustom: false,
          },
        ],
      });

      const page = await newSpecPage({
        components: [LocalMindSettingsImageGen],
        html: '<localmind-settings-image-gen></localmind-settings-image-gen>',
      });
      await page.waitForChanges();

      const names = Array.from(page.root!.shadowRoot!.querySelectorAll('.model-name')).map(el => el.textContent);
      expect(names).toEqual(['Qwen-Image 2.1', 'SDXL Turbo', 'SD Turbo', 'FLUX.1 Schnell']);
    } finally {
      settingsState.defaultImageModel = previousDefault;
    }
  });

  it('promotes the next installed model when the default model is deleted', async () => {
    const previousDefault = settingsState.defaultImageModel;
    settingsState.defaultImageModel = 'qwen-image-2.1';
    (settingsService.updateSetting as jest.Mock).mockClear();
    try {
      const base = makeStatus();
      const qwen = {
        id: 'qwen-image-2.1',
        name: 'Qwen-Image 2.1',
        family: 'Qwen',
        description: 'High quality.',
        minVramGb: 16,
        sizeLabel: '20 GB',
        estimatedSizeBytes: 20_000_000_000,
        tags: [],
        defaultSteps: 20,
        defaultCfg: 4,
        defaultResolution: '1024x1024',
        installed: true,
        isCustom: false,
      };
      const sdxl = {
        id: 'sdxl-turbo',
        name: 'SDXL Turbo',
        family: 'SDXL',
        description: 'Fast SDXL.',
        minVramGb: 6,
        sizeLabel: '6-7 GB',
        estimatedSizeBytes: 7_000_000_000,
        tags: [],
        defaultSteps: 4,
        defaultCfg: 1,
        defaultResolution: '1024x1024',
        installed: true,
        isCustom: false,
      };
      const sdTurbo = {
        id: 'sd-turbo',
        name: 'SD Turbo',
        family: 'Stable Diffusion',
        description: 'Fast.',
        minVramGb: 4,
        sizeLabel: '2-4 GB',
        estimatedSizeBytes: 3_500_000_000,
        tags: [],
        defaultSteps: 4,
        defaultCfg: 1,
        defaultResolution: '512x512',
        installed: false,
        isCustom: false,
      };
      const installedStatus = makeStatus({
        installed: true,
        storage: { ...base.storage!, installedModelCount: 2, hasInstalledData: true },
      });
      const afterFirstDeleteStatus = makeStatus({
        installed: true,
        storage: { ...base.storage!, installedModelCount: 1, hasInstalledData: true },
      });
      const afterSecondDeleteStatus = makeStatus({
        installed: true,
        storage: { ...base.storage!, installedModelCount: 0, hasInstalledData: true },
      });

      jest
        .spyOn(imageGenService, 'getStatus')
        .mockResolvedValueOnce(installedStatus)
        .mockResolvedValueOnce(afterFirstDeleteStatus)
        .mockResolvedValueOnce(afterSecondDeleteStatus);
      jest
        .spyOn(imageGenService, 'getModels')
        .mockResolvedValueOnce({ modelsDir: installedStatus.storage!.modelsDir, installedCount: 2, models: [sdTurbo, sdxl, qwen] })
        .mockResolvedValueOnce({ modelsDir: installedStatus.storage!.modelsDir, installedCount: 1, models: [sdTurbo, sdxl, { ...qwen, installed: false }] })
        .mockResolvedValueOnce({
          modelsDir: installedStatus.storage!.modelsDir,
          installedCount: 0,
          models: [sdTurbo, { ...sdxl, installed: false }, { ...qwen, installed: false }],
        });
      jest.spyOn(imageGenService, 'deleteModel').mockResolvedValue(undefined);

      const page = await newSpecPage({
        components: [LocalMindSettingsImageGen],
        html: '<localmind-settings-image-gen></localmind-settings-image-gen>',
      });
      await page.waitForChanges();

      await page.rootInstance.deleteModel(qwen);
      expect(settingsService.updateSetting).toHaveBeenCalledWith('defaultImageModel', 'sdxl-turbo');

      // Simulate store update so deleting the last installed model clears the default.
      settingsState.defaultImageModel = 'sdxl-turbo';
      await page.rootInstance.deleteModel(sdxl);
      expect(settingsService.updateSetting).toHaveBeenCalledWith('defaultImageModel', '');
    } finally {
      settingsState.defaultImageModel = previousDefault;
    }
  });

  it('resets image generation toggle settings to defaults', async () => {
    (settingsService.updateSetting as jest.Mock).mockClear();
    jest.spyOn(imageGenService, 'getStatus').mockResolvedValue(makeStatus());

    const page = await newSpecPage({
      components: [LocalMindSettingsImageGen],
      html: '<localmind-settings-image-gen></localmind-settings-image-gen>',
    });
    await page.waitForChanges();

    const resetButtons = Array.from(page.root!.shadowRoot!.querySelectorAll<HTMLElement>('sl-icon-button.reset-default-btn'));
    expect(resetButtons).toHaveLength(3);
    resetButtons[0].click();
    resetButtons[1].click();
    resetButtons[2].click();

    expect(settingsService.updateSetting).toHaveBeenCalledWith('imageGenEnabled', true);
    expect(settingsService.updateSetting).toHaveBeenCalledWith('imageGenProvider', 'local_sdcpp');
    expect(settingsService.updateSetting).toHaveBeenCalledWith('unloadLlmBeforeImageGen', false);
  });
});
