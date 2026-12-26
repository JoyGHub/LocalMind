export const AT_BOTTOM_REENABLE_THRESHOLD_PX = 48;
export const BOTTOM_CLAMP_TOLERANCE_PX = 4;
export const SCROLL_DELTA_EPSILON_PX = 0.5;
export const POST_ACTIVE_SETTLE_MS = 800;

const EDITABLE_TAGS = new Set(['INPUT', 'TEXTAREA', 'SELECT', 'SL-INPUT', 'SL-TEXTAREA', 'SL-SELECT']);
const UPWARD_SCROLL_KEYS = new Set(['ArrowUp', 'PageUp', 'Home']);

function isScrollableOverflow(overflowY: string): boolean {
  return overflowY === 'auto' || overflowY === 'scroll' || overflowY === 'overlay';
}

function isHtmlElement(target: EventTarget | null | undefined): target is HTMLElement {
  return Boolean(
    target &&
      typeof target === 'object' &&
      'tagName' in target &&
      typeof (target as HTMLElement).tagName === 'string',
  );
}

function isEditableElement(target: EventTarget | null): boolean {
  if (!isHtmlElement(target)) return false;
  if (EDITABLE_TAGS.has(target.tagName.toUpperCase())) return true;
  if (target.isContentEditable) return true;
  const contentEditableAttr = target.getAttribute?.('contenteditable');
  return contentEditableAttr === '' || contentEditableAttr === 'true';
}

function getComposedPath(event: Event): EventTarget[] {
  if (typeof event.composedPath === 'function') {
    return event.composedPath();
  }
  return event.target ? [event.target] : [];
}

function hasInnerScrollableForDelta(event: WheelEvent, container: HTMLElement, deltaY: number): boolean {
  if (typeof getComputedStyle !== 'function') return false;

  for (const target of getComposedPath(event)) {
    if (target === container) break;
    if (!isHtmlElement(target)) continue;
    const overflowY = getComputedStyle(target).overflowY;
    if (!isScrollableOverflow(overflowY)) continue;
    if (target.scrollHeight <= target.clientHeight + 1) continue;
    const canScrollInDirection =
      deltaY < 0
        ? target.scrollTop > 0
        : target.scrollTop + target.clientHeight < target.scrollHeight - 1;
    if (canScrollInDirection) {
      return true;
    }
  }

  return false;
}

export class ChatAutoScrollController {
  private container: HTMLElement | null = null;
  private content: HTMLElement | null = null;
  private autoScrollEnabled = true;
  private isActive = false;
  private isSettling = false;
  private settleTimer: ReturnType<typeof setTimeout> | null = null;
  private lastScrollTop = 0;
  private touchStartY: number | null = null;
  private pendingScrollFrameId: number | null = null;
  private resizeObserver: ResizeObserver | null = null;

  isAutoScrollEnabled(): boolean {
    return this.autoScrollEnabled;
  }

  attach(container: HTMLElement | null, content: HTMLElement | null = null): void {
    if (container === this.container && content === this.content) {
      return;
    }

    this.detach();
    this.container = container;
    this.content = content;
    if (!container) return;

    this.lastScrollTop = container.scrollTop;
    container.addEventListener('scroll', this.handleScroll, { passive: true });
    container.addEventListener('wheel', this.handleWheel, { passive: true });
    container.addEventListener('touchstart', this.handleTouchStart, { passive: true });
    container.addEventListener('touchmove', this.handleTouchMove, { passive: true });
    container.addEventListener('touchend', this.handleTouchEnd, { passive: true });
    container.addEventListener('touchcancel', this.handleTouchEnd, { passive: true });
    container.addEventListener('pointerdown', this.handlePointerDown, { passive: true });

    if (typeof window !== 'undefined') {
      window.addEventListener('keydown', this.handleKeyDown, { passive: true });
    }

    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(this.handleResize);
      this.resizeObserver.observe(container);
      if (content && content !== container) {
        this.resizeObserver.observe(content);
      }
    }

