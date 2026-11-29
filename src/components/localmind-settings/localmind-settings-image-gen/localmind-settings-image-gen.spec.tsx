import { afterEach, describe, expect, it, jest } from '@jest/globals';
import { newSpecPage } from '@stencil/core/testing';

jest.mock('../../../services/settings.service', () => ({
  settingsState: {
    imageGenEnabled: true,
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
});
