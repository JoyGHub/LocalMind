import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { newSpecPage } from '@stencil/core/testing';

jest.mock('../../../services/settings.service', () => {
  const state = {
    transcriptionModel: 'small',
    transcriptionLanguage: 'auto',
    transcriptionDevice: 'auto',
    transcriptionComputeType: 'auto',
    keepWhisperLoaded: true,
  };
  return {
    settingsState: state,
    settingsService: {
      updateSetting: jest.fn((key: string, value: unknown) => {
        (state as Record<string, unknown>)[key] = value;
      }),
    },
  };
});

jest.mock('../../../services/speech-recognition.service', () => ({
  audioRecorderService: {
    getStatus: jest.fn(async () => ({
      backendOnline: true,
      activeModel: 'small',
      actualDevice: 'cpu',
      gpuName: null,
      computeType: 'int8',
      fallbackReason: null,
      isLoaded: false,
    })),
    getModels: jest.fn(async () => [
      {
        id: 'tiny',
        repoId: 'Systran/faster-whisper-tiny',
        name: 'Tiny',
        description: 'Fastest response time.',
        sizeLabel: '~75 MB',
        vramLabel: '~0.4 GB VRAM',
        speedTier: 'Instant',
        languages: 'Multilingual',
        recommended: false,
        installed: false,
      },
      {
        id: 'small',
        repoId: 'Systran/faster-whisper-small',
        name: 'Small',
        description: 'Small model',
        sizeLabel: '~480 MB',
        vramLabel: '~0.8 GB VRAM',
        speedTier: 'Fast',
        languages: 'Multilingual',
        recommended: true,
        installed: true,
      },
      {
        id: 'medium',
        repoId: 'Systran/faster-whisper-medium',
        name: 'Medium',
        description: 'High accuracy.',
        sizeLabel: '~1.5 GB',
        vramLabel: '~1.8 GB VRAM',
        speedTier: 'High Accuracy',
        languages: 'Multilingual',
        recommended: false,
        installed: true,
      },
    ]),
    preloadModel: jest.fn(async (model?: string) => ({
      backendOnline: true,
      activeModel: model || 'small',
      actualDevice: 'cpu',
      gpuName: null,
      computeType: 'int8',
      fallbackReason: null,
      isLoaded: true,
    })),
    unloadModel: jest.fn(async () => ({
      backendOnline: true,
      activeModel: 'small',
      actualDevice: 'cpu',
      gpuName: null,
      computeType: 'int8',
      fallbackReason: null,
      isLoaded: false,
    })),
    downloadModel: jest.fn(async () => ({
      backendOnline: true,
      activeModel: 'small',
      actualDevice: 'cpu',
      gpuName: null,
      computeType: 'int8',
      fallbackReason: null,
      isLoaded: false,
    })),
    deleteModel: jest.fn(async () => undefined),
  },
}));

jest.mock('../../../services/alert.service', () => ({
  Alert: {
    success: jest.fn(),
    error: jest.fn(),
  },
}));

import { settingsService, settingsState } from '../../../services/settings.service';
import { audioRecorderService } from '../../../services/speech-recognition.service';
import { Alert } from '../../../services/alert.service';
import { WhisperModelInfo, WhisperStatus } from '../../../types/interfaces';
import { LocalMindSettingsVoice } from './localmind-settings-voice';

