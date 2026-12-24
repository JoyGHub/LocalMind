import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { newSpecPage } from '@stencil/core/testing';

const mockSettingsState = {
  language: 'English',
  theme: 'System' as 'System' | 'Light' | 'Dark',
  accentColor: '#4f46e5',
};

const mockUpdateSetting = jest.fn((key: string, value: any) => {
  (mockSettingsState as any)[key] = value;
});

jest.mock('../../../services/settings.service', () => ({
  settingsState: mockSettingsState,
  settingsService: {
    updateSetting: mockUpdateSetting,
  },
}));

import { LocalMindSettingsAppearance } from './localmind-settings-appearance';

describe('localmind-settings-appearance', () => {
  beforeEach(() => {
    mockSettingsState.language = 'English';
    mockSettingsState.theme = 'System';
    mockSettingsState.accentColor = '#4f46e5';
    mockUpdateSetting.mockClear();
  });

  it('renders three accessible theme mode preview cards and updates settings on click', async () => {
    const page = await newSpecPage({
      components: [LocalMindSettingsAppearance],
      html: '<localmind-settings-appearance></localmind-settings-appearance>',
    });

    const cards = Array.from(page.root!.shadowRoot!.querySelectorAll<HTMLButtonElement>('.theme-card'));
    expect(cards).toHaveLength(3);
    expect(cards.map(c => c.getAttribute('aria-checked'))).toEqual(['true', 'false', 'false']);

    cards[2].click();
    await page.waitForChanges();

    expect(mockUpdateSetting).toHaveBeenCalledWith('theme', 'Dark');
    expect(cards.map(c => c.getAttribute('aria-checked'))).toEqual(['false', 'false', 'true']);

    const committed = await page.rootInstance.commitCurrentValues();
    expect(committed.theme).toBe('Dark');
  });

  it('supports arrow-key navigation across theme cards', async () => {
    const page = await newSpecPage({
      components: [LocalMindSettingsAppearance],
      html: '<localmind-settings-appearance></localmind-settings-appearance>',
    });

    const cards = Array.from(page.root!.shadowRoot!.querySelectorAll<HTMLButtonElement>('.theme-card'));
    cards[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    await page.waitForChanges();

    expect(mockUpdateSetting).toHaveBeenCalledWith('theme', 'Light');
    expect(cards[1].getAttribute('aria-checked')).toBe('true');
  });
});
