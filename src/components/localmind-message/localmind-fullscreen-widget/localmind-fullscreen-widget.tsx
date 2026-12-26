import { Component, Event, EventEmitter, h, Listen, Prop, State, Watch } from '@stencil/core';
import type { WidgetAttachment } from '../../../types/interfaces';
import { getActiveEffectiveTheme, themeService, type EffectiveTheme } from '../../../services/theme.service';
import { WIDGET_SANDBOX_PATH } from '../../../services/widget-validator.service';
import { createWidgetId, sanitizeWidgetState } from '../../../utils/conversation-widgets';
import { collectWidgetThemeCssVars } from '../../../utils/widget-theme';

@Component({
  tag: 'localmind-fullscreen-widget',
  styleUrl: 'localmind-fullscreen-widget.css',
  shadow: true,
})
export class LocalMindFullscreenWidget {
  @Prop() widget!: WidgetAttachment;
  @Prop() suppressEscape = false;

  @Event() closeFullscreen!: EventEmitter<void>;
  @Event({ bubbles: true, composed: true }) widgetStateChange!: EventEmitter<{
    widgetId: string;
    state: Record<string, unknown> | undefined;
  }>;
  @Event({ bubbles: true, composed: true }) viewWidgetSourceRequested!: EventEmitter<{ widgetId: string }>;

  @State() activeTheme: EffectiveTheme = getActiveEffectiveTheme();
  @State() isLoaded = false;
  @State() runtimeError: string | null = null;
  @State() mountGeneration = 0;

  private iframeEl?: HTMLIFrameElement;
  private instanceToken = createWidgetId('fs');
  private unsubscribeTheme?: () => void;
  private pendingInitialStateOverride: Record<string, unknown> | null = null;

  private get currentChannelId(): string {
    return `fullscreen-${this.widget?.id || 'widget'}-${this.mountGeneration}-${this.instanceToken}`;
  }

  componentWillLoad() {
    if (this.widget) {
      this.runtimeError = this.widget.loadError ?? null;
    }
  }

  componentDidLoad() {
    window.addEventListener('message', this.handleWindowMessage);
    this.unsubscribeTheme = themeService.subscribe(theme => {
      if (this.activeTheme !== theme) {
        this.activeTheme = theme;
        this.postThemeToIframe(theme);
      }
    });
  }

  disconnectedCallback() {
    window.removeEventListener('message', this.handleWindowMessage);
    this.unsubscribeTheme?.();
    this.unsubscribeTheme = undefined;
  }

  @Watch('widget')
  handleWidgetChange(next: WidgetAttachment | undefined, prev: WidgetAttachment | undefined) {
    if (!next) return;
    if (!prev || next.id !== prev.id) {
      this.runtimeError = next.loadError ?? null;
      this.isLoaded = false;
      this.mountGeneration++;
    }
  }

  @Listen('keydown', { target: 'window' })
  handleKeyDown(event: KeyboardEvent) {
    if (this.suppressEscape) return;
    if (event.key === 'Escape' && !event.defaultPrevented) {
      event.preventDefault();
      this.requestClose();
    }
  }

  private postThemeToIframe(theme: EffectiveTheme) {
    if (!this.iframeEl?.contentWindow) return;
    try {
      this.iframeEl.contentWindow.postMessage(
        {
          type: 'lm:widget-theme',
          channelId: this.currentChannelId,
          theme,
          cssVars: collectWidgetThemeCssVars(theme),
        },
        '*',
      );
    } catch {
      // Ignore
    }
  }

  private postInitToIframe() {
    if (!this.iframeEl?.contentWindow || !this.widget) return;
    const theme = this.activeTheme;
    const initialState =
      this.pendingInitialStateOverride !== null
        ? this.pendingInitialStateOverride
        : (this.widget.state ?? this.widget.initialState ?? {});
    this.pendingInitialStateOverride = null;
    try {
      this.iframeEl.contentWindow.postMessage(
        {
          type: 'lm:widget-init',
          channelId: this.currentChannelId,
          html: this.widget.html,
          css: this.widget.css ?? '',
          js: this.widget.js ?? '',
          theme,
          cssVars: collectWidgetThemeCssVars(theme),
          initialState,
          fullscreen: true,
        },
        '*',
      );
    } catch {
      // Ignore
    }
  }

  private flushIframeState() {
    if (!this.iframeEl?.contentWindow) return;
    try {
      this.iframeEl.contentWindow.postMessage(
        {
          type: 'lm:widget-flush',
          channelId: this.currentChannelId,
        },
        '*',
      );
    } catch {
      // Ignore
    }
  }

