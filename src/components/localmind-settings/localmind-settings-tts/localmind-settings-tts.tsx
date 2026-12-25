import { Component, h, Method, State } from '@stencil/core';
import { Alert } from '../../../services/alert.service';
import { settingsService, settingsState } from '../../../services/settings.service';
import { TtsService } from '../../../services/tts.service';
import { LocalMindSettings, TtsVoice, TtsVoiceDownloadProgress } from '../../../types/interfaces';

const FALLBACK_BUILT_IN_VOICE = 'en_US-hfc_female-medium';
const DEFAULT_PREVIEW_TEXT = 'Hello! This is a short voice preview in English.';

const PREVIEW_TEXT_BY_LANGUAGE: Record<string, string> = {
  en: DEFAULT_PREVIEW_TEXT,
  ro: 'Salut! Aceasta este o probă de voce în limba română.',
  es: '¡Hola! Esta es una prueba de voz en español.',
  fr: 'Bonjour ! Ceci est un aperçu vocal en français.',
  de: 'Hallo! Dies ist eine kurze Stimmprobe auf Deutsch.',
  it: 'Ciao! Questa è una breve prova vocale in italiano.',
  pt: 'Olá! Esta é uma breve amostra de voz em português.',
  nl: 'Hallo! Dit is een korte stemtest in het Nederlands.',
  pl: 'Cześć! To jest krótka próbka głosu po polsku.',
  ru: 'Привет! Это короткий образец голоса на русском языке.',
  uk: 'Привіт! Це короткий зразок голосу українською мовою.',
  tr: 'Merhaba! Bu, Türkçe kısa bir ses örneğidir.',
  sv: 'Hej! Det här är ett kort röstprov på svenska.',
  el: 'Γεια σου! Αυτό είναι ένα σύντομο δείγμα φωνής στα ελληνικά.',
  hu: 'Szia! Ez egy rövid hangminta magyar nyelven.',
  cs: 'Ahoj! Toto je krátká ukázka hlasu v češtině.',
  bg: 'Здравей! Това е кратък гласов пример на български език.',
  zh: '你好！这是一段中文语音试听。',
};

function getPreviewTextForVoice(voice: TtsVoice): string {
  const rawLocale = (voice.locale || voice.id.match(/^([a-z]{2})_[A-Z]{2}\b/)?.[0] || '').toLowerCase();
  const lang = rawLocale.split(/[-_]/)[0];
  return PREVIEW_TEXT_BY_LANGUAGE[lang] || DEFAULT_PREVIEW_TEXT;
}

@Component({
  tag: 'localmind-settings-tts',
  styleUrl: 'localmind-settings-tts.css',
  shadow: true,
})
export class LocalMindSettingsTts {
  @State() formValues: Partial<LocalMindSettings> = {};
  @State() voices: TtsVoice[] = [];
  @State() builtInVoiceId: string = FALLBACK_BUILT_IN_VOICE;
  @State() voicesDir = 'models/tts';
  @State() selectedLanguage = 'all';
  @State() loading = false;
  @State() backendError = '';
  @State() downloadingVoices: Record<string, TtsVoiceDownloadProgress> = {};
  @State() deletingVoiceId: string | null = null;
  @State() previewingVoiceId: string | null = null;
  @State() previewGenerating = false;
  @State() previewPlaying = false;

  private ttsSelectEl?: HTMLElement & { value?: string };
  private languageFilterEl?: HTMLElement & { value?: string };
  private previousTtsStateChange?: typeof TtsService.onStateChange;
  private boundTtsStateHandler?: typeof TtsService.onStateChange;
  private isDisconnected = false;
  private isStartingPreview = false;
  private loadRequestId = 0;

  private boundHandleVoiceChange: EventListener = event => {
    const selectedVoiceId = (event.target as HTMLSelectElement | null)?.value || this.builtInVoiceId;
    this.setDefaultVoice(selectedVoiceId);
  };

