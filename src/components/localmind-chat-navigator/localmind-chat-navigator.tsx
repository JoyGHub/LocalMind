import { Component, Element, Event, EventEmitter, h, Prop, State, Watch } from '@stencil/core';
import { ChatTurn, formatTurnTimestamp } from '../../utils/chat-turns';

export interface TurnSelectDetail {
  turnId: string;
  messageId: string;
  index: number;
}

@Component({
  tag: 'localmind-chat-navigator',
  styleUrl: 'localmind-chat-navigator.css',
  shadow: true,
})
export class LocalmindChatNavigator {
  @Element() el!: HTMLElement;

  @Prop() turns: ChatTurn[] = [];
  @Prop() activeTurnId: string | null = null;
  @Prop() conversationKey: string = '';

  @Event({ bubbles: true, composed: true }) turnSelectEvent!: EventEmitter<TurnSelectDetail>;

  @State() hoveredIndex: number | null = null;
  @State() focusedIndex: number | null = null;
  @State() popoverTopPx: number | null = null;
  @State() canScrollTop: boolean = false;
  @State() canScrollBottom: boolean = false;

  private railEl: HTMLElement | null = null;
  private popoverEl: HTMLElement | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private lastInteractionWasPointer = false;
  private pendingPositionFrameId: number | null = null;
  private shouldCenterActiveDot = false;

  @Watch('conversationKey')
  handleConversationKeyChange() {
    this.hoveredIndex = null;
    this.focusedIndex = null;
    this.popoverTopPx = null;
    this.shouldCenterActiveDot = true;
  }

  @Watch('turns')
  handleTurnsChange(nextTurns: ChatTurn[]) {
    const count = nextTurns?.length ?? 0;
    if (count < 2) {
      this.hoveredIndex = null;
      this.focusedIndex = null;
      this.popoverTopPx = null;
      return;
    }
    if (this.hoveredIndex !== null && this.hoveredIndex >= count) {
      this.hoveredIndex = null;
    }
    if (this.focusedIndex !== null && this.focusedIndex >= count) {
      this.focusedIndex = null;
    }
  }

  @Watch('activeTurnId')
  handleActiveTurnIdChange() {
    this.shouldCenterActiveDot = true;
  }

  componentDidLoad() {
    this.attachResizeObserver();
    this.updateRailOverflowState();
    this.scrollActiveDotIntoView();
  }

  componentDidRender() {
    this.attachResizeObserver();
    this.updateRailOverflowState();

    if (this.shouldCenterActiveDot) {
      this.shouldCenterActiveDot = false;
      this.scrollActiveDotIntoView();
    }

    if (this.getPreviewIndex() !== null) {
      this.schedulePopoverPositionUpdate();
    }
  }

  disconnectedCallback() {
    if (this.pendingPositionFrameId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(this.pendingPositionFrameId);
      this.pendingPositionFrameId = null;
    }
    if (this.resizeObserver) {
      this.resizeObserver.disconnect();
      this.resizeObserver = null;
    }
    this.railEl = null;
    this.popoverEl = null;
  }

  private attachResizeObserver() {
    if (typeof ResizeObserver === 'undefined') return;
    if (!this.railEl) {
      if (this.resizeObserver) {
        this.resizeObserver.disconnect();
        this.resizeObserver = null;
      }
      return;
    }
    if (this.resizeObserver) return;

    this.resizeObserver = new ResizeObserver(() => {
      this.updateRailOverflowState();
      if (this.getPreviewIndex() !== null) {
        this.updatePopoverPosition();
      }
    });
    this.resizeObserver.observe(this.el);
    this.resizeObserver.observe(this.railEl);
  }

  private getPreviewIndex(): number | null {
    return this.hoveredIndex !== null ? this.hoveredIndex : this.focusedIndex;
  }

  private updateRailOverflowState() {
    const rail = this.railEl;
    if (!rail) {
      if (this.canScrollTop) this.canScrollTop = false;
      if (this.canScrollBottom) this.canScrollBottom = false;
      return;
    }

    const maxScrollTop = Math.max(0, rail.scrollHeight - rail.clientHeight);
    const nextCanTop = maxScrollTop > 2 && rail.scrollTop > 2;
    const nextCanBottom = maxScrollTop > 2 && rail.scrollTop < maxScrollTop - 2;

    if (nextCanTop !== this.canScrollTop) {
      this.canScrollTop = nextCanTop;
    }
    if (nextCanBottom !== this.canScrollBottom) {
      this.canScrollBottom = nextCanBottom;
    }
  }

