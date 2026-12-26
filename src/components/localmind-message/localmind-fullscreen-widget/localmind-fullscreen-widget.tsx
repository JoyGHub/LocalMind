import { Component, Event, EventEmitter, h, Listen, Prop, State, Watch } from '@stencil/core';
import type { WidgetAttachment } from '../../../types/interfaces';
import { getActiveEffectiveTheme, themeService, type EffectiveTheme } from '../../../services/theme.service';
import { WIDGET_SANDBOX_PATH } from '../../../services/widget-validator.service';
import { createWidgetId, sanitizeWidgetState } from '../../../utils/conversation-widgets';
import { collectWidgetThemeCssVars } from '../../../utils/widget-theme';

interface FullscreenFrameSlot {
  channelId: string;
  mountGen: number;
  initialState: Record<string, unknown>;
}

const SWAP_TIMEOUT_MS = 3500;
const RESET_SPIN_MIN_MS = 420;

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
  @State() suppressFade = false;
  @State() isResetting = false;
  @State() runtimeError: string | null = null;
  @State() activeSlot: FullscreenFrameSlot | null = null;
  @State() stagingSlot: FullscreenFrameSlot | null = null;

  private iframeRefs = new Map<string, HTMLIFrameElement>();
  private instanceToken = createWidgetId('fs');
  private nextMountGen = 0;
  private unsubscribeTheme?: () => void;
  private swapTimeoutId: ReturnType<typeof setTimeout> | null = null;
  private resetSpinTimerId: ReturnType<typeof setTimeout> | null = null;
  private isBackdropMouseDown = false;

  private createSlot(widgetId: string, initialState: Record<string, unknown>): FullscreenFrameSlot {
    const mountGen = this.nextMountGen++;
    return {
      channelId: `fullscreen-${widgetId || 'widget'}-${mountGen}-${this.instanceToken}`,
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
      this.runtimeError = this.widget.loadError ?? null;
      this.activeSlot = this.createSlot(this.widget.id, this.widget.state ?? this.widget.initialState ?? {});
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
    if (!prev || !this.activeSlot || next.id !== prev.id) {
      this.clearSwapTimeout();
      this.clearResetSpinTimer();
      this.isResetting = false;
      this.runtimeError = next.loadError ?? null;
      this.isLoaded = false;
      this.suppressFade = false;
      this.stagingSlot = null;
      this.activeSlot = this.createSlot(next.id, next.state ?? next.initialState ?? {});
      this.pruneIframeRefs();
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
        this.commitStagingSlot(slot, null);
      }
    }, SWAP_TIMEOUT_MS);
  }

  private commitStagingSlot(slot: FullscreenFrameSlot, errorMessage?: string | null) {
    this.clearSwapTimeout();
    this.activeSlot = slot;
    this.stagingSlot = null;
    this.isLoaded = true;
    this.suppressFade = true;
    this.runtimeError = errorMessage ?? null;
    if (this.resetSpinTimerId === null) {
      this.isResetting = false;
    }
    this.pruneIframeRefs();
  }

  private postThemeToSlot(slot: FullscreenFrameSlot | null, theme: EffectiveTheme) {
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
      // Ignore
    }
  }

  private postThemeToAllIframes(theme: EffectiveTheme) {
    this.postThemeToSlot(this.activeSlot, theme);
    this.postThemeToSlot(this.stagingSlot, theme);
  }

  private postInitToSlot(slot: FullscreenFrameSlot) {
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
          fullscreen: true,
        },
        '*',
      );
    } catch {
      // Ignore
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
        this.commitStagingSlot(targetSlot, firstError);
        return;
      }

      this.isLoaded = true;
      if (firstError) {
        this.runtimeError = firstError;
      }
      if (this.resetSpinTimerId === null) {
        this.isResetting = false;
      }
      return;
    }

    if (data.type === 'lm:widget-state') {
      if (isStagingMsg || this.stagingSlot) return;
      const cleanState = sanitizeWidgetState(data.state);
      if (cleanState && this.widget) {
        this.widgetStateChange.emit({ widgetId: this.widget.id, state: cleanState });
      }
      return;
    }

    if (data.type === 'lm:widget-error') {
      const message = typeof data.message === 'string' && data.message.trim() ? data.message.trim() : 'Widget runtime error';
      if (isStagingMsg) {
        this.commitStagingSlot(targetSlot, message);
        return;
      }
      if (!this.stagingSlot) {
        this.runtimeError = message;
        this.isLoaded = true;
      }
    }
  };

  private requestClose = () => {
    this.flushActiveIframeState();
    this.closeFullscreen.emit();
  };

  private handleBackdropMouseDown = (event: MouseEvent) => {
    this.isBackdropMouseDown = event.target === event.currentTarget;
  };

  private handleBackdropMouseUp = (event: MouseEvent) => {
    if (this.isBackdropMouseDown && event.target === event.currentTarget) {
      this.requestClose();
    }
    this.isBackdropMouseDown = false;
  };

  private handleReset = () => {
    if (!this.widget || this.isResetting) return;
    const resetState = sanitizeWidgetState(this.widget.initialState);
    this.triggerResetSpin();
    this.widgetStateChange.emit({ widgetId: this.widget.id, state: resetState });
    this.startSeamlessSwap(resetState ?? {});
  };

  private handleViewSource = () => {
    if (!this.widget) return;
    this.viewWidgetSourceRequested.emit({ widgetId: this.widget.id });
  };

  render() {
    if (!this.widget) return null;

    const slots: FullscreenFrameSlot[] = [];
    if (this.activeSlot) slots.push(this.activeSlot);
    if (this.stagingSlot) slots.push(this.stagingSlot);

    return (
      <div
        class="fullscreen-backdrop modal-backdrop-enter"
        onMouseDown={this.handleBackdropMouseDown}
        onMouseUp={this.handleBackdropMouseUp}
      >
        <div class="fullscreen-shell modal-surface-enter" role="dialog" aria-modal="true" aria-label={this.widget.title}>
          <div class="fullscreen-header">
            <div class="fullscreen-heading">
              <h2 class="fullscreen-title">{this.widget.title}</h2>
              {this.widget.subtitle && <p class="fullscreen-subtitle">{this.widget.subtitle}</p>}
            </div>
            <div class="fullscreen-actions">
              <sl-tooltip content="Reset widget" placement="bottom">
                <button
                  class={{ 'fullscreen-action-button': true, 'is-resetting': this.isResetting }}
                  type="button"
                  aria-label="Reset widget"
                  disabled={this.isResetting}
                  onClick={this.handleReset}
                >
                  <sl-icon name="arrow-counterclockwise" class={{ 'reset-icon': true, spinning: this.isResetting }}></sl-icon>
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
                  class="fullscreen-close-button"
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
            {slots.map(slot => {
              const isStaging = this.stagingSlot?.channelId === slot.channelId;
              return (
                <iframe
                  key={slot.channelId}
                  ref={el => this.setIframeRef(slot.channelId, el as HTMLIFrameElement | undefined)}
                  class={{
                    'fullscreen-iframe': true,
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
                ></iframe>
              );
            })}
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
