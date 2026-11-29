import { Component, h, Method, State } from '@stencil/core';
import { Alert } from '../../../services/alert.service';
import { settingsService, settingsState } from '../../../services/settings.service';
import { TtsService } from '../../../services/tts.service';
import { LocalMindSettings, TtsVoice, TtsVoiceDownloadProgress } from '../../../types/interfaces';

const FALLBACK_BUILT_IN_VOICE = 'en_US-hfc_female-medium';

@Component({
  tag: 'localmind-settings-tts',
  styleUrl: 'localmind-settings-tts.css',
  shadow: true,
})
export class LocalMindSettingsTts {
  @State() formValues: Partial<LocalMindSettings> = {};
  @State() voices: TtsVoice[] = [];
  @State() builtInVoiceId: string = FALLBACK_BUILT_IN_VOICE;
  @State() activeTab: 'installed' | 'available' = 'installed';
  @State() loading = false;
  @State() backendError = '';
  @State() downloadingVoices: Record<string, TtsVoiceDownloadProgress> = {};
  @State() deletingVoiceId: string | null = null;
  @State() previewingVoiceId: string | null = null;
  @State() previewGenerating = false;
  @State() previewPlaying = false;

  ttsSelectEl!: HTMLSelectElement;
  private previousTtsStateChange?: typeof TtsService.onStateChange;

  componentWillLoad() {
    this.previousTtsStateChange = TtsService.onStateChange;
    TtsService.onStateChange = ttsState => {
      this.previousTtsStateChange?.(ttsState);
      this.previewGenerating = ttsState.isGenerating;
      this.previewPlaying = ttsState.isPlaying;
      if (!ttsState.isGenerating && !ttsState.isPlaying) {
        this.previewingVoiceId = null;
      }
    };
    this.syncFormValues();
    this.loadVoices();
  }

  disconnectedCallback() {
    if (this.previewingVoiceId) {
      TtsService.stop();
    }
    if (this.previousTtsStateChange) {
      TtsService.onStateChange = this.previousTtsStateChange;
    }
  }

  get installedVoices(): TtsVoice[] {
    return this.voices.filter(voice => voice.installed);
  }

  get availableVoices(): TtsVoice[] {
    return this.voices.filter(voice => !voice.installed);
  }

  get activeDefaultVoice(): string {
    const candidate = this.formValues.defaultTtsVoice || settingsState.defaultTtsVoice;
    if (candidate && this.installedVoices.some(voice => voice.id === candidate)) {
      return candidate;
    }
    return this.builtInVoiceId;
  }

  async loadVoices() {
    this.loading = true;
    this.backendError = '';
    try {
      const response = await TtsService.getVoices();
      this.voices = response.voices;
      this.builtInVoiceId = response.builtInVoiceId || FALLBACK_BUILT_IN_VOICE;
      this.ensureDefaultVoice();
      this.syncFormValues();
    } catch (error) {
      this.backendError = error instanceof Error ? error.message : 'Unable to reach TTS backend.';
    } finally {
      this.loading = false;
    }
  }

