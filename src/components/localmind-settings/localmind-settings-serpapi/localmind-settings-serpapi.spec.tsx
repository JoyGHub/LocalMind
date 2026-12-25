import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { newSpecPage } from '@stencil/core/testing';

jest.mock('../../../services/settings.service', () => {
  const state = {
    serpapiEnabled: false,
    serpapiApiKey: '',
    serpapiLensType: 'all',
    serpapiLanguage: 'en',
    serpapiCountry: '',
    serpapiSafeSearch: 'active',
    serpapiMaxResults: 8,
    serpapiNoCache: false,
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

jest.mock('../../../services/serpapi.service', () => ({
  serpApiService: {
    getAccountInfo: jest.fn(),
  },
}));

import { serpApiService } from '../../../services/serpapi.service';
import { settingsService, settingsState } from '../../../services/settings.service';
import { LocalMindSettingsSerpApi } from './localmind-settings-serpapi';

describe('localmind-settings-serpapi', () => {
  beforeEach(() => {
    Object.assign(settingsState, {
      serpapiEnabled: false,
      serpapiApiKey: '',
      serpapiLensType: 'all',
      serpapiLanguage: 'en',
      serpapiCountry: '',
      serpapiSafeSearch: 'active',
      serpapiMaxResults: 8,
      serpapiNoCache: false,
    });
    jest.clearAllMocks();
  });

  it('persists enable toggle, API key, and Google Lens options in settings state', async () => {
    const page = await newSpecPage({
      components: [LocalMindSettingsSerpApi],
      html: '<localmind-settings-serpapi></localmind-settings-serpapi>',
    });

    const shadow = page.root!.shadowRoot!;
    expect(shadow.querySelector('.settings-header')?.textContent).toBe('Reverse Image Search');

    const enabledSwitch = shadow.querySelector('#serpapi-enabled') as HTMLElement & { checked: boolean };
    enabledSwitch.checked = true;
    enabledSwitch.dispatchEvent(new CustomEvent('sl-change', { bubbles: true }));

    const keyInput = shadow.querySelector('#serpapi-api-key') as HTMLElement & { value: string };
    keyInput.value = 'serpapi-secret-123';
    keyInput.dispatchEvent(new CustomEvent('sl-input', { bubbles: true }));

    const lensSelect = shadow.querySelector('#serpapi-lens-type') as HTMLElement & { value: string };
    lensSelect.value = 'exact_matches';
    lensSelect.dispatchEvent(new CustomEvent('sl-change', { bubbles: true }));

    const maxSelect = shadow.querySelector('#serpapi-max-results') as HTMLElement & { value: string };
    maxSelect.value = '15';
    maxSelect.dispatchEvent(new CustomEvent('sl-change', { bubbles: true }));

    const safeSelect = shadow.querySelector('#serpapi-safe-search') as HTMLElement & { value: string };
    safeSelect.value = 'off';
    safeSelect.dispatchEvent(new CustomEvent('sl-change', { bubbles: true }));

    const countryInput = shadow.querySelector('#serpapi-country') as HTMLElement & { value: string };
    countryInput.value = 'JP';
    countryInput.dispatchEvent(new CustomEvent('sl-input', { bubbles: true }));

    const noCacheSwitch = shadow.querySelector('#serpapi-no-cache') as HTMLElement & { checked: boolean };
    noCacheSwitch.checked = true;
    noCacheSwitch.dispatchEvent(new CustomEvent('sl-change', { bubbles: true }));

    await page.waitForChanges();

    expect(settingsState.serpapiEnabled).toBe(true);
    expect(settingsState.serpapiApiKey).toBe('serpapi-secret-123');
    expect(settingsState.serpapiLensType).toBe('exact_matches');
    expect(settingsState.serpapiMaxResults).toBe(15);
    expect(settingsState.serpapiSafeSearch).toBe('off');
    expect(settingsState.serpapiCountry).toBe('jp');
    expect(settingsState.serpapiNoCache).toBe(true);
    expect(shadow.textContent).toContain('Active');
  });

  it('checks SerpApi quota and renders returned account stats', async () => {
    settingsState.serpapiApiKey = 'valid-key';
    jest.mocked(serpApiService.getAccountInfo).mockResolvedValue({
      status: 'success',
      accountStatus: 'Active',
      planName: 'Free Plan',
      searchesPerMonth: 250,
      thisMonthUsage: 10,
      planSearchesLeft: 240,
      extraCredits: 0,
      totalSearchesLeft: 240,
      hourlyRateLimit: 50,
      renewalDate: '2027-01-25',
    });

    const page = await newSpecPage({
      components: [LocalMindSettingsSerpApi],
      html: '<localmind-settings-serpapi></localmind-settings-serpapi>',
    });

    const shadow = page.root!.shadowRoot!;
    const testBtn = shadow.querySelector('.api-key-control sl-button') as HTMLElement;
    expect(testBtn?.textContent?.trim()).toBe('Test');

    testBtn.click();
    await page.waitForChanges();
    await Promise.resolve();
    await page.waitForChanges();

    expect(serpApiService.getAccountInfo).toHaveBeenCalledWith('valid-key');
    expect(shadow.querySelector('.quota-card')).not.toBeNull();
    expect(shadow.textContent).toContain('Free Plan');
    expect(shadow.textContent).toContain('240');
    expect(shadow.textContent).toContain('50/hr');
  });

  it('resets toggle and default controls to their defaults', async () => {
    const page = await newSpecPage({
      components: [LocalMindSettingsSerpApi],
      html: '<localmind-settings-serpapi></localmind-settings-serpapi>',
    });

    const resetButtons = Array.from(page.root!.shadowRoot!.querySelectorAll<HTMLElement>('sl-icon-button.reset-default-btn'));
    expect(resetButtons).toHaveLength(7);
    resetButtons.forEach(btn => btn.click());

    expect(settingsService.updateSetting).toHaveBeenCalledWith('serpapiEnabled', false);
    expect(settingsService.updateSetting).toHaveBeenCalledWith('serpapiLensType', 'all');
    expect(settingsService.updateSetting).toHaveBeenCalledWith('serpapiMaxResults', 8);
    expect(settingsService.updateSetting).toHaveBeenCalledWith('serpapiSafeSearch', 'active');
    expect(settingsService.updateSetting).toHaveBeenCalledWith('serpapiLanguage', 'en');
    expect(settingsService.updateSetting).toHaveBeenCalledWith('serpapiCountry', '');
    expect(settingsService.updateSetting).toHaveBeenCalledWith('serpapiNoCache', false);
  });
});
