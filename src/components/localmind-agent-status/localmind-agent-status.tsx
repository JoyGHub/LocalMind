import { Component, h, Prop, State } from '@stencil/core';
import { StatusPart } from '../../utils/tool-status';

interface StatusSnapshot {
  key: string;
  label: StatusPart[];
  shimmer: boolean;
}

const MIN_DWELL_MS = 450;
const EXIT_FALLBACK_MS = 160;

function renderStatusParts(parts: StatusPart[]) {
  return parts.map(part => (part.emphasis ? <strong>{part.text}</strong> : part.text));
}

function toPlainText(parts: StatusPart[]): string {
  return parts.map(part => part.text).join('');
}

@Component({
  tag: 'localmind-agent-status',
  styleUrl: 'localmind-agent-status.css',
  shadow: true,
})
export class LocalMindAgentStatus {
  @Prop() label: StatusPart[] = [];
  @Prop() labelKey: string = '';
  @Prop() shimmer: boolean = true;

  @State() current: StatusSnapshot | null = null;
  @State() outgoing: StatusSnapshot | null = null;
  @State() isEntering: boolean = false;
  @State() swapSeq: number = 0;

  private displayedAt = 0;
  private dwellTimer: ReturnType<typeof setTimeout> | null = null;
  private exitTimer: ReturnType<typeof setTimeout> | null = null;
  private queued: StatusSnapshot | null = null;
  private isDisconnected = false;

  componentWillLoad() {
    this.isDisconnected = false;
    this.current = {
      key: this.labelKey,
      label: this.label ?? [],
      shimmer: this.shimmer,
    };
    this.isEntering = false;
    this.displayedAt = Date.now();
  }

  componentWillUpdate() {
    const next: StatusSnapshot = {
      key: this.labelKey,
      label: this.label ?? [],
      shimmer: this.shimmer,
    };

    if (!this.current || toPlainText(this.current.label) === '') {
      if (this.dwellTimer !== null) {
        clearTimeout(this.dwellTimer);
        this.dwellTimer = null;
      }
      this.queued = null;
      this.current = next;
      this.isEntering = false;
      this.displayedAt = Date.now();
      return;
    }

    if (next.key === this.current.key) {
      if (this.dwellTimer !== null) {
        clearTimeout(this.dwellTimer);
        this.dwellTimer = null;
      }
      this.queued = null;
      this.current = next;
      return;
    }

    const isTerminalTransition =
      next.key === 'done' ||
      next.key.startsWith('done:') ||
      (this.current.shimmer && !next.shimmer);
    if (isTerminalTransition) {
      if (this.dwellTimer !== null) {
        clearTimeout(this.dwellTimer);
        this.dwellTimer = null;
      }
      this.queued = null;
      this.applySwap(next);
      return;
    }

    if (this.queued && this.queued.key === next.key) {
      this.queued = next;
      return;
    }

    const elapsed = Date.now() - this.displayedAt;
    if (elapsed >= MIN_DWELL_MS) {
      if (this.dwellTimer !== null) {
        clearTimeout(this.dwellTimer);
        this.dwellTimer = null;
      }
      this.queued = null;
      this.applySwap(next);
      return;
    }

    this.queued = next;
    if (this.dwellTimer === null) {
      this.dwellTimer = setTimeout(() => {
        this.dwellTimer = null;
        if (this.isDisconnected || !this.queued) return;
        const pending = this.queued;
        this.queued = null;
        this.applySwap(pending);
      }, MIN_DWELL_MS - elapsed);
    }
  }

  disconnectedCallback() {
    this.isDisconnected = true;
    if (this.dwellTimer !== null) {
      clearTimeout(this.dwellTimer);
      this.dwellTimer = null;
    }
    if (this.exitTimer !== null) {
      clearTimeout(this.exitTimer);
      this.exitTimer = null;
    }
    this.queued = null;
  }

  private applySwap(next: StatusSnapshot) {
    if (this.isDisconnected) return;
    if (this.exitTimer !== null) {
      clearTimeout(this.exitTimer);
      this.exitTimer = null;
    }
    this.outgoing = this.current;
    this.current = next;
    this.swapSeq++;
    this.isEntering = true;
    this.displayedAt = Date.now();
    this.exitTimer = setTimeout(() => {
      this.exitTimer = null;
      if (this.isDisconnected) return;
      this.outgoing = null;
    }, EXIT_FALLBACK_MS);
  }

  private handleExitAnimationEnd = (event: AnimationEvent) => {
    if (event.animationName && event.animationName !== 'ticker-out') return;
    if (this.exitTimer !== null) {
      clearTimeout(this.exitTimer);
      this.exitTimer = null;
    }
    this.outgoing = null;
  };

  render() {
    const active = this.current ?? {
      key: this.labelKey,
      label: this.label ?? [],
      shimmer: this.shimmer,
    };
    const plainText = toPlainText(active.label);

    return (
      <span class="status-root" role="status" aria-live="polite" aria-atomic="true">
        <span class="sr-only">{plainText}</span>
        <span class="ticker" aria-hidden="true">
          {this.outgoing && (
            <span
              key={`out-${this.swapSeq}`}
              class={{
                layer: true,
                exit: true,
                shimmer: this.outgoing.shimmer,
              }}
              onAnimationEnd={this.handleExitAnimationEnd}
            >
              {renderStatusParts(this.outgoing.label)}
            </span>
          )}
          <span
            key={`in-${this.swapSeq}`}
            class={{
              layer: true,
              current: true,
              enter: this.isEntering,
              shimmer: active.shimmer,
            }}
          >
            {renderStatusParts(active.label)}
          </span>
        </span>
      </span>
    );
  }
}