  private boundHandleLanguageFilterChange: EventListener = event => {
    this.selectedLanguage = (event.target as HTMLSelectElement | null)?.value || 'all';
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

  componentWillLoad() {
    this.isDisconnected = false;
    this.previousTtsStateChange = TtsService.onStateChange;
    this.boundTtsStateHandler = ttsState => {
      this.previousTtsStateChange?.(ttsState);
      if (this.isDisconnected) return;
      this.previewGenerating = ttsState.isGenerating;
      this.previewPlaying = ttsState.isPlaying;
      if (ttsState.isGenerating || ttsState.isPlaying) {
        this.isStartingPreview = false;
      } else if (!this.isStartingPreview) {
        this.previewingVoiceId = null;
      }
    };
    TtsService.onStateChange = this.boundTtsStateHandler;
    this.syncFormValues();
    void this.loadVoices();
  }

  disconnectedCallback() {
    this.isDisconnected = true;
    this.loadRequestId++;
    this.bindElementEvents(this.ttsSelectEl, undefined, [['sl-change', this.boundHandleVoiceChange]]);
    this.bindElementEvents(this.languageFilterEl, undefined, [['sl-change', this.boundHandleLanguageFilterChange]]);
    if (this.previewingVoiceId) {
      TtsService.stop();
    }
    if (this.boundTtsStateHandler && TtsService.onStateChange === this.boundTtsStateHandler && this.previousTtsStateChange) {
      TtsService.onStateChange = this.previousTtsStateChange;
    }
  }

  get installedVoices(): TtsVoice[] {
    return this.voices
      .filter(voice => voice.installed)
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
  }

  get activeDefaultVoice(): string {
    const candidate = this.formValues.defaultTtsVoice || settingsState.defaultTtsVoice;
    if (candidate && this.installedVoices.some(voice => voice.id === candidate)) {
      return candidate;
    }
    return this.builtInVoiceId;
  }

  private getVoiceLanguageKey(voice: TtsVoice): string {
    return voice.locale || (voice.language || 'Other').toLowerCase().replace(/[^a-z0-9]+/g, '_');
  }

  private getLanguageOptions(): Array<{ key: string; language: string; count: number }> {
    const groups = new Map<string, { language: string; count: number }>();
    for (const voice of this.voices) {
      const key = this.getVoiceLanguageKey(voice);
      const language = voice.language || 'Other';
      const existing = groups.get(key);
      if (existing) {
        existing.count += 1;
      } else {
        groups.set(key, { language, count: 1 });
      }
    }
    return Array.from(groups.entries())
      .map(([key, info]) => ({ key, ...info }))
      .sort((a, b) => a.language.localeCompare(b.language, undefined, { sensitivity: 'base' }));
  }

  private sortedVoices(): TtsVoice[] {
    const defaultId = this.activeDefaultVoice;
    const filtered =
      this.selectedLanguage === 'all' ? this.voices : this.voices.filter(voice => this.getVoiceLanguageKey(voice) === this.selectedLanguage);
    return [...filtered].sort((a, b) => {
      const aDefault = a.id === defaultId ? 0 : 1;
      const bDefault = b.id === defaultId ? 0 : 1;
      if (aDefault !== bDefault) return aDefault - bDefault;

      const aInstalled = a.installed ? 0 : 1;
      const bInstalled = b.installed ? 0 : 1;
      if (aInstalled !== bInstalled) return aInstalled - bInstalled;

      return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
    });
  }

  async loadVoices() {
    const requestId = ++this.loadRequestId;
    this.loading = true;
    this.backendError = '';
    try {
      const response = await TtsService.getVoices();
      if (this.isDisconnected || requestId !== this.loadRequestId) return;
      this.voices = response.voices;
      this.builtInVoiceId = response.builtInVoiceId || FALLBACK_BUILT_IN_VOICE;
      this.voicesDir = response.voicesDir || 'models/tts';
      if (this.selectedLanguage !== 'all' && !this.voices.some(voice => this.getVoiceLanguageKey(voice) === this.selectedLanguage)) {
        this.selectedLanguage = 'all';
      }
      this.ensureDefaultVoice();
      this.syncFormValues();
    } catch (error) {
      if (this.isDisconnected || requestId !== this.loadRequestId) return;
      this.backendError = error instanceof Error ? error.message : 'Unable to reach TTS backend.';
    } finally {
      if (!this.isDisconnected && requestId === this.loadRequestId) {
        this.loading = false;
      }
    }
  }

  ensureDefaultVoice() {
    if (this.installedVoices.length === 0) return;
    const savedVoice = settingsState.defaultTtsVoice;
    const hasSavedVoice = this.installedVoices.some(voice => voice.id === savedVoice);
    if (!hasSavedVoice) {
      settingsService.updateSetting('defaultTtsVoice', this.builtInVoiceId);
    }
  }

  syncFormValues() {
    this.formValues = {
      ...this.formValues,
      defaultTtsVoice: settingsState.defaultTtsVoice || this.builtInVoiceId,
    };
  }

  setDefaultVoice(voiceId: string) {
    this.formValues = {
      ...this.formValues,
      defaultTtsVoice: voiceId,
    };
    if (this.ttsSelectEl) {
      this.ttsSelectEl.value = voiceId;
    }
    settingsService.updateSetting('defaultTtsVoice', voiceId);
  }

  async previewVoice(voice: TtsVoice) {
    if (this.previewingVoiceId === voice.id && (this.previewGenerating || this.previewPlaying)) {
      this.isStartingPreview = false;
      TtsService.stop();
      this.previewingVoiceId = null;
      return;
    }

    this.isStartingPreview = true;
    this.previewingVoiceId = voice.id;
    try {
      await TtsService.previewVoice(voice.id, getPreviewTextForVoice(voice));
    } finally {
      this.isStartingPreview = false;
      if (!this.isDisconnected && !this.previewGenerating && !this.previewPlaying && this.previewingVoiceId === voice.id) {
        this.previewingVoiceId = null;
      }
    }
  }

  async deleteVoice(voice: TtsVoice) {
    if (voice.builtIn || this.deletingVoiceId) {
      return;
    }

    if (this.previewingVoiceId === voice.id) {
      this.isStartingPreview = false;
      TtsService.stop();
      this.previewingVoiceId = null;
    }

    this.deletingVoiceId = voice.id;
    try {
      await TtsService.deleteVoice(voice.id);
      TtsService.invalidateCacheForVoice(voice.id);
      if (this.isDisconnected) return;
      const wasDefault = this.activeDefaultVoice === voice.id;
      if (wasDefault) {
        this.setDefaultVoice(this.builtInVoiceId);
      }
      await this.loadVoices();
      Alert.success(`${voice.name} deleted.`);
    } catch (error) {
      if (this.isDisconnected) return;
      const message = error instanceof Error ? error.message : `Failed to delete ${voice.name}.`;
      Alert.error(message);
    } finally {
      if (!this.isDisconnected) {
        this.deletingVoiceId = null;
      }
    }
  }

  async installVoice(voice: TtsVoice) {
    if (this.downloadingVoices[voice.id]) {
      return;
    }

    this.downloadingVoices = {
      ...this.downloadingVoices,
      [voice.id]: {
        voiceId: voice.id,
        stage: 'downloading',
        fileIndex: 1,
        totalFiles: 2,
        fileName: `${voice.id}.onnx`,
        percent: 0,
        downloadedBytes: 0,
        totalBytes: 0,
        message: `Starting download for ${voice.name}…`,
      },
    };

    try {
      await TtsService.downloadVoice(voice.id, progress => {
        if (this.isDisconnected) return;
        this.downloadingVoices = {
          ...this.downloadingVoices,
          [voice.id]: progress,
        };
      });

      if (this.isDisconnected) return;
      const finalProgress = this.downloadingVoices[voice.id];
      if (finalProgress?.stage === 'error') {
        Alert.error(finalProgress.error || finalProgress.message || `Failed to install ${voice.name}.`);
        return;
      }

      await this.loadVoices();
      Alert.success(`${voice.name} installed successfully.`);
    } catch (error) {
      if (this.isDisconnected) return;
      const message = error instanceof Error ? error.message : `Failed to install ${voice.name}.`;
      Alert.error(message);
    } finally {
      if (!this.isDisconnected) {
        const next = { ...this.downloadingVoices };
        delete next[voice.id];
        this.downloadingVoices = next;
      }
    }
  }

  @Method()
  async commitCurrentValues() {
    const nextValues: Partial<LocalMindSettings> = {
      ...this.formValues,
      defaultTtsVoice: this.activeDefaultVoice,
    };

    this.formValues = nextValues;

    Object.entries(nextValues).forEach(([key, value]) => {
      settingsService.updateSetting(key as keyof LocalMindSettings, value as never);
    });

    return nextValues;
  }

  private renderResetDefaultVoiceButton() {
    return (
      <div class="reset-btn-slot">
        <sl-tooltip content="Reset to Default" placement="bottom">
          <sl-icon-button
            name="arrow-counterclockwise"
            label="Reset to Default"
            class="reset-default-btn"
            onClick={(event: MouseEvent) => {
              this.setDefaultVoice(this.builtInVoiceId);
              (event.currentTarget as HTMLElement | null)?.blur?.();
            }}
          ></sl-icon-button>
        </sl-tooltip>
      </div>
    );
  }

  private renderVoiceRow(voice: TtsVoice) {
    const isDefault = this.activeDefaultVoice === voice.id;
    const isDeleting = this.deletingVoiceId === voice.id;
    const isPreviewActive = this.previewingVoiceId === voice.id && (this.previewGenerating || this.previewPlaying);
    const progress = this.downloadingVoices[voice.id];
    const isDownloading = Boolean(progress);
    const subtitle = [voice.gender, voice.quality].filter(Boolean).join(' · ');

    return (
      <div class={{ 'voice-row': true, 'is-default': isDefault, 'is-previewing': isPreviewActive }} key={voice.id}>
        <div class="voice-row-main">
          <div class="voice-cell-info">
            <div class="voice-name-row">
              <span class="voice-name">{voice.name}</span>
              {isDefault && <span class="voice-pill voice-pill-accent">Default</span>}
              {voice.builtIn && <span class="voice-pill">Built-in</span>}
            </div>
            {subtitle && <div class="voice-subtitle">{subtitle}</div>}
          </div>

          <div class="voice-cell-meta language-col numeric-col">
            <span class="voice-primary-meta">{voice.language}</span>
            {voice.locale && <span class="voice-secondary-meta">{voice.locale}</span>}
          </div>

          <div class="voice-cell-meta size-col numeric-col">
            <span class="voice-primary-meta">{voice.sizeLabel || '—'}</span>
          </div>

          <div class="voice-cell-status">
            {isDownloading && progress ? (
              <span class="row-status status-downloading">{progress.percent}%</span>
            ) : voice.installed ? (
              <span class="row-status status-downloaded">
                <span class="status-dot"></span>
                <span>Installed</span>
              </span>
            ) : null}
          </div>

          <div class="voice-cell-actions">
            {voice.installed ? (
              <div class="voice-action-group">
                <sl-tooltip content={isPreviewActive ? 'Stop preview' : 'Preview'} placement="bottom">
                  <sl-icon-button
                    class={{ 'voice-action-btn': true, 'preview-voice-btn': true, 'is-active': isPreviewActive }}
                    name={isPreviewActive ? 'stop-fill' : 'volume-up'}
                    label={isPreviewActive ? `Stop preview for ${voice.name}` : `Preview ${voice.name}`}
                    disabled={isDeleting}
                    onClick={(event: MouseEvent) => {
                      void this.previewVoice(voice);
                      (event.currentTarget as HTMLElement | null)?.blur?.();
                    }}
                  ></sl-icon-button>
                </sl-tooltip>
                {!isDefault && (
                  <sl-tooltip content="Set as default" placement="bottom">
                    <sl-icon-button
                      class="voice-action-btn default-voice-btn"
                      name="star"
                      label={`Set ${voice.name} as default`}
                      disabled={isDeleting}
                      onClick={(event: MouseEvent) => {
                        this.setDefaultVoice(voice.id);
                        (event.currentTarget as HTMLElement | null)?.blur?.();
                      }}
                    ></sl-icon-button>
                  </sl-tooltip>
                )}
                {!voice.builtIn && (
                  <sl-tooltip content="Delete" placement="bottom">
                    <sl-icon-button
                      class="voice-action-btn delete-voice-btn"
                      name="trash"
                      label={`Delete ${voice.name}`}
                      disabled={isDeleting}
                      onClick={() => void this.deleteVoice(voice)}
                    ></sl-icon-button>
                  </sl-tooltip>
                )}
              </div>
            ) : (
              <sl-tooltip content={isDownloading ? 'Installing…' : 'Install'} placement="bottom">
                <sl-icon-button
                  class="voice-action-btn download-voice-btn"
                  name="download"
                  label={`Install ${voice.name}`}
                  disabled={isDownloading}
                  onClick={() => void this.installVoice(voice)}
                ></sl-icon-button>
              </sl-tooltip>
            )}
          </div>
        </div>

        {isDownloading && progress && (
          <div class="voice-download-progress">
            <sl-progress-bar value={progress.percent || 0}></sl-progress-bar>
            <div class="voice-progress-message">
              File {progress.fileIndex}/{progress.totalFiles}
              {progress.fileName ? ` · ${progress.fileName}` : ''} ({progress.percent}%)
            </div>
          </div>
        )}
      </div>
    );
  }

  render() {
    const defaultVoice = this.activeDefaultVoice;
    const installed = this.installedVoices;
    const selectedVoice = installed.find(voice => voice.id === defaultVoice);
    const languageOptions = this.getLanguageOptions();
    const selectedLanguageOption = languageOptions.find(option => option.key === this.selectedLanguage);
    const voices = this.sortedVoices();

    return (
      <div class="settings-section">
        <div class="settings-header">Text to Speech</div>

        <div class="settings-grid">
          {this.backendError && (
            <div class="setting-row">
              <div class="status-notice danger" role="alert">
                <div class="status-notice-content">
                  <sl-icon name="exclamation-octagon" aria-hidden="true"></sl-icon>
                  <span>TTS backend unavailable ({this.backendError}). Start the server on port 8000.</span>
                </div>
                <sl-button size="small" variant="default" onClick={() => void this.loadVoices()}>
                  Retry
                </sl-button>
              </div>
              <div class="reset-btn-slot reset-btn-spacer" aria-hidden="true"></div>
            </div>
          )}

          <div class="setting-row">
            <div class="setting-card">
              <div class="setting-info">
                <div class="setting-title">Default voice</div>
                <div class="setting-description">Piper voice used for speech synthesis.</div>
              </div>

              <div class="setting-control">
                <sl-select
                  class="param-select voice-dropdown"
                  placement="bottom"
                  aria-label="Default voice"
                  value={defaultVoice}
                  disabled={installed.length === 0}
                  ref={(el: any) =>
                    (this.ttsSelectEl = this.bindElementEvents(this.ttsSelectEl, el as HTMLElement | undefined, [['sl-change', this.boundHandleVoiceChange]]) as
                      | (HTMLElement & { value?: string })
                      | undefined)
                  }
                >
                  <div slot="prefix" class="selected-value-display">
                    <span class={{ 'selected-name': true, 'selected-placeholder': !selectedVoice }}>
                      {selectedVoice ? selectedVoice.name : this.loading ? 'Loading voices…' : 'No installed voices'}
                    </span>
                    {selectedVoice && <span class="selected-divider">|</span>}
                    {selectedVoice && <span class="selected-size">{selectedVoice.language}</span>}
                  </div>
                  {installed.map(voice => (
                    <sl-option key={voice.id} value={voice.id}>
                      <div class="dropdown-option">
                        <span class="dropdown-option-label">{voice.name}</span>
                        <span class="dropdown-option-size">{voice.language}</span>
                      </div>
                    </sl-option>
                  ))}
                </sl-select>
              </div>
            </div>
            {this.renderResetDefaultVoiceButton()}
          </div>
        </div>

        <div class="voices-section">
          <div class="setting-row subsection-header-row">
            <div class="subsection-header-content">
              <div class="subsection-title-group">
                <span class="subsection-title">Voices</span>
                {this.voices.length > 0 && (
                  <code class="setting-param">
                    {installed.length} / {this.voices.length} installed
                  </code>
                )}
              </div>
              <div class="subsection-actions">
                {languageOptions.length > 1 && (
                  <sl-select
                    size="small"
                    class="language-filter-select"
                    placement="bottom"
                    aria-label="Filter voices by language"
                    value={this.selectedLanguage}
                    ref={(el: any) =>
                      (this.languageFilterEl = this.bindElementEvents(this.languageFilterEl, el as HTMLElement | undefined, [
                        ['sl-change', this.boundHandleLanguageFilterChange],
                      ]) as (HTMLElement & { value?: string }) | undefined)
                    }
                  >
                    <div slot="prefix" class="selected-value-display filter-selected-display">
                      <span class="selected-name">{selectedLanguageOption ? selectedLanguageOption.language : 'All languages'}</span>
                      <span class="selected-size">{selectedLanguageOption ? selectedLanguageOption.count : this.voices.length}</span>
                    </div>
                    <sl-option value="all">
                      <div class="dropdown-option">
                        <span class="dropdown-option-label">All languages</span>
                        <span class="dropdown-option-size">{this.voices.length}</span>
                      </div>
                    </sl-option>
                    {languageOptions.map(option => (
                      <sl-option key={option.key} value={option.key}>
                        <div class="dropdown-option">
                          <span class="dropdown-option-label">{option.language}</span>
                          <span class="dropdown-option-size">{option.count}</span>
                        </div>
                      </sl-option>
                    ))}
                  </sl-select>
                )}
                <sl-icon-button
                  class="refresh-btn"
                  name="arrow-clockwise"
                  label="Refresh voices"
                  disabled={this.loading}
                  onClick={() => void this.loadVoices()}
                ></sl-icon-button>
              </div>
            </div>
            <div class="reset-btn-slot reset-btn-spacer" aria-hidden="true"></div>
          </div>

          <div class="setting-row">
            <div class="voices-table-card">
              {this.loading && voices.length === 0 ? (
                <div class="voices-loading">
                  <sl-spinner></sl-spinner>
                  <span>Loading voices…</span>
                </div>
              ) : voices.length > 0 ? (
                <div class="voices-table">
                  <div class="voices-table-header">
                    <span>Voice</span>
                    <span class="numeric-col language-col">Language</span>
                    <span class="numeric-col size-col">Size</span>
                    <span class="status-col">Status</span>
                    <span class="actions-col">Actions</span>
                  </div>
                  {voices.map(voice => this.renderVoiceRow(voice))}
                </div>
              ) : (
                <div class="empty-state">No TTS voices available.</div>
              )}
            </div>
            <div class="reset-btn-slot reset-btn-spacer" aria-hidden="true"></div>
          </div>

          {this.voicesDir && (
            <div class="setting-row">
              <div class="voices-dir-note">
                <span>Custom voices folder:</span> <span class="install-path">{this.voicesDir}</span>
              </div>
              <div class="reset-btn-slot reset-btn-spacer" aria-hidden="true"></div>
            </div>
          )}
        </div>
      </div>
    );
  }
}
