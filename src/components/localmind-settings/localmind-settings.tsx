import { Component, h, Method, Prop, State, Element } from '@stencil/core';
import { backgroundTasksService } from '../../services/background-tasks.service';
import { settingsService } from '../../services/settings.service';
import { t } from '../../services/i18n.service';
import { settingsState } from '../../services/settings.service';
import { Alert } from '../../services/alert.service';

@Component({
  tag: 'localmind-settings',
  styleUrl: 'localmind-settings.css',
  shadow: true,
})
export class LocalMindSettings {
  @Prop({ mutable: true, reflect: true }) open: boolean = false;
  @Prop() models!: any[];
  @Prop() ollamaRunning!: boolean;

  @Element() el!: HTMLElement;

  @State() activeTab!: string;
  @State() private taskTick = 0;

  private isDisconnected = false;
  private unsubscribeTasks?: () => void;

  componentWillLoad() {
    this.isDisconnected = false;
    this.activeTab = 'general';
    this.unsubscribeTasks = backgroundTasksService.subscribe('any', () => {
      if (!this.isDisconnected) {
        this.taskTick = (this.taskTick + 1) % 1_000_000;
      }
    });
  }

  disconnectedCallback() {
    this.isDisconnected = true;
    this.unsubscribeTasks?.();
    this.unsubscribeTasks = undefined;
  }

  @Method()
  async show(initialTab?: string) {
    if (initialTab) {
      this.activeTab = initialTab;
    }
    this.open = true;
  }

  @Method()
  async hide() {
    this.open = false;
    settingsService.discardUnsavedChanges();
  }

  handleBackdropClick(e: MouseEvent) {
    const target = e.target as HTMLElement;
    if (target.classList.contains('backdrop')) {
      this.hide();
    }
  }

  async handleTabChange(tabId: string) {
    const activePanel = this.el.shadowRoot?.querySelector(`localmind-settings-${this.activeTab}`) as any;
    if (activePanel?.commitCurrentValues) {
      await activePanel.commitCurrentValues();
    }
    this.activeTab = tabId;
  }

  async handleSave() {
    const locale = settingsState.language || 'English';

    try {
      const settingsPanels = this.el.shadowRoot?.querySelectorAll(
        'localmind-settings-general, localmind-settings-instructions, localmind-settings-model, localmind-settings-cloud, localmind-settings-appearance, localmind-settings-image-gen, localmind-settings-upscaler, localmind-settings-serpapi, localmind-settings-printing, localmind-settings-tts, localmind-settings-voice',
      );
      for (const panel of Array.from(settingsPanels ?? []) as any[]) {
        if (panel.commitCurrentValues) {
          await panel.commitCurrentValues();
        }
      }
      settingsService.saveSettings();
      this.open = false;
    } catch (error) {
      console.error('Failed to save settings:', error);
      Alert.error(t('saveError', locale));
    }
  }

  renderHeader() {
    const locale = settingsState.language || 'English';

    return (
      <div class="header">
        <div class="header-left">
          <div class="icon-box primary">
            <sl-icon name="gear"></sl-icon>
          </div>
          <div>
            <div class="main-title">{t('settingsTitle', locale)}</div>
            <div class="sub-title">{t('settingsSubtitle', locale)}</div>
          </div>
        </div>
        <sl-icon-button name="x" class="close-btn" onClick={() => this.hide()}></sl-icon-button>
      </div>
    );
  }

