import { Component, h, Method, State } from '@stencil/core';
import { settingsService, settingsState } from '../../../services/settings.service';
import { NotificationService } from '../../../services/notification.service';
import { Alert } from '../../../services/alert.service';
import { t } from '../../../services/i18n.service';
import { LocalMindSettings, SendMessageShortcut, UnitSystem } from '../../../types/interfaces';

type PermissionDisplayStatus = 'granted' | 'denied' | 'prompt' | 'unsupported';

@Component({
  tag: 'localmind-settings-general',
  styleUrl: 'localmind-settings-general.css',
  shadow: true,
})
export class LocalMindSettingsGeneral {
  @State() formValues: Partial<LocalMindSettings> = {};
  @State() notificationPermission: PermissionDisplayStatus = 'unsupported';
  @State() geolocationPermission: PermissionDisplayStatus = 'unsupported';
  @State() requestingNotification = false;
  @State() requestingGeolocation = false;
  @State() testingGeolocation = false;

  languageSelectEl?: HTMLSelectElement;
  unitSystemSelectEl?: HTMLSelectElement;
  sendShortcutSelectEl?: HTMLSelectElement;
  notificationsSwitchEl?: HTMLElement & { checked: boolean };
  geolocationSwitchEl?: HTMLElement & { checked: boolean };

  private geoPermissionStatusObj?: PermissionStatus;
  private isDisconnected = false;

  private boundNotificationsChange = () => {
    const checked = Boolean(this.notificationsSwitchEl?.checked);
    this.handleSettingChange('desktopNotificationsEnabled', checked);
  };

  private boundGeolocationChange = () => {
    const checked = Boolean(this.geolocationSwitchEl?.checked);
    this.handleSettingChange('geolocationEnabled', checked);
  };

  private boundGeoPermissionStateChange = () => {
    if (!this.isDisconnected && this.geoPermissionStatusObj) {
      this.geolocationPermission = this.mapPermissionState(this.geoPermissionStatusObj.state);
    }
  };

  async componentWillLoad() {
    this.formValues = {
      language: settingsState.language || 'English',
      defaultUnitSystem: settingsState.defaultUnitSystem || 'metric',
      desktopNotificationsEnabled: settingsState.desktopNotificationsEnabled ?? true,
      sendMessageShortcut: settingsState.sendMessageShortcut || 'enter',
      geolocationEnabled: settingsState.geolocationEnabled ?? true,
    };

    this.refreshNotificationPermission();
    await this.refreshGeolocationPermission();
  }

  componentDidLoad() {
    this.notificationsSwitchEl?.addEventListener('sl-change', this.boundNotificationsChange);
    this.geolocationSwitchEl?.addEventListener('sl-change', this.boundGeolocationChange);
  }

  disconnectedCallback() {
    this.isDisconnected = true;
    this.notificationsSwitchEl?.removeEventListener('sl-change', this.boundNotificationsChange);
    this.geolocationSwitchEl?.removeEventListener('sl-change', this.boundGeolocationChange);
    this.geoPermissionStatusObj?.removeEventListener('change', this.boundGeoPermissionStateChange);
  }

  private mapPermissionState(state: string): PermissionDisplayStatus {
    if (state === 'granted') return 'granted';
    if (state === 'denied') return 'denied';
    return 'prompt';
  }

  private refreshNotificationPermission() {
    if (typeof Notification === 'undefined') {
      this.notificationPermission = 'unsupported';
      return;
    }

    const permission = Notification.permission;
    this.notificationPermission = permission === 'granted' ? 'granted' : permission === 'denied' ? 'denied' : 'prompt';
  }

  private async refreshGeolocationPermission() {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      this.geolocationPermission = 'unsupported';
      return;
    }

    if (!navigator.permissions?.query) {
      this.geolocationPermission = 'prompt';
      return;
    }

