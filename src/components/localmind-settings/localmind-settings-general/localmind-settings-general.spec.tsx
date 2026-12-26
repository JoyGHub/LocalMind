import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { newSpecPage } from '@stencil/core/testing';

const mockSettingsState = {
  language: 'English',
  defaultUnitSystem: 'metric' as 'metric' | 'imperial',
  desktopNotificationsEnabled: true,
  sendMessageShortcut: 'enter' as 'enter' | 'ctrl_enter',
  snowfallMode: 'seasonal' as 'seasonal' | 'always' | 'off',
  geolocationEnabled: true,
  showCloudPrivacyBadge: false,
};

const mockUpdateSetting = jest.fn((key: string, value: any) => {
  (mockSettingsState as any)[key] = value;
});

const mockRequestPermission = jest.fn(async () => true);
const mockAlertSuccess = jest.fn();
const mockAlertError = jest.fn();

jest.mock('../../../services/settings.service', () => ({
  settingsState: mockSettingsState,
  settingsService: {
    updateSetting: mockUpdateSetting,
  },
}));

jest.mock('../../../services/notification.service', () => ({
  NotificationService: {
    requestPermission: mockRequestPermission,
  },
}));

jest.mock('../../../services/alert.service', () => ({
  Alert: {
    success: mockAlertSuccess,
    error: mockAlertError,
  },
}));

import { LocalMindSettingsGeneral } from './localmind-settings-general';
import * as holidaySeason from '../../../utils/holiday-season';
import { initPlatformDetection, resetPlatformDetectionForTests } from '../../../utils/platform';