    if (this.shouldAutoFollow()) {
      this.scheduleScrollToBottom();
    }
  }

  detach(): void {
    this.cancelPendingScrollFrame();
    this.clearSettleWindow();
    this.touchStartY = null;

    if (this.resizeObserver) {
      this.resizeObserver.disconnect();
      this.resizeObserver = null;
    }

    if (this.container) {
      this.container.removeEventListener('scroll', this.handleScroll);
      this.container.removeEventListener('wheel', this.handleWheel);
      this.container.removeEventListener('touchstart', this.handleTouchStart);
      this.container.removeEventListener('touchmove', this.handleTouchMove);
      this.container.removeEventListener('touchend', this.handleTouchEnd);
      this.container.removeEventListener('touchcancel', this.handleTouchEnd);
      this.container.removeEventListener('pointerdown', this.handlePointerDown);
    }

    if (typeof window !== 'undefined') {
      window.removeEventListener('keydown', this.handleKeyDown);
    }

    this.container = null;
    this.content = null;
  }

  destroy(): void {
    this.detach();
    this.isActive = false;
  }

  setActive(active: boolean): void {
    if (active === this.isActive) return;

    const wasActive = this.isActive;
    this.isActive = active;

    if (active) {
      this.clearSettleWindow();
      if (this.autoScrollEnabled) {
        this.scheduleScrollToBottom();
      }
      return;
    }

    if (wasActive && this.autoScrollEnabled) {
      this.scheduleScrollToBottom();
      this.startSettleWindow();
    }
  }

  enableAutoScroll(options?: { scrollImmediately?: boolean }): void {
    this.autoScrollEnabled = true;
    if (options?.scrollImmediately !== false) {
      this.scheduleScrollToBottom();
    }
  }

  pauseAutoScroll(): void {
    this.autoScrollEnabled = false;
    this.clearSettleWindow();
    this.cancelPendingScrollFrame();
  }

  resetForConversationChange(): void {
    this.autoScrollEnabled = true;
    this.clearSettleWindow();
    this.cancelPendingScrollFrame();
    this.touchStartY = null;
    if (this.container) {
      this.lastScrollTop = this.container.scrollTop;
    }
  }

  scrollToBottom(options?: { force?: boolean }): void {
    if (options?.force) {
      this.autoScrollEnabled = true;
    }
    if (!this.autoScrollEnabled) return;
    this.scheduleScrollToBottom();
  }

  handleWheelIntent(deltaY: number): void {
    const container = this.container;
    if (!container || deltaY === 0) return;

    this.clearSettleWindow();

    if (deltaY < 0) {
      if (this.canScrollUp(container)) {
        this.autoScrollEnabled = false;
        this.cancelPendingScrollFrame();
      }
      return;
    }

    if (!this.autoScrollEnabled && this.getDistanceFromBottom(container) <= AT_BOTTOM_REENABLE_THRESHOLD_PX) {
      this.autoScrollEnabled = true;
      if (this.isActive) {
        this.scheduleScrollToBottom();
      }
    }
  }

  private getMaxScrollTop(container: HTMLElement): number {
    return Math.max(0, container.scrollHeight - container.clientHeight);
  }

  private getDistanceFromBottom(container: HTMLElement): number {
    return Math.max(0, this.getMaxScrollTop(container) - container.scrollTop);
  }

  private canScrollUp(container: HTMLElement): boolean {
    return this.getMaxScrollTop(container) > 1 && container.scrollTop > 1;
  }

  private shouldAutoFollow(): boolean {
    return this.autoScrollEnabled && (this.isActive || this.isSettling);
  }

  private startSettleWindow(): void {
    this.clearSettleWindow();
    this.isSettling = true;
    this.settleTimer = setTimeout(() => {
      this.isSettling = false;
      this.settleTimer = null;
    }, POST_ACTIVE_SETTLE_MS);
  }

  private clearSettleWindow(): void {
    this.isSettling = false;
    if (this.settleTimer !== null) {
      clearTimeout(this.settleTimer);
      this.settleTimer = null;
    }
  }

  private cancelPendingScrollFrame(): void {
    if (this.pendingScrollFrameId !== null) {
      if (typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(this.pendingScrollFrameId);
      }
      this.pendingScrollFrameId = null;
    }
  }

  private scheduleScrollToBottom(): void {
    if (!this.container || !this.autoScrollEnabled) return;
    if (this.pendingScrollFrameId !== null) return;

    if (typeof requestAnimationFrame !== 'function') {
      this.scrollToBottomNow();
      return;
    }

    this.pendingScrollFrameId = requestAnimationFrame(() => {
      this.pendingScrollFrameId = null;
      this.scrollToBottomNow();
    });
  }

  private scrollToBottomNow(): void {
    const container = this.container;
    if (!container || !this.autoScrollEnabled) return;

    const maxScrollTop = this.getMaxScrollTop(container);
    if (Math.abs(container.scrollTop - maxScrollTop) > SCROLL_DELTA_EPSILON_PX) {
      container.scrollTop = maxScrollTop;
    }
    this.lastScrollTop = container.scrollTop;
  }

  private handleResize = (): void => {
    const container = this.container;
    if (!container) return;

    if (this.shouldAutoFollow()) {
      this.scrollToBottomNow();
    } else {
      this.lastScrollTop = container.scrollTop;
    }
  };

  private handleScroll = (): void => {
    const container = this.container;
    if (!container) return;

    const currentScrollTop = container.scrollTop;
    const scrollDelta = currentScrollTop - this.lastScrollTop;
    const distanceFromBottom = this.getDistanceFromBottom(container);

    if (Math.abs(scrollDelta) < SCROLL_DELTA_EPSILON_PX) {
      if (!this.autoScrollEnabled && scrollDelta > 0 && distanceFromBottom <= 1) {
        this.lastScrollTop = currentScrollTop;
        this.autoScrollEnabled = true;
        if (this.isActive) {
          this.scheduleScrollToBottom();
        }
      }
      return;
    }

    this.lastScrollTop = currentScrollTop;

    if (scrollDelta < 0 && distanceFromBottom > BOTTOM_CLAMP_TOLERANCE_PX) {
      this.autoScrollEnabled = false;
      this.clearSettleWindow();
      this.cancelPendingScrollFrame();
    } else if (
      !this.autoScrollEnabled &&
      scrollDelta > 0 &&
      distanceFromBottom <= AT_BOTTOM_REENABLE_THRESHOLD_PX
    ) {
      this.autoScrollEnabled = true;
      if (this.isActive) {
        this.scheduleScrollToBottom();
      }
    }
  };

  private handleWheel = (event: WheelEvent): void => {
    const container = this.container;
    if (!container || event.deltaY === 0) return;

    if (event.deltaY > 0 && hasInnerScrollableForDelta(event, container, event.deltaY)) {
      return;
    }

    this.handleWheelIntent(event.deltaY);
  };

  private handleTouchStart = (event: TouchEvent): void => {
    this.clearSettleWindow();
    if (event.touches.length === 1) {
      this.touchStartY = event.touches[0].clientY;
    } else {
      this.touchStartY = null;
    }
  };

  private handleTouchMove = (event: TouchEvent): void => {
    const container = this.container;
    if (!container || this.touchStartY === null || event.touches.length !== 1) return;

    const currentY = event.touches[0].clientY;
    const fingerDeltaY = currentY - this.touchStartY;
    this.touchStartY = currentY;

    // Dragging finger downward scrolls content upward toward older messages.
    if (fingerDeltaY > 2 && this.canScrollUp(container)) {
      this.autoScrollEnabled = false;
      this.clearSettleWindow();
      this.cancelPendingScrollFrame();
    } else if (
      fingerDeltaY < -2 &&
      !this.autoScrollEnabled &&
      this.getDistanceFromBottom(container) <= AT_BOTTOM_REENABLE_THRESHOLD_PX
    ) {
      this.autoScrollEnabled = true;
      if (this.isActive) {
        this.scheduleScrollToBottom();
      }
    }
  };

  private handleTouchEnd = (): void => {
    this.touchStartY = null;
  };

  private handlePointerDown = (): void => {
    this.clearSettleWindow();
  };

  private handleKeyDown = (event: KeyboardEvent): void => {
    const container = this.container;
    if (!container || event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) {
      return;
    }

    const path = getComposedPath(event);
    if (path.some(isEditableElement)) {
      return;
    }

    const deepestTarget = path[0] ?? event.target;
    const isDocumentBodyOrRoot =
      typeof document !== 'undefined' &&
      (deepestTarget === document.body || deepestTarget === document.documentElement);
    const isRelevantTarget = path.includes(container) || isDocumentBodyOrRoot;
    if (!isRelevantTarget) {
      return;
    }

    const isUpwardKey = UPWARD_SCROLL_KEYS.has(event.key) || (event.key === ' ' && event.shiftKey);
    if (isUpwardKey) {
      this.clearSettleWindow();
      if (this.canScrollUp(container)) {
        this.autoScrollEnabled = false;
        this.cancelPendingScrollFrame();
      }
      return;
    }

    if (event.key === 'End') {
      this.clearSettleWindow();
      if (!this.autoScrollEnabled && this.getMaxScrollTop(container) > 1) {
        this.autoScrollEnabled = true;
        if (this.isActive) {
          this.scheduleScrollToBottom();
        }
      }
    }
  };
}
