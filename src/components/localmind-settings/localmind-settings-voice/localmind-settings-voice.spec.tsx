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
    ]),
    preloadModel: jest.fn(async () => ({
      backendOnline: true,
      activeModel: 'small',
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
});
