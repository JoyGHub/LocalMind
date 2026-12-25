import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { newSpecPage } from '@stencil/core/testing';

jest.mock('../../../services/settings.service', () => {
  const state = {
    defaultTtsVoice: '',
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

jest.mock('../../../services/alert.service', () => ({
  Alert: {
    success: jest.fn(),
    error: jest.fn(),
    notify: jest.fn(),
  },
}));

import { settingsService, settingsState } from '../../../services/settings.service';
import { TtsService } from '../../../services/tts.service';
import { TtsVoice } from '../../../types/interfaces';
import { LocalMindSettingsTts } from './localmind-settings-tts';

function makeVoices(): TtsVoice[] {
  return [
    {
      id: 'en_US-ryan-medium',
      name: 'Ryan',
      language: 'English (US)',
      locale: 'en_US',
      gender: 'Male',
      quality: 'Medium',
      sizeLabel: '~63.2 MB',
      builtIn: false,
      installed: false,
    },
    {
      id: 'en_US-amy-medium',
      name: 'Amy',
      language: 'English (US)',
      locale: 'en_US',
      gender: 'Female',
      quality: 'Medium',
      sizeLabel: '63.2 MB',
      builtIn: false,
      installed: true,
    },
    {
      id: 'en_US-hfc_female-medium',
      name: 'HFC Female',
      language: 'English (US)',
      locale: 'en_US',
      gender: 'Female',
      quality: 'Medium',
      sizeLabel: '63.2 MB',
      builtIn: true,
      installed: true,
    },
  ];
}

describe('localmind-settings-tts', () => {
  beforeEach(() => {
    settingsState.defaultTtsVoice = 'en_US-amy-medium';
    jest.clearAllMocks();
    TtsService.onStateChange = () => {};
    TtsService.cachedCacheKey = '';
    TtsService.cachedText = '';
    TtsService.cachedUrl = null;
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('renders voices in a unified sorted table with alphabetical installed and available groups', async () => {
    const voices = [
      ...makeVoices(),
      {
        id: 'en_GB-alba-medium',
        name: 'Alba',
        language: 'English (GB)',
        locale: 'en_GB',
        gender: 'Female',
        quality: 'Medium',
        sizeLabel: '~60.3 MB',
        builtIn: false,
        installed: false,
      },
      {
        id: 'en_US-lessac-medium',
        name: 'Lessac',
        language: 'English (US)',
        locale: 'en_US',
        gender: 'Female',
        quality: 'Medium',
        sizeLabel: '60.3 MB',
        builtIn: false,
        installed: true,
      },
      {
        id: 'en_GB-alan-medium',
        name: 'Alan',
        language: 'English (GB)',
        locale: 'en_GB',
        gender: 'Male',
        quality: 'Medium',
        sizeLabel: '60.3 MB',
        builtIn: false,
        installed: true,
      },
    ];
    jest.spyOn(TtsService, 'getVoices').mockResolvedValue({
      voices,
      builtInVoiceId: 'en_US-hfc_female-medium',
      voicesDir: 'models/tts',
    });

    const page = await newSpecPage({
      components: [LocalMindSettingsTts],
      html: '<localmind-settings-tts></localmind-settings-tts>',
    });
    await page.waitForChanges();

    const shadow = page.root!.shadowRoot!;
    expect(shadow.querySelector('.selected-name')?.textContent).toBe('Amy');
    expect(shadow.querySelector('.selected-size')?.textContent).toBe('English (US)');
    expect(shadow.querySelector('.voices-table')).not.toBeNull();
    expect(shadow.querySelector('.voice-tabs')).toBeNull();
    expect(shadow.textContent).toContain('4 / 6 installed');
    expect(shadow.textContent).toContain('models/tts');

    const names = Array.from(shadow.querySelectorAll('.voice-name')).map(el => el.textContent);
    expect(names).toEqual(['Amy', 'Alan', 'HFC Female', 'Lessac', 'Alba', 'Ryan']);

    const rows = Array.from(shadow.querySelectorAll('.voice-row'));
    expect(rows[0].classList.contains('is-default')).toBe(true);
    expect(rows[0].querySelector('.preview-voice-btn')).not.toBeNull();
    expect(rows[0].querySelector('.default-voice-btn')).toBeNull();
    expect(rows[0].querySelector('.delete-voice-btn')).not.toBeNull();
    expect(rows[2].querySelector('.default-voice-btn')).not.toBeNull();
    expect(rows[2].querySelector('.delete-voice-btn')).toBeNull();
    expect(rows[5].querySelector('.voice-cell-status')?.textContent?.trim()).toBe('');
    expect(rows[5].querySelector('.download-voice-btn')).not.toBeNull();
  });

  it('does not overwrite saved defaultTtsVoice when backend returns an empty voice list', async () => {
    jest.spyOn(TtsService, 'getVoices').mockResolvedValue({
      voices: [],
      builtInVoiceId: 'en_US-hfc_female-medium',
      voicesDir: 'models/tts',
    });

    const page = await newSpecPage({
      components: [LocalMindSettingsTts],
      html: '<localmind-settings-tts></localmind-settings-tts>',
    });
    await page.waitForChanges();

    expect(settingsService.updateSetting).not.toHaveBeenCalled();
    expect(settingsState.defaultTtsVoice).toBe('en_US-amy-medium');
  });

  it('keeps previewingVoiceId active across the synchronous stop inside TtsService.previewVoice', async () => {
    jest.spyOn(TtsService, 'getVoices').mockResolvedValue({
      voices: makeVoices(),
      builtInVoiceId: 'en_US-hfc_female-medium',
      voicesDir: 'models/tts',
    });
    jest.spyOn(TtsService, 'previewVoice').mockImplementation(async () => {
      TtsService.stop();
      TtsService.updateUI(true);
    });

    const page = await newSpecPage({
      components: [LocalMindSettingsTts],
      html: '<localmind-settings-tts></localmind-settings-tts>',
    });
    await page.waitForChanges();

    const amy = page.rootInstance.voices[1];
    await page.rootInstance.previewVoice(amy);
    await page.waitForChanges();

    expect(page.rootInstance.previewingVoiceId).toBe('en_US-amy-medium');
    expect(page.rootInstance.previewGenerating).toBe(true);
    const activeRow = page.root!.shadowRoot!.querySelector('.voice-row.is-previewing');
    expect(activeRow).not.toBeNull();
    expect(activeRow!.querySelector('.preview-voice-btn')?.getAttribute('name')).toBe('stop-fill');
  });

  it('uses localized preview sentences for non-English voices', async () => {
    const localizedVoices: TtsVoice[] = [
      {
        id: 'ro_RO-mihai-medium',
        name: 'Mihai',
        language: 'Romanian',
        locale: 'ro_RO',
        gender: 'Male',
        quality: 'Medium',
        sizeLabel: '~60.3 MB',
        builtIn: false,
        installed: true,
      },
      {
        id: 'es_ES-davefx-medium',
        name: 'Davefx',
        language: 'Spanish (ES)',
        locale: 'es_ES',
        gender: 'Male',
        quality: 'Medium',
        sizeLabel: '~60.3 MB',
        builtIn: false,
        installed: true,
      },
      {
        id: 'custom_ro_voice',
        name: 'custom_ro_voice',
        language: 'Custom',
        locale: '',
        gender: 'Unknown',
        quality: 'Custom',
        sizeLabel: '60 MB',
        builtIn: false,
        installed: true,
      },
    ];
    jest.spyOn(TtsService, 'getVoices').mockResolvedValue({
      voices: localizedVoices,
      builtInVoiceId: 'en_US-hfc_female-medium',
      voicesDir: 'models/tts',
    });
    const previewSpy = jest.spyOn(TtsService, 'previewVoice').mockResolvedValue(undefined);

    const page = await newSpecPage({
      components: [LocalMindSettingsTts],
      html: '<localmind-settings-tts></localmind-settings-tts>',
    });
    await page.waitForChanges();

    await page.rootInstance.previewVoice(localizedVoices[0]);
    await page.rootInstance.previewVoice(localizedVoices[1]);
    await page.rootInstance.previewVoice(localizedVoices[2]);

    expect(previewSpy).toHaveBeenNthCalledWith(1, 'ro_RO-mihai-medium', 'Salut! Aceasta este o probă de voce în limba română.');
    expect(previewSpy).toHaveBeenNthCalledWith(2, 'es_ES-davefx-medium', '¡Hola! Esta es una prueba de voz en español.');
    expect(previewSpy).toHaveBeenNthCalledWith(3, 'custom_ro_voice', 'Hello! This is a short voice preview in English.');
  });

  it('does not clobber a newer TtsService.onStateChange handler on disconnect', async () => {
    jest.spyOn(TtsService, 'getVoices').mockResolvedValue({
      voices: makeVoices(),
      builtInVoiceId: 'en_US-hfc_female-medium',
      voicesDir: 'models/tts',
    });

    const page = await newSpecPage({
      components: [LocalMindSettingsTts],
      html: '<localmind-settings-tts></localmind-settings-tts>',
    });
    await page.waitForChanges();

    const newerListener = jest.fn();
    TtsService.onStateChange = newerListener;
    page.root!.remove();

    expect(TtsService.onStateChange).toBe(newerListener);
  });

  it('stops active preview and invalidates cache when deleting a voice, and resets default voice', async () => {
    jest.spyOn(TtsService, 'getVoices').mockResolvedValue({
      voices: makeVoices(),
      builtInVoiceId: 'en_US-hfc_female-medium',
      voicesDir: 'models/tts',
    });
    const deleteSpy = jest.spyOn(TtsService, 'deleteVoice').mockResolvedValue(undefined);
    const stopSpy = jest.spyOn(TtsService, 'stop').mockImplementation(() => {});
    const invalidateSpy = jest.spyOn(TtsService, 'invalidateCacheForVoice').mockImplementation(() => {});

    const page = await newSpecPage({
      components: [LocalMindSettingsTts],
      html: '<localmind-settings-tts></localmind-settings-tts>',
    });
    await page.waitForChanges();

    page.rootInstance.previewingVoiceId = 'en_US-amy-medium';
    await page.rootInstance.deleteVoice(page.rootInstance.voices[1]);

    expect(stopSpy).toHaveBeenCalled();
    expect(deleteSpy).toHaveBeenCalledWith('en_US-amy-medium');
    expect(invalidateSpy).toHaveBeenCalledWith('en_US-amy-medium');
    expect(settingsService.updateSetting).toHaveBeenCalledWith('defaultTtsVoice', 'en_US-hfc_female-medium');

    const resetBtn = page.root!.shadowRoot!.querySelector('sl-icon-button.reset-default-btn') as HTMLElement;
    resetBtn.click();
    expect(settingsService.updateSetting).toHaveBeenCalledWith('defaultTtsVoice', 'en_US-hfc_female-medium');
  });

  it('filters the voices table by language without hiding the default voice dropdown options', async () => {
    const voices = [
      ...makeVoices(),
      {
        id: 'zh_CN-huayan-medium',
        name: 'Huayan',
        language: 'Chinese (CN)',
        locale: 'zh_CN',
        gender: 'Female',
        quality: 'Medium',
        sizeLabel: '~60.3 MB',
        builtIn: false,
        installed: false,
      },
      {
        id: 'ro_RO-mihai-medium',
        name: 'Mihai',
        language: 'Romanian',
        locale: 'ro_RO',
        gender: 'Male',
        quality: 'Medium',
        sizeLabel: '~60.3 MB',
        builtIn: false,
        installed: false,
      },
    ];
    jest.spyOn(TtsService, 'getVoices').mockResolvedValue({
      voices,
      builtInVoiceId: 'en_US-hfc_female-medium',
      voicesDir: 'models/tts',
    });

    const page = await newSpecPage({
      components: [LocalMindSettingsTts],
      html: '<localmind-settings-tts></localmind-settings-tts>',
    });
    await page.waitForChanges();

    const shadow = page.root!.shadowRoot!;
    const filterSelect = shadow.querySelector('.language-filter-select') as HTMLElement & { value: string };
    expect(filterSelect).not.toBeNull();
    const filterValues = Array.from(filterSelect.querySelectorAll('sl-option')).map(el => el.getAttribute('value'));
    // Option values must not contain spaces (Shoelace normalizes spaces to underscores)
    expect(filterValues).toEqual(['all', 'zh_CN', 'en_US', 'ro_RO']);
    expect(filterSelect.querySelector('.filter-selected-display .selected-name')?.textContent).toBe('All languages');
    expect(filterSelect.querySelector('.filter-selected-display .selected-size')?.textContent).toBe('5');

    filterSelect.value = 'zh_CN';
    filterSelect.dispatchEvent(new CustomEvent('sl-change', { bubbles: true }));
    await page.waitForChanges();

    const names = Array.from(shadow.querySelectorAll('.voice-name')).map(el => el.textContent);
    expect(names).toEqual(['Huayan']);
    expect(filterSelect.querySelector('.filter-selected-display .selected-name')?.textContent).toBe('Chinese (CN)');
    expect(filterSelect.querySelector('.filter-selected-display .selected-size')?.textContent).toBe('1');
    // Total installed count stays accurate and Default voice dropdown keeps all installed voices
    expect(shadow.textContent).toContain('2 / 5 installed');
    expect(shadow.querySelectorAll('.voice-dropdown sl-option')).toHaveLength(2);
  });
});
