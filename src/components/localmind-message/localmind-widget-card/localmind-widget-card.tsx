import { Component, Event, EventEmitter, h, Prop, State, Watch } from '@stencil/core';
import type { WidgetAttachment } from '../../../types/interfaces';
import { getActiveEffectiveTheme, themeService, type EffectiveTheme } from '../../../services/theme.service';
import { WIDGET_SANDBOX_PATH } from '../../../services/widget-validator.service';
import { clampWidgetHeight, createWidgetId, DEFAULT_WIDGET_HEIGHT, sanitizeWidgetState } from '../../../utils/conversation-widgets';
import { collectWidgetThemeCssVars } from '../../../utils/widget-theme';

function serializeStateSnapshot(state: Record<string, unknown> | undefined): string {
  if (!state) return '';
  try {
    return JSON.stringify(state);
  } catch {
    return '';
  }
}

@Component({
  tag: 'localmind-widget-card',
  styleUrl: 'localmind-widget-card.css',
  shadow: true,
})
export class LocalMindWidgetCard {
  @Prop() widget!: WidgetAttachment;
  @Prop() messageId = '';

  @State() activeTheme: EffectiveTheme = getActiveEffectiveTheme();
  @State() frameHeight: number = DEFAULT_WIDGET_HEIGHT;
  @State() isLoaded = false;
  @State() runtimeError: string | null = null;
  @State() mountGeneration = 0;

  @Event({ bubbles: true, composed: true }) widgetStateChange!: EventEmitter<{
    widgetId: string;
    state: Record<string, unknown> | undefined;
  }>;
  @Event({ bubbles: true, composed: true }) fullscreenWidgetRequested!: EventEmitter<{ widgetId: string }>;
  @Event({ bubbles: true, composed: true }) viewWidgetSourceRequested!: EventEmitter<{ widgetId: string }>;

  private iframeEl?: HTMLIFrameElement;
  private instanceToken = createWidgetId('inst');
  private unsubscribeTheme?: () => void;
  private lastKnownStateJson = '';
  private pendingInitialStateOverride: Record<string, unknown> | null = null;

  private get currentChannelId(): string {
    return `card-${this.widget?.id || 'widget'}-${this.mountGeneration}-${this.instanceToken}`;
  }

  componentWillLoad() {
    if (this.widget) {
      this.frameHeight = clampWidgetHeight(this.widget.height, DEFAULT_WIDGET_HEIGHT);
      this.runtimeError = this.widget.loadError ?? null;
      this.lastKnownStateJson = serializeStateSnapshot(this.widget.state ?? this.widget.initialState);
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
    const identityOrSourceChanged =
      !prev ||
      next.id !== prev.id ||
      next.html !== prev.html ||
      next.css !== prev.css ||
      next.js !== prev.js;

    if (identityOrSourceChanged) {
      this.frameHeight = clampWidgetHeight(next.height, DEFAULT_WIDGET_HEIGHT);
      this.runtimeError = next.loadError ?? null;
      this.isLoaded = false;
      this.lastKnownStateJson = serializeStateSnapshot(next.state ?? next.initialState);
      this.mountGeneration++;
      return;
    }

    const nextStateJson = serializeStateSnapshot(next.state ?? next.initialState);
    if (nextStateJson !== this.lastKnownStateJson) {
      // State changed externally (e.g. edited or reset in fullscreen modal); remount with latest state.
      this.lastKnownStateJson = nextStateJson;
      this.isLoaded = false;
      this.mountGeneration++;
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
      // Ignore postMessage failure if iframe is not ready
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
          fullscreen: false,
        },
        '*',
      );
    } catch {
      // Ignore postMessage failure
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
      if (typeof data.height === 'number' && data.height > 0) {
        this.frameHeight = clampWidgetHeight(data.height, this.frameHeight);
      }
      if (Array.isArray(data.errors) && data.errors.length > 0 && typeof data.errors[0] === 'string') {
        this.runtimeError = data.errors[0];
      }
      return;
    }