  renderSidebar() {
    const locale = settingsState.language || 'English';
    const coreTabs = [
      { id: 'general', title: 'General', subtitle: 'Language, notifications & shortcuts', icon: 'gear' },
      {
        id: 'instructions',
        title: t('tabInstructions', locale),
        subtitle: t('tabInstructionsSubtitle', locale),
        icon: 'journal-text',
      },
      { id: 'model', title: 'Model', subtitle: 'Model defaults and generation', icon: 'boxes' },
      { id: 'cloud', title: 'Ollama Cloud', subtitle: 'Credits, usage and pricing', icon: 'cloud' },
      { id: 'appearance', title: 'Appearance', subtitle: 'Theme and accent color', icon: 'brightness-high' },
      {
        id: 'memories',
        title: t('tabMemories', locale),
        subtitle: t('tabMemoriesSubtitle', locale),
        icon: 'journal-bookmark',
      },
    ];

    const moduleTabs = [
      { id: 'code-execution', title: 'Code Execution', subtitle: 'Sandbox mode & playground packages', icon: 'terminal' },
      { id: 'image-gen', title: 'Image Generation', subtitle: 'Local & cloud image generation', icon: 'image' },
      { id: 'upscaler', title: 'Image Upscaler', subtitle: 'Local AI upscaling & models', icon: 'arrows-angle-expand' },
      { id: 'web-search', title: 'Web Search', subtitle: 'Search provider and API keys', icon: 'globe' },
      { id: 'serpapi', title: 'Reverse Image Search', subtitle: 'Google Lens via SerpApi', icon: 'camera' },
      { id: 'printing', title: '3D Printing', subtitle: 'Build volume, STL tools & model search', icon: 'box' },
      { id: 'tts', title: 'Text to Speech', subtitle: 'Voice models settings', icon: 'volume-up' },
      { id: 'voice', title: 'Voice & Dictation', subtitle: 'Whisper models & dictation', icon: 'mic' },
    ];

    return (
      <div class="sidebar">
        <div class="tabs-list">
          {coreTabs.map(tab => (
            <localmind-setting-tab
              tabId={tab.id}
              tabTitle={tab.title}
              subtitle={tab.subtitle}
              icon={tab.icon}
              active={this.activeTab === tab.id}
              onClick={() => this.handleTabChange(tab.id)}
            ></localmind-setting-tab>
          ))}

          <div class="tabs-section-divider"></div>
          <div class="tabs-section-header">
            <sl-icon name="puzzle" class="tabs-section-icon"></sl-icon>
            <span>Modules</span>
          </div>

          {moduleTabs.map(tab => (
            <localmind-setting-tab
              tabId={tab.id}
              tabTitle={tab.title}
              subtitle={tab.subtitle}
              icon={tab.icon}
              active={this.activeTab === tab.id}
              busy={backgroundTasksService.hasActiveTasksForTab(tab.id)}
              onClick={() => this.handleTabChange(tab.id)}
            ></localmind-setting-tab>
          ))}
        </div>

        <div class="sidebar-bottom-slot">
          <slot name="sidebar-footer"></slot>
        </div>
      </div>
    );
  }

  renderMainArea() {
    return (
      <div class="main-area">
        <slot name={this.activeTab}>
          {this.activeTab === 'general' ? (
            <localmind-settings-general></localmind-settings-general>
          ) : this.activeTab === 'instructions' ? (
            <localmind-settings-instructions></localmind-settings-instructions>
          ) : this.activeTab === 'model' ? (
            <localmind-settings-model models={this.models} ollamaRunning={this.ollamaRunning}></localmind-settings-model>
          ) : this.activeTab === 'cloud' ? (
            <localmind-settings-cloud models={this.models}></localmind-settings-cloud>
          ) : this.activeTab === 'appearance' ? (
            <localmind-settings-appearance></localmind-settings-appearance>
          ) : this.activeTab === 'memories' ? (
            <localmind-settings-memories></localmind-settings-memories>
          ) : this.activeTab === 'tts' ? (
            <localmind-settings-tts></localmind-settings-tts>
          ) : this.activeTab === 'code-execution' ? (
            <localmind-settings-code-execution></localmind-settings-code-execution>
          ) : this.activeTab === 'image-gen' ? (
            <localmind-settings-image-gen></localmind-settings-image-gen>
          ) : this.activeTab === 'upscaler' ? (
            <localmind-settings-upscaler></localmind-settings-upscaler>
          ) : this.activeTab === 'web-search' ? (
            <localmind-settings-web-search></localmind-settings-web-search>
          ) : this.activeTab === 'serpapi' ? (
            <localmind-settings-serpapi></localmind-settings-serpapi>
          ) : this.activeTab === 'printing' ? (
            <localmind-settings-printing></localmind-settings-printing>
          ) : this.activeTab === 'voice' ? (
            <localmind-settings-voice></localmind-settings-voice>
          ) : (
            <div class="empty-state">
              <p>Settings for {this.activeTab} will be rendered here.</p>
            </div>
          )}
        </slot>
      </div>
    );
  }

  renderFooter() {
    const locale = settingsState.language || 'English';

    return (
      <div class="footer">
        <sl-button variant="primary" class="primary-btn" onClick={() => this.handleSave()}>
          <sl-icon slot="prefix" name="check2"></sl-icon> {t('saveButton', locale)}
        </sl-button>
      </div>
    );
  }

  render() {
    if (!this.open) return null;

    return (
      <div class="backdrop modal-backdrop-enter" onClick={e => this.handleBackdropClick(e)}>
        <div class="settings-card modal-surface-enter">
          {this.renderHeader()}
          <div class="layout-body">
            {this.renderSidebar()}
            {this.renderMainArea()}
          </div>
          {this.renderFooter()}
        </div>
      </div>
    );
  }
}
