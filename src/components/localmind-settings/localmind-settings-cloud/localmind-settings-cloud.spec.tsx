import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { h } from '@stencil/core';
import { newSpecPage } from '@stencil/core/testing';
import type { CloudModelPricing, OllamaCloudCreditBalance, OllamaCloudUsage, OllamaModel } from '../../../types/interfaces';

const mockSettingsState = {
  ollamaCloudApiKey: '',
  showInlineMessageCost: true,
  conversationCostWarningUsd: 0,
};

const mockCloudPricingState: {
  pricingMap: Record<string, CloudModelPricing>;
  pricingFetchedAt: string | null;
  pricingSources: string[];
  pricingLoading: boolean;
  pricingError: string | null;
  balance: OllamaCloudCreditBalance | null;
  balanceConfigured: boolean;
  balanceLoading: boolean;
  balanceError: string | null;
  usage: OllamaCloudUsage | null;
  usageRange: '24h' | '7d' | '30d';
  usageLoading: boolean;
  usageError: string | null;
} = {
  pricingMap: {},
  pricingFetchedAt: null,
  pricingSources: [],
  pricingLoading: false,
  pricingError: null,
  balance: null,
  balanceConfigured: false,
  balanceLoading: false,
  balanceError: null,
  usage: null,
  usageRange: '24h',
  usageLoading: false,
  usageError: null,
};

const mockUpdateSetting = jest.fn((key: string, value: any) => {
  (mockSettingsState as any)[key] = value;
});
const mockSaveSettings = jest.fn();
const mockLoadPricing = jest.fn(async () => {});
const mockRefreshBalance = jest.fn(async () => {});
const mockFetchUsage = jest.fn(async () => {});
const mockResolvePricingForModel = jest.fn<(model: string) => CloudModelPricing | null>(() => null);
const mockAlertSuccess = jest.fn();
const mockAlertError = jest.fn();

jest.mock('../../../services/settings.service', () => ({
  settingsState: mockSettingsState,
  settingsService: {
    updateSetting: mockUpdateSetting,
    saveSettings: mockSaveSettings,
  },
}));

jest.mock('../../../services/cloud-pricing.service', () => ({
  cloudPricingState: mockCloudPricingState,
  cloudPricingService: {
    loadPricing: mockLoadPricing,
    refreshBalance: mockRefreshBalance,
    fetchUsage: mockFetchUsage,
    resolvePricingForModel: mockResolvePricingForModel,
  },
}));

jest.mock('../../../services/alert.service', () => ({
  Alert: {
    success: mockAlertSuccess,
    error: mockAlertError,
  },
}));

import { LocalMindSettingsCloud } from './localmind-settings-cloud';

async function createPage(models: OllamaModel[] = []) {
  const page = await newSpecPage({
    components: [LocalMindSettingsCloud],
    template: () => <localmind-settings-cloud models={models}></localmind-settings-cloud>,
  });
  await page.waitForChanges();
  return page;
}

