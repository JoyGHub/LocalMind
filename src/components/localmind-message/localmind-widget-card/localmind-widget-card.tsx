import { Component, Event, EventEmitter, h, Prop, State, Watch } from '@stencil/core';
import type { WidgetAttachment } from '../../../types/interfaces';
import { getActiveEffectiveTheme, themeService, type EffectiveTheme } from '../../../services/theme.service';
import { WIDGET_SANDBOX_PATH } from '../../../services/widget-validator.service';
import { clampWidgetHeight, createWidgetId, DEFAULT_WIDGET_HEIGHT, sanitizeWidgetState } from '../../../utils/conversation-widgets';
import { collectWidgetThemeCssVars } from '../../../utils/widget-theme';

interface WidgetFrameSlot {
  channelId: string;
  mountGen: number;
  initialState: Record<string, unknown>;
}

const SWAP_TIMEOUT_MS = 3500;
const RESET_SPIN_MIN_MS = 420;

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
  @State() suppressFade = false;
  @State() isResetting = false;
  @State() runtimeError: string | null = null;
  @State() activeSlot: WidgetFrameSlot | null = null;
  @State() stagingSlot: WidgetFrameSlot | null = null;

  @Event({ bubbles: true, composed: true }) widgetStateChange!: EventEmitter<{
    widgetId: string;
    state: Record<string, unknown> | undefined;
  }>;
  @Event({ bubbles: true, composed: true }) fullscreenWidgetRequested!: EventEmitter<{ widgetId: string }>;
  @Event({ bubbles: true, composed: true }) viewWidgetSourceRequested!: EventEmitter<{ widgetId: string }>;

  private iframeRefs = new Map<string, HTMLIFrameElement>();
  private instanceToken = createWidgetId('inst');
  private nextMountGen = 0;
  private unsubscribeTheme?: () => void;
  private lastKnownStateJson = '';
  private swapTimeoutId: ReturnType<typeof setTimeout> | null = null;
  private resetSpinTimerId: ReturnType<typeof setTimeout> | null = null;

  private createSlot(widgetId: string, initialState: Record<string, unknown>): WidgetFrameSlot {
    const mountGen = this.nextMountGen++;
    return {
      channelId: `card-${widgetId || 'widget'}-${mountGen}-${this.instanceToken}`,
      mountGen,
      initialState,
    };
  }

  private setIframeRef(channelId: string, el: HTMLIFrameElement | undefined) {
    if (el) {
      this.iframeRefs.set(channelId, el);
    } else {
      this.iframeRefs.delete(channelId);
    }
  }

  private pruneIframeRefs() {
    const activeId = this.activeSlot?.channelId;
    const stagingId = this.stagingSlot?.channelId;
    for (const key of Array.from(this.iframeRefs.keys())) {
      if (key !== activeId && key !== stagingId) {
        this.iframeRefs.delete(key);
      }
    }
  }

  private clearSwapTimeout() {
    if (this.swapTimeoutId !== null) {
      clearTimeout(this.swapTimeoutId);
      this.swapTimeoutId = null;
    }
  }

  private clearResetSpinTimer() {
    if (this.resetSpinTimerId !== null) {
      clearTimeout(this.resetSpinTimerId);
      this.resetSpinTimerId = null;
    }
  }

  private triggerResetSpin() {
    this.isResetting = true;
    this.clearResetSpinTimer();
    this.resetSpinTimerId = setTimeout(() => {
      this.resetSpinTimerId = null;
      if (!this.stagingSlot) {
        this.isResetting = false;
      }
    }, RESET_SPIN_MIN_MS);
  }

  componentWillLoad() {
    if (this.widget) {
      this.frameHeight = clampWidgetHeight(this.widget.height, DEFAULT_WIDGET_HEIGHT);
      this.runtimeError = this.widget.loadError ?? null;
      const initialState = this.widget.state ?? this.widget.initialState;
      this.lastKnownStateJson = serializeStateSnapshot(initialState);
      this.activeSlot = this.createSlot(this.widget.id, initialState ?? {});
    }
  }

  componentDidLoad() {
    window.addEventListener('message', this.handleWindowMessage);
    this.unsubscribeTheme = themeService.subscribe(theme => {
      if (this.activeTheme !== theme) {
        this.activeTheme = theme;
        this.postThemeToAllIframes(theme);
      }
    });
  }

  disconnectedCallback() {
    window.removeEventListener('message', this.handleWindowMessage);
    this.unsubscribeTheme?.();
    this.unsubscribeTheme = undefined;
    this.clearSwapTimeout();
    this.clearResetSpinTimer();
    this.iframeRefs.clear();
  }

  @Watch('widget')
  handleWidgetChange(next: WidgetAttachment | undefined, prev: WidgetAttachment | undefined) {
    if (!next) return;
    const identityOrSourceChanged =
      !prev ||
      !this.activeSlot ||
      next.id !== prev.id ||
      next.html !== prev.html ||
      next.css !== prev.css ||
      next.js !== prev.js;

    if (identityOrSourceChanged) {
      this.clearSwapTimeout();
      this.clearResetSpinTimer();
      this.isResetting = false;
      this.frameHeight = clampWidgetHeight(next.height, DEFAULT_WIDGET_HEIGHT);
      this.runtimeError = next.loadError ?? null;
      this.isLoaded = false;
      this.suppressFade = false;
      this.stagingSlot = null;
      const initialState = next.state ?? next.initialState;
      this.lastKnownStateJson = serializeStateSnapshot(initialState);
      this.activeSlot = this.createSlot(next.id, initialState ?? {});
      this.pruneIframeRefs();
      return;
    }

    const nextState = next.state ?? next.initialState;
    const nextStateJson = serializeStateSnapshot(nextState);
    if (nextStateJson !== this.lastKnownStateJson) {
      // State changed externally (e.g. edited or reset in fullscreen modal); swap seamlessly without flashing.
      this.lastKnownStateJson = nextStateJson;
      this.startSeamlessSwap(nextState ?? {});
    }
  }

  private startSeamlessSwap(nextInitialState: Record<string, unknown>) {
    if (!this.widget) return;
    this.clearSwapTimeout();

    if (!this.isLoaded || !this.activeSlot) {
      this.runtimeError = null;
      this.stagingSlot = null;
      this.isLoaded = false;
      this.suppressFade = false;
      this.activeSlot = this.createSlot(this.widget.id, nextInitialState);
      this.pruneIframeRefs();
      return;
    }

    const slot = this.createSlot(this.widget.id, nextInitialState);
    this.stagingSlot = slot;
    this.pruneIframeRefs();

    this.swapTimeoutId = setTimeout(() => {
      this.swapTimeoutId = null;
      if (this.stagingSlot?.channelId === slot.channelId) {
        this.commitStagingSlot(slot, undefined, null);
      }
    }, SWAP_TIMEOUT_MS);
  }

  private commitStagingSlot(slot: WidgetFrameSlot, measuredHeight?: number, errorMessage?: string | null) {
    this.clearSwapTimeout();
    this.activeSlot = slot;
    this.stagingSlot = null;
    this.isLoaded = true;
    this.suppressFade = true;
    this.runtimeError = errorMessage ?? null;
    if (typeof measuredHeight === 'number' && measuredHeight > 0) {
      const clamped = clampWidgetHeight(measuredHeight, this.frameHeight);
      if (Math.abs(clamped - this.frameHeight) >= 1) {
        this.frameHeight = clamped;
      }
    }
    if (this.resetSpinTimerId === null) {
      this.isResetting = false;
    }
    this.pruneIframeRefs();
  }

  private postThemeToSlot(slot: WidgetFrameSlot | null, theme: EffectiveTheme) {
    if (!slot) return;
    const iframe = this.iframeRefs.get(slot.channelId);
    if (!iframe?.contentWindow) return;
    try {
      iframe.contentWindow.postMessage(
        {
          type: 'lm:widget-theme',
          channelId: slot.channelId,
          theme,
          cssVars: collectWidgetThemeCssVars(theme),
        },
        '*',
      );
    } catch {
      // Ignore postMessage failure if iframe is not ready
    }
  }

  private postThemeToAllIframes(theme: EffectiveTheme) {
    this.postThemeToSlot(this.activeSlot, theme);
    this.postThemeToSlot(this.stagingSlot, theme);
  }

  private postInitToSlot(slot: WidgetFrameSlot) {
    if (!this.widget) return;
    const iframe = this.iframeRefs.get(slot.channelId);
    if (!iframe?.contentWindow) return;
    const theme = this.activeTheme;
    try {
      iframe.contentWindow.postMessage(
        {
          type: 'lm:widget-init',
          channelId: slot.channelId,
          html: this.widget.html,
          css: this.widget.css ?? '',
          js: this.widget.js ?? '',
          theme,
          cssVars: collectWidgetThemeCssVars(theme),
          initialState: slot.initialState,
          fullscreen: false,
        },
        '*',
      );
    } catch {
      // Ignore postMessage failure
    }
  }

  private flushActiveIframeState() {
    if (!this.activeSlot || this.stagingSlot) return;
    const iframe = this.iframeRefs.get(this.activeSlot.channelId);
    if (!iframe?.contentWindow) return;
    try {
      iframe.contentWindow.postMessage(
        {
          type: 'lm:widget-flush',
          channelId: this.activeSlot.channelId,
        },
        '*',
      );
    } catch {
      // Ignore
    }
  }

  private handleWindowMessage = (event: MessageEvent) => {
    const data = event.data;
    if (!data || typeof data !== 'object' || typeof data.channelId !== 'string') return;

    const isStagingMsg = Boolean(this.stagingSlot && data.channelId === this.stagingSlot.channelId);
    const isActiveMsg = Boolean(this.activeSlot && data.channelId === this.activeSlot.channelId);
    if (!isStagingMsg && !isActiveMsg) return;

    const targetSlot = isStagingMsg ? this.stagingSlot! : this.activeSlot!;
    const targetIframe = this.iframeRefs.get(targetSlot.channelId);
    if (!targetIframe?.contentWindow || event.source !== targetIframe.contentWindow) return;

    if (data.type === 'lm:widget-ready') {
      this.postInitToSlot(targetSlot);
      return;
    }

    if (data.type === 'lm:widget-mounted') {
      const firstError =
        Array.isArray(data.errors) && data.errors.length > 0 && typeof data.errors[0] === 'string'
          ? data.errors[0]
          : null;

      if (isStagingMsg) {
        this.commitStagingSlot(targetSlot, data.height, firstError);
        return;
      }

      this.isLoaded = true;
      if (typeof data.height === 'number' && data.height > 0) {
        const clamped = clampWidgetHeight(data.height, this.frameHeight);
        if (Math.abs(clamped - this.frameHeight) >= 1) {
          this.frameHeight = clamped;
        }
      }
      if (firstError) {
        this.runtimeError = firstError;
      }
      if (this.resetSpinTimerId === null) {
        this.isResetting = false;
      }
      return;
    }

    if (data.type === 'lm:widget-resize') {
      if (isStagingMsg || this.stagingSlot) return;
      if (typeof data.height === 'number' && data.height > 0) {
        const clamped = clampWidgetHeight(data.height, this.frameHeight);
        if (Math.abs(clamped - this.frameHeight) >= 1) {
          this.frameHeight = clamped;
        }
      }
      return;
    }

    if (data.type === 'lm:widget-state') {
      if (isStagingMsg || this.stagingSlot) return;
      const cleanState = sanitizeWidgetState(data.state);
      if (cleanState && this.widget) {
        this.lastKnownStateJson = serializeStateSnapshot(cleanState);
        this.widgetStateChange.emit({ widgetId: this.widget.id, state: cleanState });
      }
      return;
    }

    if (data.type === 'lm:widget-error') {
      const message = typeof data.message === 'string' && data.message.trim() ? data.message.trim() : 'Widget runtime error';
      if (isStagingMsg) {
        this.commitStagingSlot(targetSlot, undefined, message);
        return;
      }
      if (!this.stagingSlot) {
        this.runtimeError = message;
        this.isLoaded = true;
      }
    }
  };

  private handleReset = () => {
    if (!this.widget || this.isResetting) return;
    const resetState = sanitizeWidgetState(this.widget.initialState);
    this.lastKnownStateJson = serializeStateSnapshot(resetState);
    this.triggerResetSpin();
    this.widgetStateChange.emit({ widgetId: this.widget.id, state: resetState });
    this.startSeamlessSwap(resetState ?? {});
  };

  private handleViewSource = () => {
    if (!this.widget) return;
    this.viewWidgetSourceRequested.emit({ widgetId: this.widget.id });
  };

  private handleOpenFullscreen = () => {
    if (!this.widget) return;
    this.flushActiveIframeState();
    this.fullscreenWidgetRequested.emit({ widgetId: this.widget.id });
  };

  render() {
    if (!this.widget) return null;

    const slots: WidgetFrameSlot[] = [];
    if (this.activeSlot) slots.push(this.activeSlot);
    if (this.stagingSlot) slots.push(this.stagingSlot);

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
                class={{ 'widget-action-button': true, 'is-resetting': this.isResetting }}
                type="button"
                aria-label="Reset widget"
                disabled={this.isResetting}
                onClick={this.handleReset}
              >
                <sl-icon name="arrow-counterclockwise" class={{ 'reset-icon': true, spinning: this.isResetting }}></sl-icon>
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
          {slots.map(slot => {
            const isStaging = this.stagingSlot?.channelId === slot.channelId;
            return (
              <iframe
                key={slot.channelId}
                ref={el => this.setIframeRef(slot.channelId, el as HTMLIFrameElement | undefined)}
                class={{
                  'widget-iframe': true,
                  'is-loaded': !isStaging && this.isLoaded,
                  'is-staging': isStaging,
                  'no-fade': !isStaging && this.suppressFade,
                }}
                aria-hidden={isStaging ? 'true' : undefined}
                tabIndex={isStaging ? -1 : undefined}
                data-mount-gen={String(slot.mountGen)}
                title={this.widget.title}
                sandbox="allow-scripts"
                src={`${WIDGET_SANDBOX_PATH}?cid=${encodeURIComponent(slot.channelId)}`}
                style={{ height: `${this.frameHeight}px` }}
              ></iframe>
            );
          })}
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