  private handleWindowMessage = (event: MessageEvent) => {
    if (!this.iframeEl?.contentWindow || event.source !== this.iframeEl.contentWindow) return;
    const data = event.data;
    if (!data || typeof data !== 'object' || data.channelId !== this.currentChannelId) return;

    if (data.type === 'lm:widget-ready') {
      this.postInitToIframe();
      return;
    }

    if (data.type === 'lm:widget-mounted') {
      this.isLoaded = true;
      if (Array.isArray(data.errors) && data.errors.length > 0 && typeof data.errors[0] === 'string') {
        this.runtimeError = data.errors[0];
      }
      return;
    }

    if (data.type === 'lm:widget-state') {
      const cleanState = sanitizeWidgetState(data.state);
      if (cleanState && this.widget) {
        this.widgetStateChange.emit({ widgetId: this.widget.id, state: cleanState });
      }
      return;
    }

    if (data.type === 'lm:widget-error') {
      const message = typeof data.message === 'string' && data.message.trim() ? data.message.trim() : 'Widget runtime error';
      this.runtimeError = message;
      this.isLoaded = true;
    }
  };

  private requestClose = () => {
    this.flushIframeState();
    this.closeFullscreen.emit();
  };

  private handleBackdropClick = (event: MouseEvent) => {
    if (event.target === event.currentTarget) {
      this.requestClose();
    }
  };

  private handleReset = () => {
    if (!this.widget) return;
    const resetState = sanitizeWidgetState(this.widget.initialState);
    this.pendingInitialStateOverride = resetState ?? {};
    this.runtimeError = null;
    this.isLoaded = false;
    this.widgetStateChange.emit({ widgetId: this.widget.id, state: resetState });
    this.mountGeneration++;
  };

  private handleViewSource = () => {
    if (!this.widget) return;
    this.viewWidgetSourceRequested.emit({ widgetId: this.widget.id });
  };

  render() {
    if (!this.widget) return null;

    const channelId = this.currentChannelId;
    const iframeSrc = `${WIDGET_SANDBOX_PATH}?cid=${encodeURIComponent(channelId)}`;

    return (
      <div class="fullscreen-backdrop" onClick={this.handleBackdropClick}>
        <div class="fullscreen-shell" role="dialog" aria-modal="true" aria-label={this.widget.title}>
          <div class="fullscreen-header">
            <div class="fullscreen-heading">
              <h2 class="fullscreen-title">{this.widget.title}</h2>
              {this.widget.subtitle && <p class="fullscreen-subtitle">{this.widget.subtitle}</p>}
            </div>
            <div class="fullscreen-actions">
              <sl-tooltip content="Reset widget" placement="bottom">
                <button
                  class="fullscreen-action-button"
                  type="button"
                  aria-label="Reset widget"
                  onClick={this.handleReset}
                >
                  <sl-icon name="arrow-counterclockwise"></sl-icon>
                </button>
              </sl-tooltip>
              <sl-tooltip content="View source" placement="bottom">
                <button
                  class="fullscreen-action-button"
                  type="button"
                  aria-label="View widget source"
                  onClick={this.handleViewSource}
                >
                  <sl-icon name="code-slash"></sl-icon>
                </button>
              </sl-tooltip>
              <sl-tooltip content="Close fullscreen" placement="bottom">
                <button
                  class="fullscreen-action-button"
                  type="button"
                  aria-label="Close fullscreen"
                  onClick={this.requestClose}
                >
                  <sl-icon name="x-lg"></sl-icon>
                </button>
              </sl-tooltip>
            </div>
          </div>

          <div class="fullscreen-body">
            <iframe
              key={channelId}
              ref={el => (this.iframeEl = el as HTMLIFrameElement | undefined)}
              class={{ 'fullscreen-iframe': true, 'is-loaded': this.isLoaded }}
              data-mount-gen={String(this.mountGeneration)}
              title={this.widget.title}
              sandbox="allow-scripts"
              src={iframeSrc}
            ></iframe>
          </div>

          {this.runtimeError && (
            <div class="fullscreen-error-banner" role="alert">
              <sl-icon name="exclamation-triangle" aria-hidden="true"></sl-icon>
              <span class="fullscreen-error-text">{this.runtimeError}</span>
            </div>
          )}
        </div>
      </div>
    );
  }
}