  private scrollActiveDotIntoView() {
    const rail = this.railEl;
    if (!rail || !this.activeTurnId) return;
    if (rail.scrollHeight <= rail.clientHeight + 2) return;

    const activeIndex = this.turns.findIndex(turn => turn.id === this.activeTurnId);
    if (activeIndex < 0) return;

    const dotEl = rail.querySelector<HTMLElement>(`[data-turn-index="${activeIndex}"]`);
    if (!dotEl) return;

    const dotTop = dotEl.offsetTop;
    const dotBottom = dotTop + dotEl.offsetHeight;
    const viewTop = rail.scrollTop;
    const viewBottom = viewTop + rail.clientHeight;
    const padding = 24;

    if (dotTop < viewTop + padding) {
      rail.scrollTop = Math.max(0, dotTop - padding);
      this.updateRailOverflowState();
    } else if (dotBottom > viewBottom - padding) {
      rail.scrollTop = Math.max(0, dotBottom - rail.clientHeight + padding);
      this.updateRailOverflowState();
    }
  }

  private schedulePopoverPositionUpdate() {
    if (typeof requestAnimationFrame !== 'function') {
      this.updatePopoverPosition();
      return;
    }
    if (this.pendingPositionFrameId !== null) {
      cancelAnimationFrame(this.pendingPositionFrameId);
    }
    this.pendingPositionFrameId = requestAnimationFrame(() => {
      this.pendingPositionFrameId = null;
      this.updatePopoverPosition();
    });
  }

  private updatePopoverPosition() {
    const previewIndex = this.getPreviewIndex();
    if (previewIndex === null || !this.railEl) {
      if (this.popoverTopPx !== null) {
        this.popoverTopPx = null;
      }
      return;
    }

    const dotEl = this.railEl.querySelector<HTMLElement>(`[data-turn-index="${previewIndex}"]`);
    if (!dotEl) return;

    const hostRect = this.el.getBoundingClientRect();
    const dotRect = dotEl.getBoundingClientRect();
    if (hostRect.height <= 0 || dotRect.height <= 0) {
      if (this.popoverTopPx !== null) {
        this.popoverTopPx = null;
      }
      return;
    }

    const rawCenterY = dotRect.top + dotRect.height / 2 - hostRect.top;
    const popoverHeight = this.popoverEl?.offsetHeight || 136;
    const halfHeight = Math.max(52, popoverHeight / 2);
    const minCenterY = Math.min(hostRect.height / 2, halfHeight + 16);
    const maxCenterY = Math.max(minCenterY, hostRect.height - halfHeight - 24);
    const clampedCenterY = Math.round(Math.max(minCenterY, Math.min(maxCenterY, rawCenterY)));

    if (clampedCenterY !== this.popoverTopPx) {
      this.popoverTopPx = clampedCenterY;
    }
  }

  private handleRailMouseLeave = () => {
    this.hoveredIndex = null;
    if (this.focusedIndex !== null) {
      this.updatePopoverPosition();
    }
  };

  private handleRailScroll = () => {
    this.updateRailOverflowState();
    if (this.getPreviewIndex() !== null) {
      this.updatePopoverPosition();
    }
  };

  private handleDotMouseEnter(index: number) {
    this.hoveredIndex = index;
    this.updatePopoverPosition();
  }

  private handleDotPointerDown = () => {
    this.lastInteractionWasPointer = true;
  };

  private handleDotFocus(index: number, event: FocusEvent) {
    const target = event.currentTarget as HTMLElement | null;
    let isKeyboardFocus = !this.lastInteractionWasPointer;
    if (target && typeof target.matches === 'function') {
      try {
        if (target.matches(':focus-visible')) {
          isKeyboardFocus = true;
        }
      } catch {
        // Ignore selectors unsupported in test environments
      }
    }

    if (isKeyboardFocus) {
      this.focusedIndex = index;
      this.updatePopoverPosition();
    }
  }