    try {
      const status = await navigator.permissions.query({ name: 'geolocation' as PermissionName });
      if (this.isDisconnected) return;

      this.geoPermissionStatusObj?.removeEventListener('change', this.boundGeoPermissionStateChange);
      this.geoPermissionStatusObj = status;
      this.geoPermissionStatusObj.addEventListener('change', this.boundGeoPermissionStateChange);
      this.geolocationPermission = this.mapPermissionState(status.state);
    } catch {
      if (!this.isDisconnected) {
        this.geolocationPermission = 'prompt';
      }
    }
  }

  async handleRequestNotificationPermission() {
    if (this.requestingNotification) return;
    this.requestingNotification = true;
    try {
      await NotificationService.requestPermission();
    } finally {
      this.requestingNotification = false;
      if (!this.isDisconnected) {
        this.refreshNotificationPermission();
      }
    }
  }

  async handleRequestGeolocationPermission() {
    if (this.requestingGeolocation || typeof navigator === 'undefined' || !navigator.geolocation) return;
    this.requestingGeolocation = true;

    try {
      await new Promise<void>(resolve => {
        navigator.geolocation.getCurrentPosition(
          () => {
            if (!this.isDisconnected) {
              this.geolocationPermission = 'granted';
            }
            resolve();
          },
          error => {
            if (!this.isDisconnected && error.code === error.PERMISSION_DENIED) {
              this.geolocationPermission = 'denied';
            }
            resolve();
          },
          { timeout: 10000, maximumAge: 60000 },
        );
      });
    } finally {
      this.requestingGeolocation = false;
      if (!this.isDisconnected) {
        await this.refreshGeolocationPermission();
      }
    }
  }

  async handleTestGeolocation() {
    if (this.testingGeolocation || typeof navigator === 'undefined' || !navigator.geolocation) return;
    this.testingGeolocation = true;

    try {
      await new Promise<void>(resolve => {
        navigator.geolocation.getCurrentPosition(
          position => {
            if (!this.isDisconnected) {
              this.geolocationPermission = 'granted';
              const lat = position.coords.latitude.toFixed(4);
              const lng = position.coords.longitude.toFixed(4);
              Alert.success(`Location detected: ${lat}, ${lng}`);
            }
            resolve();
          },
          error => {
            if (!this.isDisconnected) {
              if (error.code === error.PERMISSION_DENIED) {
                this.geolocationPermission = 'denied';
              }
              let message = 'Could not determine your location.';
              if (error.code === error.PERMISSION_DENIED) {
                message = 'Geolocation permission was denied.';
              } else if (error.code === error.POSITION_UNAVAILABLE) {
                message = 'Location information is unavailable.';
              } else if (error.code === error.TIMEOUT) {
                message = 'The location request timed out.';
              }
              Alert.error(message);
            }
            resolve();
          },
          { enableHighAccuracy: true, timeout: 10000, maximumAge: 0 },
        );
      });
    } finally {
      this.testingGeolocation = false;
      if (!this.isDisconnected) {
        await this.refreshGeolocationPermission();
      }
    }
  }

  handleSettingChange<K extends keyof LocalMindSettings>(key: K, value: LocalMindSettings[K]) {
    this.formValues = { ...this.formValues, [key]: value };
    settingsService.updateSetting(key, value);
  }

  private getPermissionLabel(status: PermissionDisplayStatus, locale: string): string {
    switch (status) {
      case 'granted':
        return t('permissionStatusGranted', locale);
      case 'denied':
        return t('permissionStatusDenied', locale);
      case 'prompt':
        return t('permissionStatusPrompt', locale);
      default:
        return t('permissionStatusUnsupported', locale);
    }
  }

  private getPermissionIcon(status: PermissionDisplayStatus): string {
    switch (status) {
      case 'granted':
        return 'check-circle-fill';
      case 'denied':
        return 'slash-circle';
      case 'prompt':
        return 'question-circle';
      default:
        return 'info-circle';
    }
  }

  private renderPermissionRow(
    status: PermissionDisplayStatus,
    locale: string,
    requesting: boolean,
    onRequest: () => void,
  ) {
    if (status === 'granted') {
      return null;
    }

    return (
      <div class="permission-row">
        <span class={`permission-badge status-${status}`}>
          <sl-icon name={this.getPermissionIcon(status)}></sl-icon>
          <span>{this.getPermissionLabel(status, locale)}</span>
        </span>
        {status === 'prompt' && (
          <sl-button size="small" loading={requesting} onClick={onRequest}>
            {t('permissionRequestButton', locale)}
          </sl-button>
        )}
        {status === 'denied' && <span class="permission-hint">{t('permissionDeniedHint', locale)}</span>}
      </div>
    );
  }

  @Method()
  async commitCurrentValues() {
    const unitValue = (this.unitSystemSelectEl?.value ?? this.formValues.defaultUnitSystem ?? 'metric') as UnitSystem;
    const shortcutValue = (this.sendShortcutSelectEl?.value ?? this.formValues.sendMessageShortcut ?? 'enter') as SendMessageShortcut;
    const values: Partial<LocalMindSettings> = {
      language: this.languageSelectEl?.value ?? this.formValues.language ?? 'English',
      defaultUnitSystem: unitValue === 'imperial' ? 'imperial' : 'metric',
      sendMessageShortcut: shortcutValue === 'ctrl_enter' ? 'ctrl_enter' : 'enter',
      desktopNotificationsEnabled:
        this.notificationsSwitchEl !== undefined
          ? Boolean(this.notificationsSwitchEl.checked)
          : Boolean(this.formValues.desktopNotificationsEnabled ?? true),
      geolocationEnabled:
        this.geolocationSwitchEl !== undefined
          ? Boolean(this.geolocationSwitchEl.checked)
          : Boolean(this.formValues.geolocationEnabled ?? true),
    };
    this.formValues = values;
    Object.entries(values).forEach(([key, value]) => {
      settingsService.updateSetting(key as keyof LocalMindSettings, value as never);
    });
    return values;
  }

  render() {
    const locale = this.formValues.language || settingsState.language || 'English';
    const unitSystem = this.formValues.defaultUnitSystem || 'metric';
    const notificationsEnabled = Boolean(this.formValues.desktopNotificationsEnabled ?? true);
    const geolocationEnabled = Boolean(this.formValues.geolocationEnabled ?? true);
    const sendShortcut = this.formValues.sendMessageShortcut || 'enter';

    return (
      <div class="settings-section">
        <div class="settings-header">{t('tabGeneral', locale)}</div>
        <div class="settings-grid">
          <div class="setting-card">
            <div class="setting-info">
              <div class="setting-title">{t('settingTitleLanguage', locale)}</div>
              <div class="setting-description">{t('settingDescriptionLanguage', locale)}</div>
            </div>
            <div class="setting-control">
              <sl-select
                ref={(el: any) => (this.languageSelectEl = el as any)}
                value={this.formValues.language || 'English'}
                onSlChange={(event: any) => this.handleSettingChange('language', event.target?.value ?? 'English')}
              >
                <sl-option value="English">English</sl-option>
                <sl-option value="Romanian">Română</sl-option>
              </sl-select>
            </div>
          </div>

          <div class="setting-card">
            <div class="setting-info">
              <div class="setting-title">{t('settingTitleUnitSystem', locale)}</div>
              <div class="setting-description">{t('settingDescriptionUnitSystem', locale)}</div>
            </div>
            <div class="setting-control">
              <sl-select
                ref={(el: any) => (this.unitSystemSelectEl = el as any)}
                value={unitSystem}
                onSlChange={(event: any) =>
                  this.handleSettingChange('defaultUnitSystem', (event.target?.value === 'imperial' ? 'imperial' : 'metric') as UnitSystem)
                }
              >
                <sl-option value="metric">{t('unitSystemMetric', locale)}</sl-option>
                <sl-option value="imperial">{t('unitSystemImperial', locale)}</sl-option>
              </sl-select>
            </div>
          </div>

          <div class="setting-card">
            <div class="setting-info">
              <div class="setting-title">{t('settingTitleSendShortcut', locale)}</div>
              <div class="setting-description">{t('settingDescriptionSendShortcut', locale)}</div>
            </div>
            <div class="setting-control">
              <sl-select
                ref={(el: any) => (this.sendShortcutSelectEl = el as any)}
                value={sendShortcut}
                onSlChange={(event: any) =>
                  this.handleSettingChange('sendMessageShortcut', (event.target?.value === 'ctrl_enter' ? 'ctrl_enter' : 'enter') as SendMessageShortcut)
                }
              >
                <sl-option value="enter">{t('sendShortcutEnter', locale)}</sl-option>
                <sl-option value="ctrl_enter">{t('sendShortcutCtrlEnter', locale)}</sl-option>
              </sl-select>
            </div>
          </div>

          <div class="setting-card">
            <div class="setting-header-row">
              <div class="setting-info">
                <div class="setting-title">{t('settingTitleDesktopNotifications', locale)}</div>
                <div class="setting-description">{t('settingDescriptionDesktopNotifications', locale)}</div>
              </div>
              <sl-switch
                checked={notificationsEnabled}
                ref={(el: HTMLElement & { checked: boolean }) => (this.notificationsSwitchEl = el as HTMLElement & { checked: boolean })}
                aria-label={t('settingTitleDesktopNotifications', locale)}
              ></sl-switch>
            </div>
            {this.renderPermissionRow(this.notificationPermission, locale, this.requestingNotification, () =>
              this.handleRequestNotificationPermission(),
            )}
          </div>

          <div class="setting-card">
            <div class="setting-header-row">
              <div class="setting-info">
                <div class="setting-title">{t('settingTitleGeolocation', locale)}</div>
                <div class="setting-description">{t('settingDescriptionGeolocation', locale)}</div>
              </div>
              <sl-switch
                checked={geolocationEnabled}
                ref={(el: HTMLElement & { checked: boolean }) => (this.geolocationSwitchEl = el as HTMLElement & { checked: boolean })}
                aria-label={t('settingTitleGeolocation', locale)}
              ></sl-switch>
            </div>
            {this.renderPermissionRow(this.geolocationPermission, locale, this.requestingGeolocation, () =>
              this.handleRequestGeolocationPermission(),
            )}
            <div class="geolocation-actions">
              <sl-button
                size="small"
                loading={this.testingGeolocation}
                disabled={!geolocationEnabled || this.geolocationPermission === 'unsupported'}
                onClick={() => this.handleTestGeolocation()}
              >
                <sl-icon slot="prefix" name="geo-alt"></sl-icon>
                {t('geolocationTestButton', locale)}
              </sl-button>
            </div>
          </div>
        </div>
      </div>
    );
  }
}