describe('localmind-settings-voice', () => {
  beforeEach(() => {
    Object.assign(settingsState, {
      transcriptionModel: 'small',
      transcriptionLanguage: 'auto',
      transcriptionDevice: 'auto',
      transcriptionComputeType: 'auto',
      keepWhisperLoaded: true,
    });
    jest.clearAllMocks();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('renders header, runtime summary, and sorted models table', async () => {
    const page = await newSpecPage({
      components: [LocalMindSettingsVoice],
      html: '<localmind-settings-voice></localmind-settings-voice>',
    });
    await page.waitForChanges();

    const shadow = page.root!.shadowRoot!;
    expect(shadow.querySelector('.settings-header')?.textContent).toBe('Voice & Dictation');
    expect(shadow.querySelector('.engine-title')?.textContent).toBe('faster-whisper');
    expect(shadow.querySelector('.engine-meta-line')?.textContent).toBe('Small · CPU · int8');
    expect(shadow.querySelector('.status-notice.danger')).toBeNull();
    expect(shadow.textContent).toContain('2 / 3 installed');

    const modelNames = Array.from(shadow.querySelectorAll('.model-name')).map(el => el.textContent);
    expect(modelNames).toEqual(['Small', 'Medium', 'Tiny']);

    const rows = Array.from(shadow.querySelectorAll('.model-row'));
    expect(rows[0].classList.contains('is-default')).toBe(true);
    expect(rows[0].querySelector('.default-model-btn')).toBeNull();
    expect(rows[0].querySelector('.delete-model-btn')).not.toBeNull();
    expect(rows[1].querySelector('.default-model-btn')).not.toBeNull();
    expect(rows[2].querySelector('.download-model-btn')).not.toBeNull();
    expect(rows[2].querySelector('.model-cell-status')?.textContent?.trim()).toBe('');
  });

  it('updates and commits language, device, and precision preferences', async () => {
    const page = await newSpecPage({
      components: [LocalMindSettingsVoice],
      html: '<localmind-settings-voice></localmind-settings-voice>',
    });
    await page.waitForChanges();

    const selects = Array.from(page.root!.shadowRoot!.querySelectorAll('sl-select')) as Array<HTMLElement & { value: string }>;
    selects[0].value = 'ro';
    selects[0].dispatchEvent(new CustomEvent('sl-change', { bubbles: true }));
    selects[1].value = 'cpu';
    selects[1].dispatchEvent(new CustomEvent('sl-change', { bubbles: true }));
    selects[2].value = 'int8';
    selects[2].dispatchEvent(new CustomEvent('sl-change', { bubbles: true }));

    await page.rootInstance.commitCurrentValues();

    expect(settingsState.transcriptionLanguage).toBe('ro');
    expect(settingsState.transcriptionDevice).toBe('cpu');
    expect(settingsState.transcriptionComputeType).toBe('int8');
    expect(settingsService.updateSetting).toHaveBeenCalledWith('transcriptionLanguage', 'ro');
    expect(settingsService.updateSetting).toHaveBeenCalledWith('transcriptionDevice', 'cpu');
    expect(settingsService.updateSetting).toHaveBeenCalledWith('transcriptionComputeType', 'int8');
  });

  it('disables GPU-only precision options in CPU mode and warns if one is already selected', async () => {
    settingsState.transcriptionDevice = 'cpu';
    settingsState.transcriptionComputeType = 'int8_float16';

    const page = await newSpecPage({
      components: [LocalMindSettingsVoice],
      html: '<localmind-settings-voice></localmind-settings-voice>',
    });
    await page.waitForChanges();

    const shadow = page.root!.shadowRoot!;
    const computeSelect = shadow.querySelector('sl-select[aria-label="Precision"]')!;
    const options = Array.from(computeSelect.querySelectorAll('sl-option'));
    expect(options.find(opt => opt.getAttribute('value') === 'int8_float16')?.hasAttribute('disabled')).toBe(false);
    expect(options.find(opt => opt.getAttribute('value') === 'float16')?.hasAttribute('disabled')).toBe(true);
    expect(shadow.querySelector('.setting-feedback.warning')?.textContent).toContain('CPU mode uses int8 instead.');
  });

  it('distinguishes intentional CPU mode from CUDA fallback and shows Reload when config diverges', async () => {
    jest.spyOn(audioRecorderService, 'getStatus').mockResolvedValue({
      backendOnline: true,
      activeModel: 'small',
      actualDevice: 'cpu',
      gpuName: null,
      computeType: 'int8',
      fallbackReason: 'No CUDA-capable GPU detected by CTranslate2.',
      isLoaded: true,
    });

    const page = await newSpecPage({
      components: [LocalMindSettingsVoice],
      html: '<localmind-settings-voice></localmind-settings-voice>',
    });
    await page.waitForChanges();

    const shadow = page.root!.shadowRoot!;
    expect(shadow.querySelector('.engine-meta-line')?.textContent).toContain('CPU Fallback');
    expect(shadow.querySelector('.runtime-notice.warning')?.textContent).toContain('No CUDA-capable GPU detected');
    expect(shadow.textContent).not.toContain('Unload VRAM');
    expect(shadow.textContent).toContain('Unload');

    settingsState.transcriptionModel = 'medium';
    page.rootInstance.syncFromSettings();
    await page.waitForChanges();

    const actionLabels = Array.from(shadow.querySelectorAll('.engine-actions sl-button')).map(btn => btn.textContent?.trim());
    expect(actionLabels).toEqual(['Reload', 'Unload']);
  });

  it('shows offline banner when backend is unavailable and retries on click', async () => {
    const statusSpy = jest.spyOn(audioRecorderService, 'getStatus').mockResolvedValueOnce({
      backendOnline: false,
      activeModel: 'small',
      actualDevice: 'cpu',
      gpuName: null,
      computeType: null,
      fallbackReason: null,
      isLoaded: false,
    });

    const page = await newSpecPage({
      components: [LocalMindSettingsVoice],
      html: '<localmind-settings-voice></localmind-settings-voice>',
    });
    await page.waitForChanges();

    const shadow = page.root!.shadowRoot!;
    expect(shadow.querySelector('.status-notice.danger')).not.toBeNull();
    expect(shadow.querySelector('.status-badge.status-error')?.textContent?.trim()).toBe('Offline');

    const retryBtn = shadow.querySelector('.status-notice.danger sl-button') as HTMLElement;
    retryBtn.click();
    await page.waitForChanges();

    expect(statusSpy).toHaveBeenCalledTimes(2);
    expect(shadow.querySelector('.status-notice.danger')).toBeNull();
    expect(shadow.querySelector('.models-table')).not.toBeNull();
  });

  it('unloads when keep-loaded is disabled and warms the model when enabled', async () => {
    jest.spyOn(audioRecorderService, 'getStatus').mockResolvedValue({
      backendOnline: true,
      activeModel: 'small',
      actualDevice: 'cpu',
      gpuName: null,
      computeType: 'int8',
      fallbackReason: null,
      isLoaded: true,
    });
    const page = await newSpecPage({
      components: [LocalMindSettingsVoice],
      html: '<localmind-settings-voice></localmind-settings-voice>',
    });
    await page.waitForChanges();

    const keepLoadedSwitch = page.root!.shadowRoot!.querySelector('sl-switch') as HTMLElement & { checked: boolean };
    keepLoadedSwitch.checked = false;
    keepLoadedSwitch.dispatchEvent(new CustomEvent('sl-change', { bubbles: true }));
    await page.waitForChanges();

    expect(audioRecorderService.unloadModel).toHaveBeenCalledTimes(1);
    expect(settingsState.keepWhisperLoaded).toBe(false);

    keepLoadedSwitch.checked = true;
    keepLoadedSwitch.dispatchEvent(new CustomEvent('sl-change', { bubbles: true }));
    await page.waitForChanges();

    expect(audioRecorderService.preloadModel).toHaveBeenCalledWith('small');
    expect(settingsState.keepWhisperLoaded).toBe(true);
  });

  it('does not warm or preload Whisper when no model is installed', async () => {
    jest.spyOn(audioRecorderService, 'getModels').mockResolvedValue([]);
    const page = await newSpecPage({
      components: [LocalMindSettingsVoice],
      html: '<localmind-settings-voice></localmind-settings-voice>',
    });
    await page.waitForChanges();

    const voiceSettings = page.rootInstance as LocalMindSettingsVoice;
    await voiceSettings.handleWarmUp();
    const keepLoadedSwitch = page.root!.shadowRoot!.querySelector('sl-switch') as HTMLElement & { checked: boolean };
    keepLoadedSwitch.checked = true;
    keepLoadedSwitch.dispatchEvent(new CustomEvent('sl-change', { bubbles: true }));
    await page.waitForChanges();

    expect(audioRecorderService.preloadModel).not.toHaveBeenCalled();
    expect(Alert.error).toHaveBeenCalledWith('Download the selected Whisper model before warming it up.');
    expect(settingsState.keepWhisperLoaded).toBe(true);
  });

  it('auto-selects a downloaded model when none is installed and falls back when deleting the active model', async () => {
    const initialModels: WhisperModelInfo[] = [
      {
        id: 'tiny',
        repoId: 'Systran/faster-whisper-tiny',
        name: 'Tiny',
        description: 'Fastest response time.',
        sizeLabel: '~75 MB',
        vramLabel: '~0.4 GB VRAM',
        speedTier: 'Instant',
        languages: 'Multilingual',
        recommended: false,
        installed: false,
      },
      {
        id: 'medium',
        repoId: 'Systran/faster-whisper-medium',
        name: 'Medium',
        description: 'High accuracy.',
        sizeLabel: '~1.5 GB',
        vramLabel: '~1.8 GB VRAM',
        speedTier: 'High Accuracy',
        languages: 'Multilingual',
        recommended: false,
        installed: false,
      },
    ];
    const afterDownload: WhisperModelInfo[] = initialModels.map(m => (m.id === 'tiny' ? { ...m, installed: true } : m));
    const afterDelete: WhisperModelInfo[] = [
      { ...initialModels[0], installed: false },
      { ...initialModels[1], installed: true },
    ];

    const getModelsSpy = jest
      .spyOn(audioRecorderService, 'getModels')
      .mockResolvedValueOnce(initialModels)
      .mockResolvedValueOnce(afterDownload)
      .mockResolvedValueOnce(afterDelete);

    const page = await newSpecPage({
      components: [LocalMindSettingsVoice],
      html: '<localmind-settings-voice></localmind-settings-voice>',
    });
    await page.waitForChanges();

    const voiceSettings = page.rootInstance as LocalMindSettingsVoice;
    await voiceSettings.handleDownloadModel('tiny');
    expect(settingsState.transcriptionModel).toBe('tiny');

    await voiceSettings.handleDeleteModel('tiny');
    expect(getModelsSpy).toHaveBeenCalledTimes(3);
    expect(settingsState.transcriptionModel).toBe('medium');
  });

  it('resets preference settings to their defaults', async () => {
    settingsState.transcriptionLanguage = 'ro';
    settingsState.transcriptionDevice = 'cpu';
    settingsState.transcriptionComputeType = 'int8';
    settingsState.keepWhisperLoaded = false;

    const page = await newSpecPage({
      components: [LocalMindSettingsVoice],
      html: '<localmind-settings-voice></localmind-settings-voice>',
    });
    await page.waitForChanges();

    const resetBtns = Array.from(page.root!.shadowRoot!.querySelectorAll('sl-icon-button.reset-default-btn')) as HTMLElement[];
    expect(resetBtns).toHaveLength(4);
    resetBtns.forEach(btn => btn.click());
    await page.waitForChanges();

    expect(settingsState.transcriptionLanguage).toBe('auto');
    expect(settingsState.transcriptionDevice).toBe('auto');
    expect(settingsState.transcriptionComputeType).toBe('auto');
    expect(settingsState.keepWhisperLoaded).toBe(true);
  });

  it('ignores stale async status responses after disconnect', async () => {
    let resolveStatus!: (value: WhisperStatus) => void;
    jest.spyOn(audioRecorderService, 'getStatus').mockImplementation(
      () =>
        new Promise<WhisperStatus>(resolve => {
          resolveStatus = resolve;
        }),
    );

    const page = await newSpecPage({
      components: [LocalMindSettingsVoice],
      html: '<localmind-settings-voice></localmind-settings-voice>',
    });

    page.root!.remove();
    resolveStatus({
      backendOnline: true,
      activeModel: 'medium',
      actualDevice: 'cuda',
      gpuName: 'RTX 4090',
      computeType: 'int8_float16',
      fallbackReason: null,
      isLoaded: true,
    });
    await Promise.resolve();

    expect(audioRecorderService.getModels).not.toHaveBeenCalled();
  });
});