describe('localmind-settings-general', () => {
  const originalNotification = (globalThis as any).Notification;
  const originalWindowNotification = typeof window !== 'undefined' ? (window as any).Notification : undefined;
  const originalGeolocation = (navigator as any).geolocation;
  const originalPermissions = (navigator as any).permissions;

  beforeEach(() => {
    mockSettingsState.language = 'English';
    mockSettingsState.defaultUnitSystem = 'metric';
    mockSettingsState.desktopNotificationsEnabled = true;
    mockSettingsState.sendMessageShortcut = 'enter';
    mockSettingsState.snowfallMode = 'seasonal';
    mockSettingsState.geolocationEnabled = true;
    mockSettingsState.showCloudPrivacyBadge = false;
    mockUpdateSetting.mockClear();
    mockRequestPermission.mockClear();
    mockAlertSuccess.mockClear();
    mockAlertError.mockClear();

    const mockNotification = {
      permission: 'default',
      requestPermission: jest.fn(async () => 'granted'),
    };
    (globalThis as any).Notification = mockNotification;
    if (typeof window !== 'undefined') {
      (window as any).Notification = mockNotification;
    }

    Object.defineProperty(navigator, 'geolocation', {
      configurable: true,
      value: {
        getCurrentPosition: jest.fn((success: any) => success({ coords: { latitude: 0, longitude: 0 } })),
      },
    });

    Object.defineProperty(navigator, 'permissions', {
      configurable: true,
      value: {
        query: jest.fn(async () => ({
          state: 'prompt',
          addEventListener: jest.fn(),
          removeEventListener: jest.fn(),
        })),
      },
    });
  });

  afterEach(() => {
    resetPlatformDetectionForTests();
    (globalThis as any).Notification = originalNotification;
    if (typeof window !== 'undefined') {
      (window as any).Notification = originalWindowNotification;
    }
    Object.defineProperty(navigator, 'geolocation', { configurable: true, value: originalGeolocation });
    Object.defineProperty(navigator, 'permissions', { configurable: true, value: originalPermissions });
  });

  it('renders language, send shortcut, snowfall, notifications, and geolocation controls with permission badges', async () => {
    const page = await newSpecPage({
      components: [LocalMindSettingsGeneral],
      html: '<localmind-settings-general></localmind-settings-general>',
    });

    const shadow = page.root!.shadowRoot!;
    expect(shadow.querySelectorAll('.setting-row')).toHaveLength(7);
    expect(shadow.querySelectorAll('.setting-card')).toHaveLength(7);
    expect(shadow.querySelectorAll('sl-icon-button.reset-default-btn')).toHaveLength(7);
    expect(shadow.querySelectorAll('.permission-badge')).toHaveLength(holidaySeason.isHolidaySeason() ? 2 : 3);
    expect(page.rootInstance.notificationPermission).toBe('prompt');
    expect(page.rootInstance.geolocationPermission).toBe('prompt');
  });

  it('shows only Ctrl on non-macOS and only Cmd on macOS for the send shortcut option', async () => {
    const originalUserAgentData = Object.getOwnPropertyDescriptor(navigator, 'userAgentData');
    const originalPlatform = Object.getOwnPropertyDescriptor(navigator, 'platform');

    try {
      Object.defineProperty(navigator, 'userAgentData', { configurable: true, value: { platform: 'Windows' } });
      initPlatformDetection();
      const winPage = await newSpecPage({
        components: [LocalMindSettingsGeneral],
        html: '<localmind-settings-general></localmind-settings-general>',
      });
      const winOptionText = winPage.root!.shadowRoot!.querySelector('sl-option[value="ctrl_enter"]')?.textContent;
      expect(winOptionText).toBe('Ctrl + Enter (Enter for new line)');

      resetPlatformDetectionForTests();
      Object.defineProperty(navigator, 'userAgentData', { configurable: true, value: { platform: 'macOS' } });
      initPlatformDetection();
      const macPage = await newSpecPage({
        components: [LocalMindSettingsGeneral],
        html: '<localmind-settings-general></localmind-settings-general>',
      });
      const macOptionText = macPage.root!.shadowRoot!.querySelector('sl-option[value="ctrl_enter"]')?.textContent;
      expect(macOptionText).toBe('Cmd + Enter (Enter for new line)');
    } finally {
      if (originalUserAgentData) {
        Object.defineProperty(navigator, 'userAgentData', originalUserAgentData);
      } else {
        delete (navigator as any).userAgentData;
      }
      if (originalPlatform) {
        Object.defineProperty(navigator, 'platform', originalPlatform);
      } else {
        delete (navigator as any).platform;
      }
    }
  });

  it('updates settings via sl-change events and renders Test location inline before the geolocation switch', async () => {
    const page = await newSpecPage({
      components: [LocalMindSettingsGeneral],
      html: '<localmind-settings-general></localmind-settings-general>',
    });

    const shadow = page.root!.shadowRoot!;
    const selects = shadow.querySelectorAll('sl-select');
    (selects[0] as any).value = 'Romanian';
    selects[0].dispatchEvent(new Event('sl-change'));
    (selects[1] as any).value = 'imperial';
    selects[1].dispatchEvent(new Event('sl-change'));
    (selects[2] as any).value = 'ctrl_enter';
    selects[2].dispatchEvent(new Event('sl-change'));
    (selects[3] as any).value = 'off';
    selects[3].dispatchEvent(new Event('sl-change'));
    await page.waitForChanges();

    expect(mockUpdateSetting).toHaveBeenCalledWith('language', 'Romanian');
    expect(mockUpdateSetting).toHaveBeenCalledWith('defaultUnitSystem', 'imperial');
    expect(mockUpdateSetting).toHaveBeenCalledWith('sendMessageShortcut', 'ctrl_enter');
    expect(mockUpdateSetting).toHaveBeenCalledWith('snowfallMode', 'off');
    expect(shadow.querySelector('.status-seasonal-inactive')).toBeNull();

    const switchControls = shadow.querySelectorAll('.switch-control');
    const geoControl = switchControls[1];
    expect(geoControl.children[0].tagName.toLowerCase()).toBe('sl-button');
    expect(geoControl.children[1].tagName.toLowerCase()).toBe('sl-switch');
  });

  it('resets individual general settings back to their defaults', async () => {
    mockSettingsState.language = 'Romanian';
    mockSettingsState.defaultUnitSystem = 'imperial';
    mockSettingsState.sendMessageShortcut = 'ctrl_enter';
    mockSettingsState.snowfallMode = 'off';
    mockSettingsState.desktopNotificationsEnabled = false;
    mockSettingsState.geolocationEnabled = false;
    mockSettingsState.showCloudPrivacyBadge = true;

    const page = await newSpecPage({
      components: [LocalMindSettingsGeneral],
      html: '<localmind-settings-general></localmind-settings-general>',
    });

    const shadow = page.root!.shadowRoot!;
    const selects = shadow.querySelectorAll('sl-select');
    const switches = shadow.querySelectorAll('sl-switch');
    const resetButtons = shadow.querySelectorAll('sl-icon-button.reset-default-btn');
    resetButtons.forEach(btn => (btn as HTMLElement).click());
    await page.waitForChanges();

    expect(mockUpdateSetting).toHaveBeenCalledWith('language', 'English');
    expect(mockUpdateSetting).toHaveBeenCalledWith('defaultUnitSystem', 'metric');
    expect(mockUpdateSetting).toHaveBeenCalledWith('sendMessageShortcut', 'enter');
    expect(mockUpdateSetting).toHaveBeenCalledWith('snowfallMode', 'seasonal');
    expect(mockUpdateSetting).toHaveBeenCalledWith('desktopNotificationsEnabled', true);
    expect(mockUpdateSetting).toHaveBeenCalledWith('geolocationEnabled', true);
    expect(mockUpdateSetting).toHaveBeenCalledWith('showCloudPrivacyBadge', false);
    expect((selects[0] as any).value).toBe('English');
    expect((selects[1] as any).value).toBe('metric');
    expect((selects[2] as any).value).toBe('enter');
    expect((selects[3] as any).value).toBe('seasonal');
    expect((switches[0] as any).checked).toBe(true);
    expect((switches[1] as any).checked).toBe(true);
    expect((switches[2] as any).checked).toBe(false);
  });

  it('updates and commits sendMessageShortcut, desktopNotificationsEnabled, and geolocationEnabled', async () => {
    const page = await newSpecPage({
      components: [LocalMindSettingsGeneral],
      html: '<localmind-settings-general></localmind-settings-general>',
    });

    page.rootInstance.handleSettingChange('defaultUnitSystem', 'imperial');
    page.rootInstance.handleSettingChange('sendMessageShortcut', 'ctrl_enter');
    page.rootInstance.handleSettingChange('desktopNotificationsEnabled', false);
    page.rootInstance.handleSettingChange('geolocationEnabled', false);
    const cloudSwitch = page.root!.shadowRoot!.querySelectorAll('sl-switch')[2] as any;
    cloudSwitch.checked = true;
    cloudSwitch.dispatchEvent(new Event('sl-change'));
    await page.waitForChanges();

    expect(mockUpdateSetting).toHaveBeenCalledWith('defaultUnitSystem', 'imperial');
    expect(mockUpdateSetting).toHaveBeenCalledWith('sendMessageShortcut', 'ctrl_enter');
    expect(mockUpdateSetting).toHaveBeenCalledWith('desktopNotificationsEnabled', false);
    expect(mockUpdateSetting).toHaveBeenCalledWith('geolocationEnabled', false);
    expect(mockUpdateSetting).toHaveBeenCalledWith('showCloudPrivacyBadge', true);

    // Clear mock refs' value mismatch so commitCurrentValues reads updated formValues
    const committed = await page.rootInstance.commitCurrentValues();
    expect(committed.desktopNotificationsEnabled).toBe(false);
    expect(committed.geolocationEnabled).toBe(false);
    expect(committed.showCloudPrivacyBadge).toBe(true);
  });

  it('requests notification and geolocation permissions when buttons are clicked', async () => {
    const page = await newSpecPage({
      components: [LocalMindSettingsGeneral],
      html: '<localmind-settings-general></localmind-settings-general>',
    });

    await page.rootInstance.handleRequestNotificationPermission();
    expect(mockRequestPermission).toHaveBeenCalledTimes(1);

    await page.rootInstance.handleRequestGeolocationPermission();
    expect(navigator.geolocation.getCurrentPosition).toHaveBeenCalledTimes(1);
    expect(page.rootInstance.geolocationPermission).toBe('prompt');
  });

  it('hides permission badges when permissions are already granted', async () => {
    const grantedNotification = {
      permission: 'granted',
      requestPermission: jest.fn(async () => 'granted'),
    };
    (globalThis as any).Notification = grantedNotification;
    Object.defineProperty(navigator, 'permissions', {
      configurable: true,
      value: {
        query: jest.fn(async () => ({
          state: 'granted',
          addEventListener: jest.fn(),
          removeEventListener: jest.fn(),
        })),
      },
    });

    const page = await newSpecPage({
      components: [LocalMindSettingsGeneral],
      html: '<localmind-settings-general></localmind-settings-general>',
    });

    const expectedSeasonalBadges = holidaySeason.isHolidaySeason() ? 0 : 1;
    expect(page.root!.shadowRoot!.querySelectorAll('.permission-badge')).toHaveLength(expectedSeasonalBadges);
    if (expectedSeasonalBadges === 1) {
      expect(page.root!.shadowRoot!.querySelector('.status-seasonal-inactive')).not.toBeNull();
    } else {
      expect(page.root!.shadowRoot!.querySelector('.status-seasonal-inactive')).toBeNull();
    }
  });

  it('hides the seasonal snowfall status badge during the holiday season and shows it off-season', async () => {
    const spy = jest.spyOn(holidaySeason, 'isHolidaySeason');
    try {
      spy.mockReturnValue(true);
      const inSeasonPage = await newSpecPage({
        components: [LocalMindSettingsGeneral],
        html: '<localmind-settings-general></localmind-settings-general>',
      });
      expect(inSeasonPage.root!.shadowRoot!.querySelector('.status-seasonal-inactive')).toBeNull();
      expect(inSeasonPage.root!.shadowRoot!.textContent).not.toContain('Active for the holiday season');

      spy.mockReturnValue(false);
      const offSeasonPage = await newSpecPage({
        components: [LocalMindSettingsGeneral],
        html: '<localmind-settings-general></localmind-settings-general>',
      });
      expect(offSeasonPage.root!.shadowRoot!.querySelector('.status-seasonal-inactive')?.textContent).toContain(
        'Off-season. Activates Dec 1 - Jan 6',
      );
    } finally {
      spy.mockRestore();
    }
  });

  it('tests geolocation and displays a success alert with coordinates', async () => {
    const page = await newSpecPage({
      components: [LocalMindSettingsGeneral],
      html: '<localmind-settings-general></localmind-settings-general>',
    });

    await page.rootInstance.handleTestGeolocation();
    expect(navigator.geolocation.getCurrentPosition).toHaveBeenCalledTimes(1);
    expect(mockAlertSuccess).toHaveBeenCalledWith('Location detected: 0.0000, 0.0000');
  });

  it('reports unsupported status when APIs are unavailable', async () => {
    delete (globalThis as any).Notification;
    if (typeof window !== 'undefined') {
      delete (window as any).Notification;
    }
    Object.defineProperty(navigator, 'geolocation', { configurable: true, value: undefined });

    const page = await newSpecPage({
      components: [LocalMindSettingsGeneral],
      html: '<localmind-settings-general></localmind-settings-general>',
    });

    expect(page.rootInstance.notificationPermission).toBe('unsupported');
    expect(page.rootInstance.geolocationPermission).toBe('unsupported');
  });
});