describe('localmind-settings-cloud', () => {
  beforeEach(() => {
    mockSettingsState.ollamaCloudApiKey = '';
    mockSettingsState.showInlineMessageCost = true;
    mockSettingsState.conversationCostWarningUsd = 0;

    mockCloudPricingState.pricingMap = {};
    mockCloudPricingState.pricingFetchedAt = null;
    mockCloudPricingState.pricingSources = [];
    mockCloudPricingState.pricingLoading = false;
    mockCloudPricingState.pricingError = null;
    mockCloudPricingState.balance = null;
    mockCloudPricingState.balanceConfigured = false;
    mockCloudPricingState.balanceLoading = false;
    mockCloudPricingState.balanceError = null;
    mockCloudPricingState.usage = null;
    mockCloudPricingState.usageRange = '24h';
    mockCloudPricingState.usageLoading = false;
    mockCloudPricingState.usageError = null;

    mockUpdateSetting.mockClear();
    mockSaveSettings.mockClear();
    mockLoadPricing.mockClear();
    mockRefreshBalance.mockClear();
    mockFetchUsage.mockClear();
    mockResolvePricingForModel.mockReset();
    mockResolvePricingForModel.mockReturnValue(null);
    mockAlertSuccess.mockClear();
    mockAlertError.mockClear();
  });

  it('omits settings-description and custom rate override UI while keeping core controls and pricing', async () => {
    mockCloudPricingState.pricingMap = {
      beam: {
        model: 'beam',
        inputPerMillion: 0.25,
        cachedInputPerMillion: 0.05,
        outputPerMillion: 1.0,
        source: 'ollama',
        updatedAt: '2026-12-25T10:00:00.000Z',
      },
    };
    mockCloudPricingState.pricingFetchedAt = '2026-12-25T10:00:00.000Z';
    mockCloudPricingState.pricingSources = ['ollama'];

    const page = await createPage();
    const shadow = page.root!.shadowRoot!;

    expect(shadow.querySelector('.settings-description')).toBeNull();
    expect(shadow.querySelector('.override-form')).toBeNull();
    expect(shadow.textContent).not.toContain('Custom Rate Override');
    expect(shadow.querySelectorAll('.setting-card')).toHaveLength(4);
    expect(shadow.querySelectorAll('.pricing-row')).toHaveLength(1);
    expect(shadow.querySelector('sl-icon-button.reset-default-btn')).not.toBeNull();
    expect(shadow.querySelectorAll('sl-icon-button.reset-default-btn')).toHaveLength(3);
    expect(shadow.querySelector('.credits-card')).toBeNull();
    expect(shadow.querySelector('.usage-card')).toBeNull();
  });

  it('renders credits and usage cards when connected and switches usage range', async () => {
    mockCloudPricingState.balanceConfigured = true;
    mockCloudPricingState.balance = {
      included: {
        balance_usd: 15,
        allowance_usd: 20,
        period: { from: '2026-12-01T00:00:00Z', until: '2027-01-01T00:00:00Z' },
        session: { remaining_percent: 80, resets_at: '2026-12-26T00:00:00Z' },
        weekly: { remaining_percent: 65, resets_at: '2026-12-30T00:00:00Z' },
      },
      purchased: { balance_usd: 5 },
    };
    mockCloudPricingState.usage = {
      range: '24h',
      scope: 'self',
      granularity: 'hour',
      from: '2026-12-24T19:00:00Z',
      until: '2026-12-25T19:00:00Z',
      totals: {
        request_count: 12,
        usage_usd: 0.42,
        input_tokens: 15000,
        cached_input_tokens: 3000,
        output_tokens: 4500,
      },
      buckets: [],
    };

    const page = await createPage();
    const shadow = page.root!.shadowRoot!;

    expect(shadow.querySelector('.status-connected')).not.toBeNull();
    expect(shadow.querySelector('.credits-card')).not.toBeNull();
    expect(shadow.querySelector('.usage-card')).not.toBeNull();
    expect(shadow.querySelectorAll('.usage-stat')).toHaveLength(5);

    const rangeButtons = Array.from(shadow.querySelectorAll<HTMLButtonElement>('.range-btn'));
    expect(rangeButtons).toHaveLength(3);
    rangeButtons[1].click();
    expect(mockFetchUsage).toHaveBeenCalledWith('7d');
  });

  it('resets cost display preferences to defaults and commits current values', async () => {
    mockSettingsState.ollamaCloudApiKey = ' initial-key ';
    mockSettingsState.showInlineMessageCost = false;
    mockSettingsState.conversationCostWarningUsd = 2.5;

    const page = await createPage();
    const shadow = page.root!.shadowRoot!;

    const resetButtons = Array.from(shadow.querySelectorAll<HTMLElement>('sl-icon-button.reset-default-btn'));
    expect(resetButtons).toHaveLength(3);
    resetButtons[0].click();
    resetButtons[1].click();
    resetButtons[2].click();
    await page.waitForChanges();

    expect(mockUpdateSetting).toHaveBeenCalledWith('blockLocalToolsOnCloud', false);
    expect(mockUpdateSetting).toHaveBeenCalledWith('showInlineMessageCost', true);
    expect(mockUpdateSetting).toHaveBeenCalledWith('conversationCostWarningUsd', 0);

    await page.rootInstance.commitCurrentValues();
    expect(mockUpdateSetting).toHaveBeenCalledWith('ollamaCloudApiKey', 'initial-key');
    expect(mockUpdateSetting).toHaveBeenCalledWith('blockLocalToolsOnCloud', false);
    expect(mockUpdateSetting).toHaveBeenCalledWith('showInlineMessageCost', true);
    expect(mockUpdateSetting).toHaveBeenCalledWith('conversationCostWarningUsd', 0);
  });
});