    if (data.type === 'lm:widget-resize') {
      if (typeof data.height === 'number' && data.height > 0) {
        const clamped = clampWidgetHeight(data.height, this.frameHeight);
        if (Math.abs(clamped - this.frameHeight) >= 2) {
          this.frameHeight = clamped;
        }
      }
      return;
    }

    if (data.type === 'lm:widget-state') {
      const cleanState = sanitizeWidgetState(data.state);
      if (cleanState && this.widget) {
        this.lastKnownStateJson = serializeStateSnapshot(cleanState);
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

  private handleReset = () => {
    if (!this.widget) return;
    const resetState = sanitizeWidgetState(this.widget.initialState);
    this.lastKnownStateJson = serializeStateSnapshot(resetState);
    this.pendingInitialStateOverride = resetState ?? {};
    this.runtimeError = null;
    this.isLoaded = false;
    this.frameHeight = clampWidgetHeight(this.widget.height, DEFAULT_WIDGET_HEIGHT);
    this.widgetStateChange.emit({ widgetId: this.widget.id, state: resetState });
    this.mountGeneration++;
  };

  private handleViewSource = () => {
    if (!this.widget) return;
    this.viewWidgetSourceRequested.emit({ widgetId: this.widget.id });
  };

  private handleOpenFullscreen = () => {
    if (!this.widget) return;
    this.flushIframeState();
    this.fullscreenWidgetRequested.emit({ widgetId: this.widget.id });
  };

  render() {
    if (!this.widget) return null;

    const channelId = this.currentChannelId;
    const iframeSrc = `${WIDGET_SANDBOX_PATH}?cid=${encodeURIComponent(channelId)}`;

    return (
      <section class="widget-card" aria-label={this.widget.title}>
        <div class="widget-header">
          <div class="widget-heading">
            <h3 class="widget-title">{this.widget.title}</h3>
            {this.widget.subtitle && <p class="widget-subtitle">{this.widget.subtitle}</p>}
          </div>
          <div class="widget-actions">
            <sl-tooltip content="Reset widget" placement="top">
              <button
                class="widget-action-button"
                type="button"
                aria-label="Reset widget"
                onClick={this.handleReset}
              >
                <sl-icon name="arrow-counterclockwise"></sl-icon>
              </button>
            </sl-tooltip>
            <sl-tooltip content="View source" placement="top">
              <button
                class="widget-action-button"
                type="button"
                aria-label="View widget source"
                onClick={this.handleViewSource}
              >
                <sl-icon name="code-slash"></sl-icon>
              </button>
            </sl-tooltip>
            <sl-tooltip content="Expand fullscreen" placement="top">
              <button
                class="widget-action-button"
                type="button"
                aria-label="View widget fullscreen"
                onClick={this.handleOpenFullscreen}
              >
                <sl-icon name="arrows-fullscreen"></sl-icon>
              </button>
            </sl-tooltip>
          </div>
        </div>

        <div class="widget-frame-shell">
          {!this.isLoaded && !this.runtimeError && (
            <div class="widget-loading-overlay" aria-hidden="true">
              <div class="widget-loading-shimmer"></div>
            </div>
          )}
          <iframe
            key={channelId}
            ref={el => (this.iframeEl = el as HTMLIFrameElement | undefined)}
            class={{ 'widget-iframe': true, 'is-loaded': this.isLoaded }}
            data-mount-gen={String(this.mountGeneration)}
            title={this.widget.title}
            sandbox="allow-scripts"
            src={iframeSrc}
            style={{ height: `${this.frameHeight}px` }}
          ></iframe>
        </div>

        {this.runtimeError && (
          <div class="widget-error-banner" role="alert">
            <sl-icon name="exclamation-triangle" aria-hidden="true"></sl-icon>
            <span class="widget-error-text">{this.runtimeError}</span>
          </div>
        )}
      </section>
    );
  }
}
