import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { newSpecPage } from '@stencil/core/testing';

const mockSettingsState = {
  language: 'English',
  defaultUnitSystem: 'metric' as 'metric' | 'imperial',
  desktopNotificationsEnabled: true,
  sendMessageShortcut: 'enter' as 'enter' | 'ctrl_enter',
  geolocationEnabled: true,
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
    mockSettingsState.geolocationEnabled = true;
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
    (globalThis as any).Notification = originalNotification;
    if (typeof window !== 'undefined') {
      (window as any).Notification = originalWindowNotification;
    }
    Object.defineProperty(navigator, 'geolocation', { configurable: true, value: originalGeolocation });
    Object.defineProperty(navigator, 'permissions', { configurable: true, value: originalPermissions });
  });

  it('renders language, send shortcut, notifications, and geolocation controls with permission badges', async () => {
    const page = await newSpecPage({
      components: [LocalMindSettingsGeneral],
      html: '<localmind-settings-general></localmind-settings-general>',
    });

    const shadow = page.root!.shadowRoot!;
    expect(shadow.querySelectorAll('.setting-card')).toHaveLength(5);
    expect(shadow.querySelectorAll('.permission-badge')).toHaveLength(2);
    expect(page.rootInstance.notificationPermission).toBe('prompt');
    expect(page.rootInstance.geolocationPermission).toBe('prompt');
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
    await page.waitForChanges();

    expect(mockUpdateSetting).toHaveBeenCalledWith('defaultUnitSystem', 'imperial');
    expect(mockUpdateSetting).toHaveBeenCalledWith('sendMessageShortcut', 'ctrl_enter');
    expect(mockUpdateSetting).toHaveBeenCalledWith('desktopNotificationsEnabled', false);
    expect(mockUpdateSetting).toHaveBeenCalledWith('geolocationEnabled', false);

    // Clear mock refs' value mismatch so commitCurrentValues reads updated formValues
    const committed = await page.rootInstance.commitCurrentValues();
    expect(committed.desktopNotificationsEnabled).toBe(false);
    expect(committed.geolocationEnabled).toBe(false);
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

    expect(page.root!.shadowRoot!.querySelectorAll('.permission-badge')).toHaveLength(0);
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
