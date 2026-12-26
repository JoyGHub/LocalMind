import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { newSpecPage } from '@stencil/core/testing';

const mockSettingsState = {
  language: 'English',
  theme: 'System' as 'System' | 'Light' | 'Dark',
  accentColor: '#4f46e5',
  snowfallMode: 'seasonal' as 'seasonal' | 'always' | 'off',
  snowfallDensity: 100,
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
import * as holidaySeason from '../../../utils/holiday-season';

describe('localmind-settings-appearance', () => {
  beforeEach(() => {
    mockSettingsState.language = 'English';
    mockSettingsState.theme = 'System';
    mockSettingsState.accentColor = '#4f46e5';
    mockSettingsState.snowfallMode = 'seasonal';
    mockSettingsState.snowfallDensity = 100;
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

  it('displays Theme title and updates accent color from the preset palette card', async () => {
    const page = await newSpecPage({
      components: [LocalMindSettingsAppearance],
      html: '<localmind-settings-appearance></localmind-settings-appearance>',
    });

    const shadow = page.root!.shadowRoot!;
    expect(shadow.querySelector('.setting-title')?.textContent).toBe('Theme');
    expect(shadow.querySelector('sl-color-picker')).toBeNull();
    expect(shadow.querySelector('.setting-card.setting-card-inline .accent-trigger')).not.toBeNull();
    expect(shadow.querySelector('.accent-trigger-label')?.textContent).toBe('Indigo');

    const hideMock = jest.fn(async () => {});
    const dropdown = shadow.querySelector('sl-dropdown') as HTMLElement & { hide?: () => Promise<void> };
    dropdown.hide = hideMock;

    const options = Array.from(shadow.querySelectorAll<HTMLButtonElement>('.accent-swatch-option'));
    expect(options.length).toBeGreaterThanOrEqual(7);

    const cyanOption = options.find(btn => btn.textContent?.includes('Cyan'))!;
    expect(cyanOption).toBeDefined();
    cyanOption.click();
    await page.waitForChanges();

    expect(mockUpdateSetting).toHaveBeenCalledWith('accentColor', '#06b6d4');
    expect(hideMock).toHaveBeenCalledTimes(1);
    expect(shadow.querySelector('.accent-trigger-label')?.textContent).toBe('Cyan');
    expect(shadow.querySelector('.accent-trigger-hex')?.textContent).toBe('#06B6D4');
    expect(cyanOption.getAttribute('aria-selected')).toBe('true');

    const committed = await page.rootInstance.commitCurrentValues();
    expect(committed.accentColor).toBe('#06b6d4');
  });

  it('falls back to showing the hex code for a custom saved accent color', async () => {
    mockSettingsState.accentColor = '#123abc';
    const page = await newSpecPage({
      components: [LocalMindSettingsAppearance],
      html: '<localmind-settings-appearance></localmind-settings-appearance>',
    });

    const shadow = page.root!.shadowRoot!;
    expect(shadow.querySelector('.accent-trigger-label')).toBeNull();
    expect(shadow.querySelector('.accent-trigger-hex')?.textContent).toBe('#123ABC');
  });

  it('renders Holiday Snowfall under Accent Color and updates via sl-change', async () => {
    const page = await newSpecPage({
      components: [LocalMindSettingsAppearance],
      html: '<localmind-settings-appearance></localmind-settings-appearance>',
    });

    const shadow = page.root!.shadowRoot!;
    const titles = Array.from(shadow.querySelectorAll('.setting-title')).map(el => el.textContent);
    expect(titles).toEqual(['Theme', 'Accent Color', 'Holiday Snowfall']);

    const select = shadow.querySelector('sl-select.param-select') as any;
    expect(select).not.toBeNull();
    expect(select.getAttribute('value')).toBe('seasonal');

    select.value = 'off';
    select.dispatchEvent(new Event('sl-change'));
    await page.waitForChanges();

    expect(mockUpdateSetting).toHaveBeenCalledWith('snowfallMode', 'off');
    expect(shadow.querySelector('.status-seasonal-inactive')).toBeNull();
    expect(shadow.querySelector('sl-range.snowfall-density-range')).toBeNull();

    const committed = await page.rootInstance.commitCurrentValues();
    expect(committed.snowfallMode).toBe('off');
  });

  it('renders the snowfall amount slider when active and updates density live', async () => {
    const page = await newSpecPage({
      components: [LocalMindSettingsAppearance],
      html: '<localmind-settings-appearance></localmind-settings-appearance>',
    });

    const shadow = page.root!.shadowRoot!;
    const range = shadow.querySelector('sl-range.snowfall-density-range') as any;
    expect(range).not.toBeNull();
    expect(shadow.querySelector('.snowfall-density-value')?.textContent).toBe('100%');

    range.value = 180;
    range.dispatchEvent(new Event('sl-input'));
    await page.waitForChanges();

    expect(mockUpdateSetting).toHaveBeenCalledWith('snowfallDensity', 180);
    expect(shadow.querySelector('.snowfall-density-value')?.textContent).toBe('180%');

    const committed = await page.rootInstance.commitCurrentValues();
    expect(committed.snowfallDensity).toBe(180);
  });

  it('hides the seasonal snowfall status badge during the holiday season and shows it off-season', async () => {
    const spy = jest.spyOn(holidaySeason, 'isHolidaySeason');
    try {
      spy.mockReturnValue(true);
      const inSeasonPage = await newSpecPage({
        components: [LocalMindSettingsAppearance],
        html: '<localmind-settings-appearance></localmind-settings-appearance>',
      });
      expect(inSeasonPage.root!.shadowRoot!.querySelector('.status-seasonal-inactive')).toBeNull();
      expect(inSeasonPage.root!.shadowRoot!.textContent).not.toContain('Active for the holiday season');

      spy.mockReturnValue(false);
      const offSeasonPage = await newSpecPage({
        components: [LocalMindSettingsAppearance],
        html: '<localmind-settings-appearance></localmind-settings-appearance>',
      });
      expect(offSeasonPage.root!.shadowRoot!.querySelector('.status-seasonal-inactive')?.textContent).toContain(
        'Off-season. Activates Dec 1 - Jan 6',
      );
    } finally {
      spy.mockRestore();
    }
  });
});