  private handleDotBlur(index: number) {
    if (this.focusedIndex === index) {
      this.focusedIndex = null;
    }
  }

  private handleDotClick(turn: ChatTurn) {
    this.turnSelectEvent.emit({
      turnId: turn.id,
      messageId: turn.targetMessageId,
      index: turn.index,
    });
  }

  private handleDotKeyDown(index: number, event: KeyboardEvent) {
    this.lastInteractionWasPointer = false;
    const count = this.turns.length;
    if (count === 0) return;

    let nextIndex: number | null = null;
    if (event.key === 'ArrowDown') {
      nextIndex = Math.min(count - 1, index + 1);
    } else if (event.key === 'ArrowUp') {
      nextIndex = Math.max(0, index - 1);
    } else if (event.key === 'Home') {
      nextIndex = 0;
    } else if (event.key === 'End') {
      nextIndex = count - 1;
    } else if (event.key === 'Escape') {
      event.preventDefault();
      this.hoveredIndex = null;
      this.focusedIndex = null;
      (event.currentTarget as HTMLElement | null)?.blur?.();
      return;
    }

    if (nextIndex !== null) {
      event.preventDefault();
      this.focusedIndex = nextIndex;
      const nextBtn = this.railEl?.querySelector<HTMLButtonElement>(`[data-turn-index="${nextIndex}"]`);
      nextBtn?.focus();
    }
  }

  render() {
    if (!this.turns || this.turns.length < 2) {
      return null;
    }

    const total = this.turns.length;
    const resolvedActiveId = this.activeTurnId ?? this.turns[total - 1].id;
    const previewIndex = this.getPreviewIndex();
    const previewTurn = previewIndex !== null ? this.turns[previewIndex] : null;
    const formattedTime = previewTurn ? formatTurnTimestamp(previewTurn.timestamp) : '';

    return (
      <div class="navigator-root">
        {previewTurn && (
          <div
            ref={el => (this.popoverEl = el ?? null)}
            class="turn-preview"
            role="tooltip"
            style={this.popoverTopPx !== null ? { top: `${this.popoverTopPx}px` } : undefined}
          >
            <div class="turn-preview-prompt">{previewTurn.promptPreview}</div>
            {previewTurn.responsePreview && (
              <div
                class={{
                  'turn-preview-response': true,
                  'placeholder': previewTurn.responseIsPlaceholder,
                }}
              >
                {previewTurn.responsePreview}
              </div>
            )}
            <div class="turn-preview-footer">
              <span class="turn-preview-counter">
                {previewTurn.index + 1} of {total}
              </span>
              {formattedTime && <span class="turn-preview-time">{formattedTime}</span>}
            </div>
          </div>
        )}

        <nav
          ref={el => (this.railEl = el ?? null)}
          class={{
            'dot-rail': true,
            'fade-top': this.canScrollTop,
            'fade-bottom': this.canScrollBottom,
          }}
          aria-label="Conversation turns"
          onMouseLeave={this.handleRailMouseLeave}
          onScroll={this.handleRailScroll}
        >
          {this.turns.map(turn => {
            const isActive = turn.id === resolvedActiveId;
            const isPreviewed = previewIndex === turn.index;
            return (
              <button
                key={turn.id}
                type="button"
                data-turn-index={turn.index}
                data-turn-id={turn.id}
                class={{
                  'turn-dot': true,
                  'active': isActive,
                  'previewed': isPreviewed,
                }}
                aria-label={`Turn ${turn.index + 1} of ${total}: ${turn.promptPreview}`}
                aria-current={isActive ? 'true' : undefined}
                onMouseEnter={() => this.handleDotMouseEnter(turn.index)}
                onPointerDown={this.handleDotPointerDown}
                onFocus={event => this.handleDotFocus(turn.index, event)}
                onBlur={() => this.handleDotBlur(turn.index)}
                onClick={() => this.handleDotClick(turn)}
                onKeyDown={event => this.handleDotKeyDown(turn.index, event)}
              >
                <span class="turn-dot-circle" aria-hidden="true"></span>
              </button>
            );
          })}
        </nav>
      </div>
    );
  }
}
