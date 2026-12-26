import { Component, h, Method, State } from '@stencil/core';
import { settingsService, settingsState } from '../../../services/settings.service';
import { NotificationService } from '../../../services/notification.service';
import { Alert } from '../../../services/alert.service';
import { t } from '../../../services/i18n.service';
import { LocalMindSettings, SendMessageShortcut, SnowfallMode, UnitSystem } from '../../../types/interfaces';
import { DEFAULT_SNOWFALL_MODE, isHolidaySeason, normalizeSnowfallMode } from '../../../utils/holiday-season';
import { isMacOS } from '../../../utils/platform';

type PermissionDisplayStatus = 'granted' | 'denied' | 'prompt' | 'unsupported';
type ResettableGeneralSetting =
  | 'language'
  | 'defaultUnitSystem'
  | 'sendMessageShortcut'
  | 'snowfallMode'
  | 'desktopNotificationsEnabled'
  | 'geolocationEnabled'
  | 'showCloudPrivacyBadge';

const DEFAULT_LANGUAGE = 'English';
const DEFAULT_UNIT_SYSTEM: UnitSystem = 'metric';
const DEFAULT_SEND_SHORTCUT: SendMessageShortcut = 'enter';
const DEFAULT_DESKTOP_NOTIFICATIONS = true;
const DEFAULT_GEOLOCATION_ENABLED = true;
const DEFAULT_SHOW_CLOUD_PRIVACY_BADGE = false;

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
  snowfallSelectEl?: HTMLSelectElement;
  notificationsSwitchEl?: HTMLElement & { checked: boolean };
  geolocationSwitchEl?: HTMLElement & { checked: boolean };
  cloudPrivacyBadgeSwitchEl?: HTMLElement & { checked: boolean };

  private geoPermissionStatusObj?: PermissionStatus;
  private isDisconnected = false;

  private boundLanguageChange = (event: any) => {
    this.handleSettingChange('language', event.target?.value ?? DEFAULT_LANGUAGE);
  };

  private boundUnitSystemChange = (event: any) => {
    this.handleSettingChange('defaultUnitSystem', (event.target?.value === 'imperial' ? 'imperial' : 'metric') as UnitSystem);
  };

  private boundSendShortcutChange = (event: any) => {
    this.handleSettingChange('sendMessageShortcut', (event.target?.value === 'ctrl_enter' ? 'ctrl_enter' : 'enter') as SendMessageShortcut);
  };

  private boundSnowfallChange = (event: any) => {
    this.handleSettingChange('snowfallMode', normalizeSnowfallMode(event.target?.value));
  };

  private boundNotificationsChange = () => {
    const checked = Boolean(this.notificationsSwitchEl?.checked);
    this.handleSettingChange('desktopNotificationsEnabled', checked);
  };

  private boundGeolocationChange = () => {
    const checked = Boolean(this.geolocationSwitchEl?.checked);
    this.handleSettingChange('geolocationEnabled', checked);
  };

  private boundCloudPrivacyBadgeChange = () => {
    const checked = Boolean(this.cloudPrivacyBadgeSwitchEl?.checked);
    this.handleSettingChange('showCloudPrivacyBadge', checked);
  };

  private boundGeoPermissionStateChange = () => {
    if (!this.isDisconnected && this.geoPermissionStatusObj) {
      this.geolocationPermission = this.mapPermissionState(this.geoPermissionStatusObj.state);
    }
  };

  private bindElementEvents(
    current: HTMLElement | undefined,
    next: HTMLElement | undefined,
    bindings: ReadonlyArray<[string, EventListener]>,
  ): HTMLElement | undefined {
    if (current === next) return current;
    for (const [eventName, handler] of bindings) {
      current?.removeEventListener(eventName, handler);
      next?.addEventListener(eventName, handler);
    }
    return next;
  }

  async componentWillLoad() {
    this.formValues = {
      language: settingsState.language || 'English',
      defaultUnitSystem: settingsState.defaultUnitSystem || 'metric',
      desktopNotificationsEnabled: settingsState.desktopNotificationsEnabled ?? true,
      sendMessageShortcut: settingsState.sendMessageShortcut || 'enter',
      snowfallMode: normalizeSnowfallMode(settingsState.snowfallMode),
      geolocationEnabled: settingsState.geolocationEnabled ?? true,
      showCloudPrivacyBadge: settingsState.showCloudPrivacyBadge ?? DEFAULT_SHOW_CLOUD_PRIVACY_BADGE,
    };

    this.refreshNotificationPermission();
    await this.refreshGeolocationPermission();
  }

  disconnectedCallback() {
    this.isDisconnected = true;
    this.bindElementEvents(this.languageSelectEl, undefined, [['sl-change', this.boundLanguageChange]]);
    this.bindElementEvents(this.unitSystemSelectEl, undefined, [['sl-change', this.boundUnitSystemChange]]);
    this.bindElementEvents(this.sendShortcutSelectEl, undefined, [['sl-change', this.boundSendShortcutChange]]);
    this.bindElementEvents(this.snowfallSelectEl, undefined, [['sl-change', this.boundSnowfallChange]]);
    this.bindElementEvents(this.notificationsSwitchEl, undefined, [['sl-change', this.boundNotificationsChange]]);
    this.bindElementEvents(this.geolocationSwitchEl, undefined, [['sl-change', this.boundGeolocationChange]]);
    this.bindElementEvents(this.cloudPrivacyBadgeSwitchEl, undefined, [['sl-change', this.boundCloudPrivacyBadgeChange]]);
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

  private handleResetSetting(key: ResettableGeneralSetting) {
    switch (key) {
      case 'language':
        if (this.languageSelectEl) this.languageSelectEl.value = DEFAULT_LANGUAGE;
        this.handleSettingChange('language', DEFAULT_LANGUAGE);
        break;
      case 'defaultUnitSystem':
        if (this.unitSystemSelectEl) this.unitSystemSelectEl.value = DEFAULT_UNIT_SYSTEM;
        this.handleSettingChange('defaultUnitSystem', DEFAULT_UNIT_SYSTEM);
        break;
      case 'sendMessageShortcut':
        if (this.sendShortcutSelectEl) this.sendShortcutSelectEl.value = DEFAULT_SEND_SHORTCUT;
        this.handleSettingChange('sendMessageShortcut', DEFAULT_SEND_SHORTCUT);
        break;
      case 'snowfallMode':
        if (this.snowfallSelectEl) this.snowfallSelectEl.value = DEFAULT_SNOWFALL_MODE;
        this.handleSettingChange('snowfallMode', DEFAULT_SNOWFALL_MODE);
        break;
      case 'desktopNotificationsEnabled':
        if (this.notificationsSwitchEl) this.notificationsSwitchEl.checked = DEFAULT_DESKTOP_NOTIFICATIONS;
        this.handleSettingChange('desktopNotificationsEnabled', DEFAULT_DESKTOP_NOTIFICATIONS);
        break;
      case 'geolocationEnabled':
        if (this.geolocationSwitchEl) this.geolocationSwitchEl.checked = DEFAULT_GEOLOCATION_ENABLED;
        this.handleSettingChange('geolocationEnabled', DEFAULT_GEOLOCATION_ENABLED);
        break;
      case 'showCloudPrivacyBadge':
        if (this.cloudPrivacyBadgeSwitchEl) this.cloudPrivacyBadgeSwitchEl.checked = DEFAULT_SHOW_CLOUD_PRIVACY_BADGE;
        this.handleSettingChange('showCloudPrivacyBadge', DEFAULT_SHOW_CLOUD_PRIVACY_BADGE);
        break;
    }
  }

  private renderResetButton(key: ResettableGeneralSetting) {
    return (
      <div class="reset-btn-slot">
        <sl-tooltip content="Reset to Default" placement="bottom">
          <sl-icon-button
            name="arrow-counterclockwise"
            label="Reset to Default"
            class="reset-default-btn"
            onClick={(event: MouseEvent) => {
              this.handleResetSetting(key);
              (event.currentTarget as HTMLElement | null)?.blur?.();
            }}
          ></sl-icon-button>
        </sl-tooltip>
      </div>
    );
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
          <sl-icon name={this.getPermissionIcon(status)} aria-hidden="true"></sl-icon>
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
    const snowfallValue = normalizeSnowfallMode(this.snowfallSelectEl?.value ?? this.formValues.snowfallMode) as SnowfallMode;
    const values: Partial<LocalMindSettings> = {
      language: this.languageSelectEl?.value ?? this.formValues.language ?? 'English',
      defaultUnitSystem: unitValue === 'imperial' ? 'imperial' : 'metric',
      sendMessageShortcut: shortcutValue === 'ctrl_enter' ? 'ctrl_enter' : 'enter',
      snowfallMode: snowfallValue,
      desktopNotificationsEnabled:
        this.notificationsSwitchEl !== undefined
          ? Boolean(this.notificationsSwitchEl.checked)
          : Boolean(this.formValues.desktopNotificationsEnabled ?? true),
      geolocationEnabled:
        this.geolocationSwitchEl !== undefined
          ? Boolean(this.geolocationSwitchEl.checked)
          : Boolean(this.formValues.geolocationEnabled ?? true),
      showCloudPrivacyBadge:
        this.cloudPrivacyBadgeSwitchEl !== undefined
          ? Boolean(this.cloudPrivacyBadgeSwitchEl.checked)
          : Boolean(this.formValues.showCloudPrivacyBadge ?? DEFAULT_SHOW_CLOUD_PRIVACY_BADGE),
    };
    this.formValues = values;
    Object.entries(values).forEach(([key, value]) => {
      settingsService.updateSetting(key as keyof LocalMindSettings, value as never);
    });
    return values;
  }

  render() {
    const locale = this.formValues.language || settingsState.language || DEFAULT_LANGUAGE;
    const unitSystem = this.formValues.defaultUnitSystem || DEFAULT_UNIT_SYSTEM;
    const notificationsEnabled = Boolean(this.formValues.desktopNotificationsEnabled ?? DEFAULT_DESKTOP_NOTIFICATIONS);
    const geolocationEnabled = Boolean(this.formValues.geolocationEnabled ?? DEFAULT_GEOLOCATION_ENABLED);
    const showCloudPrivacyBadge = Boolean(this.formValues.showCloudPrivacyBadge ?? DEFAULT_SHOW_CLOUD_PRIVACY_BADGE);
    const sendShortcut = this.formValues.sendMessageShortcut || DEFAULT_SEND_SHORTCUT;
    const snowfallMode = normalizeSnowfallMode(this.formValues.snowfallMode);
    const inHolidaySeason = isHolidaySeason();
    const modifierShortcutLabel = t(isMacOS() ? 'sendShortcutCmdEnter' : 'sendShortcutCtrlEnter', locale);

    return (
      <div class="settings-section">
        <div class="settings-header">{t('tabGeneral', locale)}</div>
        <div class="settings-grid">
          <div class="setting-row">
            <div class="setting-card">
              <div class="setting-info">
                <div class="setting-title">{t('settingTitleLanguage', locale)}</div>
                <div class="setting-description">{t('settingDescriptionLanguage', locale)}</div>
              </div>
              <div class="setting-control">
                <sl-select
                  class="param-select"
                  placement="bottom"
                  ref={(el: any) =>
                    (this.languageSelectEl = this.bindElementEvents(this.languageSelectEl, el as HTMLElement | undefined, [
                      ['sl-change', this.boundLanguageChange],
                    ]) as HTMLSelectElement | undefined)
                  }
                  value={this.formValues.language || DEFAULT_LANGUAGE}
                >
                  <sl-option value="English">English</sl-option>
                  <sl-option value="Romanian">Română</sl-option>
                </sl-select>
              </div>
            </div>
            {this.renderResetButton('language')}
          </div>

          <div class="setting-row">
            <div class="setting-card">
              <div class="setting-info">
                <div class="setting-title">{t('settingTitleUnitSystem', locale)}</div>
                <div class="setting-description">{t('settingDescriptionUnitSystem', locale)}</div>
              </div>
              <div class="setting-control">
                <sl-select
                  class="param-select"
                  placement="bottom"
                  ref={(el: any) =>
                    (this.unitSystemSelectEl = this.bindElementEvents(this.unitSystemSelectEl, el as HTMLElement | undefined, [
                      ['sl-change', this.boundUnitSystemChange],
                    ]) as HTMLSelectElement | undefined)
                  }
                  value={unitSystem}
                >
                  <sl-option value="metric">{t('unitSystemMetric', locale)}</sl-option>
                  <sl-option value="imperial">{t('unitSystemImperial', locale)}</sl-option>
                </sl-select>
              </div>
            </div>
            {this.renderResetButton('defaultUnitSystem')}
          </div>

          <div class="setting-row">
            <div class="setting-card">
              <div class="setting-info">
                <div class="setting-title">{t('settingTitleSendShortcut', locale)}</div>
                <div class="setting-description">{t('settingDescriptionSendShortcut', locale)}</div>
              </div>
              <div class="setting-control">
                <sl-select
                  class="param-select"
                  placement="bottom"
                  ref={(el: any) =>
                    (this.sendShortcutSelectEl = this.bindElementEvents(this.sendShortcutSelectEl, el as HTMLElement | undefined, [
                      ['sl-change', this.boundSendShortcutChange],
                    ]) as HTMLSelectElement | undefined)
                  }
                  value={sendShortcut}
                >
                  <sl-option value="enter">{t('sendShortcutEnter', locale)}</sl-option>
                  <sl-option value="ctrl_enter">{modifierShortcutLabel}</sl-option>
                </sl-select>
              </div>
            </div>
            {this.renderResetButton('sendMessageShortcut')}
          </div>

          <div class="setting-row">
            <div class="setting-card">
              <div class="setting-info">
                <div class="setting-title">{t('settingTitleSnowfall', locale)}</div>
                <div class="setting-description">{t('settingDescriptionSnowfall', locale)}</div>
              </div>
              <div class="setting-control">
                <sl-select
                  class="param-select"
                  placement="bottom"
                  ref={(el: any) =>
                    (this.snowfallSelectEl = this.bindElementEvents(this.snowfallSelectEl, el as HTMLElement | undefined, [
                      ['sl-change', this.boundSnowfallChange],
                    ]) as HTMLSelectElement | undefined)
                  }
                  value={snowfallMode}
                >
                  <sl-option value="seasonal">{t('snowfallModeSeasonal', locale)}</sl-option>
                  <sl-option value="always">{t('snowfallModeAlways', locale)}</sl-option>
                  <sl-option value="off">{t('snowfallModeOff', locale)}</sl-option>
                </sl-select>
                {snowfallMode === 'seasonal' && !inHolidaySeason && (
                  <div class="permission-row">
                    <span class="permission-badge status-seasonal-inactive">
                      <sl-icon name="snow" aria-hidden="true"></sl-icon>
                      <span>{t('snowfallStatusInactive', locale)}</span>
                    </span>
                  </div>
                )}
              </div>
            </div>
            {this.renderResetButton('snowfallMode')}
          </div>

          <div class="setting-row">
            <div class="setting-card">
              <div class="setting-info">
                <div class="setting-title">{t('settingTitleDesktopNotifications', locale)}</div>
                <div class="setting-description">{t('settingDescriptionDesktopNotifications', locale)}</div>
              </div>
              <div class="setting-control">
                <div class="switch-control">
                  <sl-switch
                    checked={notificationsEnabled}
                    ref={(el: HTMLElement & { checked: boolean }) =>
                      (this.notificationsSwitchEl = this.bindElementEvents(this.notificationsSwitchEl, el, [
                        ['sl-change', this.boundNotificationsChange],
                      ]) as (HTMLElement & { checked: boolean }) | undefined)
                    }
                    aria-label={t('settingTitleDesktopNotifications', locale)}
                  ></sl-switch>
                </div>
                {this.renderPermissionRow(this.notificationPermission, locale, this.requestingNotification, () =>
                  this.handleRequestNotificationPermission(),
                )}
              </div>
            </div>
            {this.renderResetButton('desktopNotificationsEnabled')}
          </div>

          <div class="setting-row">
            <div class="setting-card">
              <div class="setting-info">
                <div class="setting-title">{t('settingTitleGeolocation', locale)}</div>
                <div class="setting-description">{t('settingDescriptionGeolocation', locale)}</div>
              </div>
              <div class="setting-control">
                <div class="switch-control">
                  <sl-button
                    size="small"
                    loading={this.testingGeolocation}
                    disabled={!geolocationEnabled || this.geolocationPermission === 'unsupported'}
                    onClick={() => this.handleTestGeolocation()}
                  >
                    <sl-icon slot="prefix" name="geo-alt"></sl-icon>
                    {t('geolocationTestButton', locale)}
                  </sl-button>
                  <sl-switch
                    checked={geolocationEnabled}
                    ref={(el: HTMLElement & { checked: boolean }) =>
                      (this.geolocationSwitchEl = this.bindElementEvents(this.geolocationSwitchEl, el, [
                        ['sl-change', this.boundGeolocationChange],
                      ]) as (HTMLElement & { checked: boolean }) | undefined)
                    }
                    aria-label={t('settingTitleGeolocation', locale)}
                  ></sl-switch>
                </div>
                {this.renderPermissionRow(this.geolocationPermission, locale, this.requestingGeolocation, () =>
                  this.handleRequestGeolocationPermission(),
                )}
              </div>
            </div>
            {this.renderResetButton('geolocationEnabled')}
          </div>

          <div class="setting-row">
            <div class="setting-card">
              <div class="setting-info">
                <div class="setting-title">{t('settingTitleCloudPrivacyBadge', locale)}</div>
                <div class="setting-description">{t('settingDescriptionCloudPrivacyBadge', locale)}</div>
              </div>
              <div class="setting-control">
                <div class="switch-control">
                  <sl-switch
                    checked={showCloudPrivacyBadge}
                    ref={(el: HTMLElement & { checked: boolean }) =>
                      (this.cloudPrivacyBadgeSwitchEl = this.bindElementEvents(this.cloudPrivacyBadgeSwitchEl, el, [
                        ['sl-change', this.boundCloudPrivacyBadgeChange],
                      ]) as (HTMLElement & { checked: boolean }) | undefined)
                    }
                    aria-label={t('settingTitleCloudPrivacyBadge', locale)}
                  ></sl-switch>
                </div>
              </div>
            </div>
            {this.renderResetButton('showCloudPrivacyBadge')}
          </div>
        </div>
      </div>
    );
  }
}