  ensureDefaultVoice() {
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

  handleVoiceChange(event: Event) {
    const target = event.target as HTMLSelectElement;
    const selectedVoiceId = target.value || this.builtInVoiceId;
    this.setDefaultVoice(selectedVoiceId);
  }

  setDefaultVoice(voiceId: string) {
    this.formValues = {
      ...this.formValues,
      defaultTtsVoice: voiceId,
    };
    settingsService.updateSetting('defaultTtsVoice', voiceId);
  }

  async previewVoice(voice: TtsVoice) {
    if (this.previewingVoiceId === voice.id && (this.previewGenerating || this.previewPlaying)) {
      TtsService.stop();
      this.previewingVoiceId = null;
      return;
    }

    this.previewingVoiceId = voice.id;
    await TtsService.previewVoice(voice.id);
  }

  async deleteVoice(voice: TtsVoice) {
    if (voice.builtIn || this.deletingVoiceId) {
      return;
    }

    this.deletingVoiceId = voice.id;
    try {
      await TtsService.deleteVoice(voice.id);
      const wasDefault = this.activeDefaultVoice === voice.id;
      await this.loadVoices();
      if (wasDefault) {
        this.setDefaultVoice(this.builtInVoiceId);
      }
      Alert.success(`${voice.name} deleted.`);
    } catch (error) {
      const message = error instanceof Error ? error.message : `Failed to delete ${voice.name}.`;
      Alert.error(message);
    } finally {
      this.deletingVoiceId = null;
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
        message: `Starting download for ${voice.name}...`,
      },
    };

    try {
      await TtsService.downloadVoice(voice.id, progress => {
        this.downloadingVoices = {
          ...this.downloadingVoices,
          [voice.id]: progress,
        };
      });

      const finalProgress = this.downloadingVoices[voice.id];
      if (finalProgress?.stage === 'error') {
        Alert.error(finalProgress.error || finalProgress.message || `Failed to install ${voice.name}.`);
        return;
      }

      await this.loadVoices();
      Alert.success(`${voice.name} installed successfully.`);
    } catch (error) {
      const message = error instanceof Error ? error.message : `Failed to install ${voice.name}.`;
      Alert.error(message);
    } finally {
      const next = { ...this.downloadingVoices };
      delete next[voice.id];
      this.downloadingVoices = next;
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

  renderVoiceMeta(voice: TtsVoice) {
    const meta = [voice.language, voice.gender, voice.quality];

    if (voice.sizeLabel) {
      meta.push(voice.sizeLabel);
    }

    return meta.filter(Boolean).join(' • ');
  }

  renderInstalledTable() {
    const defaultVoice = this.activeDefaultVoice;
    const installed = this.installedVoices;

    if (this.loading && installed.length === 0) {
      return <div class="voice-empty-state">Loading voices...</div>;
    }

    if (installed.length === 0) {
      return <div class="voice-empty-state">No installed voices found.</div>;
    }

    return (
      <div class="voice-table">
        <div class="voice-table-header">
          <span>Voice model</span>
          <span>Details</span>
          <span class="actions-column">Actions</span>
        </div>

        {installed.map(voice => {
          const isDefault = defaultVoice === voice.id;
          const isDeleting = this.deletingVoiceId === voice.id;
          const isPreviewing = this.previewingVoiceId === voice.id && (this.previewGenerating || this.previewPlaying);

          return (
            <div class="voice-row" key={voice.id}>
              <div class="voice-name-cell">
                <div class="voice-name-line">
                  <span class="voice-name">{voice.name}</span>
                  {voice.builtIn && <span class="voice-badge voice-badge--built-in">Built-in</span>}
                </div>
                <span class="voice-id-subtext">{voice.id}</span>
                <span class="voice-meta">{this.renderVoiceMeta(voice)}</span>
              </div>

              <div class="voice-status">
                {isDefault && <span class="voice-badge voice-badge--default">Default</span>}
                {voice.builtIn && <span class="voice-built-in-note">Built-in voice, cannot be removed</span>}
              </div>

              <div class="voice-row-actions voice-row-actions--visible">
                <sl-button
                  size="small"
                  loading={this.previewingVoiceId === voice.id && this.previewGenerating}
                  disabled={isDeleting}
                  onClick={() => this.previewVoice(voice)}
                >
                  <sl-icon slot="prefix" name={isPreviewing ? 'stop-fill' : 'volume-up'}></sl-icon>
                  {isPreviewing ? 'Stop' : 'Preview'}
                </sl-button>
                {!isDefault && (
                  <sl-button size="small" disabled={isDeleting} onClick={() => this.setDefaultVoice(voice.id)}>
                    Set as Default
                  </sl-button>
                )}
                {!voice.builtIn && (
                  <sl-icon-button
                    name="trash"
                    label={`Delete ${voice.name}`}
                    class="delete-button"
                    disabled={isDeleting}
                    onClick={() => this.deleteVoice(voice)}
                  ></sl-icon-button>
                )}
              </div>
            </div>
          );
        })}
      </div>
    );
  }

  renderAvailableTable() {
    const available = this.availableVoices;

    if (this.loading && this.voices.length === 0) {
      return <div class="voice-empty-state">Loading available voices...</div>;
    }

    if (available.length === 0) {
      return <div class="voice-empty-state">All catalog voices are installed.</div>;
    }

    return (
      <div class="voice-table">
        <div class="voice-table-header">
          <span>Voice model</span>
          <span>Details</span>
          <span class="actions-column">Actions</span>
        </div>

        {available.map(voice => {
          const progress = this.downloadingVoices[voice.id];
          const isDownloading = Boolean(progress);

          return (
            <div class={{ 'voice-row': true, 'voice-row--downloading': isDownloading }} key={voice.id}>
              <div class="voice-name-cell">
                <span class="voice-name">{voice.name}</span>
                <span class="voice-id-subtext">{voice.id}</span>
                <span class="voice-meta">{this.renderVoiceMeta(voice)}</span>
              </div>

              <div class="voice-progress-cell">
                {isDownloading && (
                  <div class="voice-download-progress">
                    <sl-progress-bar value={progress.percent || 0}></sl-progress-bar>
                    <span class="voice-progress-text">
                      {progress.percent}% · {progress.fileName || progress.message}
                    </span>
                  </div>
                )}
              </div>

              <div class="voice-row-actions voice-row-actions--visible">
                <sl-button size="small" variant="primary" outline disabled={isDownloading} onClick={() => this.installVoice(voice)}>
                  <sl-icon slot="prefix" name="download"></sl-icon>
                  {isDownloading ? 'Installing...' : 'Install'}
                </sl-button>
              </div>
            </div>
          );
        })}
      </div>
    );
  }

  render() {
    const defaultVoice = this.activeDefaultVoice;
    const installed = this.installedVoices;
    const available = this.availableVoices;

    return (
      <div class="settings-section">
        <div class="settings-header">Text to Speech</div>

        <div class="settings-description">
          Manage and select the Piper TTS voice model used for speech synthesis.
        </div>

        {this.backendError && (
          <div class="backend-error-banner">
            <span>TTS backend unavailable ({this.backendError}). Make sure the TTS server is running on port 8000.</span>
            <sl-button size="small" onClick={() => this.loadVoices()}>
              Retry
            </sl-button>
          </div>
        )}

        <div class="setting-card">
          <div class="setting-info">
            <div class="setting-title">Default Voice</div>
            <div class="setting-description">
              This voice will be used for all Text to Speech responses.
            </div>
          </div>

          <div class="setting-control">
            <sl-select
              filled
              class="voice-dropdown"
              value={defaultVoice}
              disabled={installed.length === 0}
              ref={(el: any) => (this.ttsSelectEl = el as any)}
              placement="bottom"
              hoist
              onSlChange={(event: any) => this.handleVoiceChange(event)}
            >
              {installed.map(voice => (
                <sl-option key={voice.id} value={voice.id}>
                  <div class="dropdown-option">
                    <span class="dropdown-option-label">
                      {voice.name} ({voice.language})
                      {defaultVoice === voice.id && <sl-icon name="star-fill" class="default-star"></sl-icon>}
                    </span>
                    {voice.sizeLabel && <span class="dropdown-option-size">{voice.sizeLabel}</span>}
                  </div>
                </sl-option>
              ))}
            </sl-select>
          </div>
        </div>

        <div class="voice-tabs">
          <button
            type="button"
            class={{
              'voice-tab': true,
              'voice-tab--active': this.activeTab === 'installed',
            }}
            onClick={() => (this.activeTab = 'installed')}
          >
            Installed Voices ({installed.length})
          </button>

          <button
            type="button"
            class={{
              'voice-tab': true,
              'voice-tab--active': this.activeTab === 'available',
            }}
            onClick={() => (this.activeTab = 'available')}
          >
            Available Voices ({available.length})
          </button>
        </div>

        <div class="voice-list-card">
          <div class="voice-list-header">
            <div>
              <div class="voice-list-title">
                {this.activeTab === 'installed' ? 'Installed Voices' : 'Available Voices'}
              </div>
              <div class="voice-list-description">
                {this.activeTab === 'installed'
                  ? 'Manage voice models currently installed in LocalMind.'
                  : 'Browse and download additional Piper TTS voice models.'}
              </div>
            </div>

            {this.activeTab === 'available' && (
              <sl-button size="small" disabled={this.loading} onClick={() => this.loadVoices()}>
                <sl-icon slot="prefix" name="arrow-clockwise"></sl-icon>
                Refresh
              </sl-button>
            )}
          </div>

          {this.activeTab === 'installed' ? this.renderInstalledTable() : this.renderAvailableTable()}
        </div>
      </div>
    );
  }
}
