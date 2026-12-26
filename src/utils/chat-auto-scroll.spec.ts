import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import {
  AT_BOTTOM_REENABLE_THRESHOLD_PX,
  ChatAutoScrollController,
  POST_ACTIVE_SETTLE_MS,
  SMOOTH_SCROLL_IDLE_TIMEOUT_MS,
  SMOOTH_SCROLL_INITIAL_TIMEOUT_MS,
} from './chat-auto-scroll';

interface FakeScrollContainer extends HTMLElement {
  _scrollHeight: number;
  _clientHeight: number;
  _scrollTop: number;
}

class FakeEventTarget {
  private listeners = new Map<string, Set<EventListener>>();

  addEventListener(type: string, listener: EventListener) {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(listener);
  }

  removeEventListener(type: string, listener: EventListener) {
    this.listeners.get(type)?.delete(listener);
  }

  dispatchEvent(event: Event): boolean {
    const handlers = Array.from(this.listeners.get(event.type) ?? []);
    for (const handler of handlers) {
      handler.call(this, event);
    }
    return !event.defaultPrevented;
  }

  listenerCount(type: string): number {
    return this.listeners.get(type)?.size ?? 0;
  }
}

function createFakeContainer(initial: { scrollHeight: number; clientHeight: number; scrollTop?: number }) {
  const target = new FakeEventTarget();
  const state = {
    scrollHeight: initial.scrollHeight,
    clientHeight: initial.clientHeight,
    scrollTop: initial.scrollTop ?? 0,
  };

  const container = Object.assign(target, {
    tagName: 'DIV',
    isContentEditable: false,
    getAttribute: () => null,
  });

  Object.defineProperties(container, {
    scrollHeight: {
      configurable: true,
      get: () => state.scrollHeight,
      set: (value: number) => {
        state.scrollHeight = value;
      },
    },
    clientHeight: {
      configurable: true,
      get: () => state.clientHeight,
      set: (value: number) => {
        state.clientHeight = value;
      },
    },
    scrollTop: {
      configurable: true,
      get: () => state.scrollTop,
      set: (value: number) => {
        const max = Math.max(0, state.scrollHeight - state.clientHeight);
        state.scrollTop = Math.max(0, Math.min(max, value));
      },
    },
  });

  const content = Object.assign(new FakeEventTarget(), {
    tagName: 'DIV',
    isContentEditable: false,
    getAttribute: () => null,
  });

  return {
    container: container as unknown as FakeScrollContainer & FakeEventTarget,
    content: content as unknown as HTMLElement,
    setScrollHeight(nextHeight: number) {
      state.scrollHeight = nextHeight;
      const max = Math.max(0, state.scrollHeight - state.clientHeight);
      if (state.scrollTop > max) {
        state.scrollTop = max;
      }
    },
    setClientHeight(nextClientHeight: number) {
      state.clientHeight = nextClientHeight;
      const max = Math.max(0, state.scrollHeight - state.clientHeight);
      if (state.scrollTop > max) {
        state.scrollTop = max;
      }
    },
    setRawScrollTop(value: number) {
      state.scrollTop = value;
    },
  };
}

function createFakeEvent(type: string, props: Record<string, unknown> = {}): Event {
  return {
    type,
    defaultPrevented: false,
    composedPath: () => (props.composedPath as EventTarget[] | undefined) ?? (props.target ? [props.target as EventTarget] : []),
    ...props,
  } as unknown as Event;
}

describe('ChatAutoScrollController', () => {
  let resizeCallbacks: Array<() => void>;
  let observedTargets: Element[];
  let rafQueue: Array<{ id: number; cb: FrameRequestCallback }>;
  let nextRafId: number;
  let originalResizeObserver: typeof globalThis.ResizeObserver;
  let originalRaf: typeof globalThis.requestAnimationFrame;
  let originalCancelRaf: typeof globalThis.cancelAnimationFrame;
  let originalGetComputedStyle: typeof globalThis.getComputedStyle;
  let originalWindow: typeof globalThis.window;
  let originalDocument: typeof globalThis.document;
  let fakeWindow: FakeEventTarget;
  let fakeBody: Record<string, unknown>;

  const flushAnimationFrames = () => {
    const queued = [...rafQueue];
    rafQueue = [];
    for (const item of queued) {
      item.cb(performance.now());
    }
  };

  const triggerResize = () => {
    for (const cb of [...resizeCallbacks]) {
      cb();
    }
  };

  beforeEach(() => {
    resizeCallbacks = [];
    observedTargets = [];
    rafQueue = [];
    nextRafId = 1;

    originalResizeObserver = globalThis.ResizeObserver;
    originalRaf = globalThis.requestAnimationFrame;
    originalCancelRaf = globalThis.cancelAnimationFrame;
    originalGetComputedStyle = globalThis.getComputedStyle;
    originalWindow = globalThis.window;
    originalDocument = globalThis.document;

    fakeWindow = new FakeEventTarget();
    fakeBody = { tagName: 'BODY', isContentEditable: false, getAttribute: () => null };

    (globalThis as any).window = fakeWindow;
    (globalThis as any).document = {
      body: fakeBody,
      documentElement: { tagName: 'HTML', isContentEditable: false, getAttribute: () => null },
    };

    (globalThis as any).ResizeObserver = class MockResizeObserver {
      private cb: () => void;
      constructor(cb: () => void) {
        this.cb = cb;
        resizeCallbacks.push(cb);
      }
      observe(target: Element) {
        observedTargets.push(target);
      }
      disconnect() {
        resizeCallbacks = resizeCallbacks.filter(fn => fn !== this.cb);
      }
    };

    (globalThis as any).requestAnimationFrame = (cb: FrameRequestCallback) => {
      const id = nextRafId++;
      rafQueue.push({ id, cb });
      return id;
    };

    (globalThis as any).cancelAnimationFrame = (id: number) => {
      rafQueue = rafQueue.filter(item => item.id !== id);
    };

    (globalThis as any).getComputedStyle = (el: any) => ({
      overflowY: el?._overflowY ?? 'visible',
    });
  });

  afterEach(() => {
    jest.useRealTimers();
    (globalThis as any).ResizeObserver = originalResizeObserver;
    (globalThis as any).requestAnimationFrame = originalRaf;
    (globalThis as any).cancelAnimationFrame = originalCancelRaf;
    (globalThis as any).getComputedStyle = originalGetComputedStyle;
    (globalThis as any).window = originalWindow;
    (globalThis as any).document = originalDocument;
  });

  it('auto-scrolls to the bottom as content grows while active, and does not scroll on resize when idle', () => {
    const controller = new ChatAutoScrollController();
    const { container, content, setScrollHeight } = createFakeContainer({
      scrollHeight: 1000,
      clientHeight: 500,
      scrollTop: 500,
    });

    controller.attach(container, content);
    expect(observedTargets).toEqual([container, content]);

    // Idle resize (e.g. expanding a work-summary after completion) must NOT scroll.
    setScrollHeight(1200);
    triggerResize();
    expect(container.scrollTop).toBe(500);

    // Turning active pins to bottom and follows every subsequent growth immediately.
    controller.setActive(true);
    flushAnimationFrames();
    expect(container.scrollTop).toBe(700);

    setScrollHeight(1380);
    triggerResize();
    expect(container.scrollTop).toBe(880);

    controller.destroy();
  });

  it('immediately disengages auto-scroll on upward wheel and cancels queued animation frames', () => {
    const controller = new ChatAutoScrollController();
    const { container, content, setScrollHeight } = createFakeContainer({
      scrollHeight: 1500,
      clientHeight: 500,
      scrollTop: 1000,
    });

    controller.attach(container, content);
    controller.setActive(true);
    flushAnimationFrames();
    expect(container.scrollTop).toBe(1000);

    // Queue a pending scroll from a streaming chunk, then user nudges wheel up even slightly (6px).
    setScrollHeight(1540);
    controller.scrollToBottom();
    expect(rafQueue).toHaveLength(1);

    container.dispatchEvent(createFakeEvent('wheel', { deltaY: -6, target: container }));
    expect(controller.isAutoScrollEnabled()).toBe(false);
    expect(rafQueue).toHaveLength(0);

    // Browser applies the tiny 6px upward scroll (still within 48px of bottom) — must NOT re-enable!
    container.scrollTop = 994;
    container.dispatchEvent(createFakeEvent('scroll', { target: container }));
    expect(controller.isAutoScrollEnabled()).toBe(false);

    // Subsequent streaming tokens must leave the viewport pinned where the user scrolled.
    setScrollHeight(1800);
    triggerResize();
    controller.scrollToBottom();
    flushAnimationFrames();
    expect(container.scrollTop).toBe(994);

    controller.destroy();
  });

  it('does not disengage auto-scroll on upward wheel before the chat overflows', () => {
    const controller = new ChatAutoScrollController();
    const { container, content, setScrollHeight } = createFakeContainer({
      scrollHeight: 400,
      clientHeight: 500,
      scrollTop: 0,
    });

    controller.attach(container, content);
    controller.setActive(true);

    container.dispatchEvent(createFakeEvent('wheel', { deltaY: -100, target: container }));
    expect(controller.isAutoScrollEnabled()).toBe(true);

    // Once the streamed response overflows the viewport, auto-scroll engages cleanly.
    setScrollHeight(800);
    triggerResize();
    expect(container.scrollTop).toBe(300);

    controller.destroy();
  });

  it('disengages auto-scroll when the user drags the scrollbar up (scroll event without wheel)', () => {
    const controller = new ChatAutoScrollController();
    const { container, content, setScrollHeight } = createFakeContainer({
      scrollHeight: 1500,
      clientHeight: 500,
      scrollTop: 1000,
    });

    controller.attach(container, content);
    controller.setActive(true);
    flushAnimationFrames();

    // Simulate dragging scrollbar thumb upward by 120px.
    container.scrollTop = 880;
    container.dispatchEvent(createFakeEvent('scroll', { target: container }));
    expect(controller.isAutoScrollEnabled()).toBe(false);

    setScrollHeight(1700);
    triggerResize();
    expect(container.scrollTop).toBe(880);

    controller.destroy();
  });

  it('does NOT falsely disengage when layout shrinks and clamps scrollTop downward (including fractional DPI)', () => {
    const controller = new ChatAutoScrollController();
    const { container, content, setScrollHeight, setRawScrollTop } = createFakeContainer({
      scrollHeight: 1500,
      clientHeight: 500,
      scrollTop: 1000,
    });

    controller.attach(container, content);
    controller.setActive(true);
    flushAnimationFrames();

    // Simulate .agent-status-placeholder unmounting / .header-collapse collapsing by 60px
    // on a 125% DPI display where scrollTop clamps ~1.4px short of integer scrollHeight - clientHeight.
    setScrollHeight(1440);
    setRawScrollTop(938.6);
    container.dispatchEvent(createFakeEvent('scroll', { target: container }));
    expect(controller.isAutoScrollEnabled()).toBe(true);

    // Next streamed tokens still auto-scroll!
    setScrollHeight(1600);
    triggerResize();
    expect(container.scrollTop).toBe(1100);

    controller.destroy();
  });

  it('re-enables auto-scroll when the user scrolls back down into the bottom zone while streaming', () => {
    const controller = new ChatAutoScrollController();
    const { container, content, setScrollHeight } = createFakeContainer({
      scrollHeight: 1500,
      clientHeight: 500,
      scrollTop: 1000,
    });

    controller.attach(container, content);
    controller.setActive(true);
    flushAnimationFrames();

    // Scroll up 300px to stop auto-scroll.
    container.dispatchEvent(createFakeEvent('wheel', { deltaY: -300, target: container }));
    container.scrollTop = 700;
    container.dispatchEvent(createFakeEvent('scroll', { target: container }));
    expect(controller.isAutoScrollEnabled()).toBe(false);

    // Streaming adds 200px while user reads earlier text.
    setScrollHeight(1700);
    triggerResize();
    expect(container.scrollTop).toBe(700);

    // User scrolls partway down (still 150px above bottom) -> remains disengaged.
    container.scrollTop = 1050;
    container.dispatchEvent(createFakeEvent('scroll', { target: container }));
    expect(controller.isAutoScrollEnabled()).toBe(false);

    // User scrolls down into the bottom threshold (e.g. 30px from bottom as a new line streams in).
    const withinThreshold = 1200 - (AT_BOTTOM_REENABLE_THRESHOLD_PX - 18);
    container.scrollTop = withinThreshold;
    container.dispatchEvent(createFakeEvent('scroll', { target: container }));
    expect(controller.isAutoScrollEnabled()).toBe(true);

    flushAnimationFrames();
    expect(container.scrollTop).toBe(1200);

    // Continues following new streamed content.
    setScrollHeight(1900);
    triggerResize();
    expect(container.scrollTop).toBe(1400);

    controller.destroy();
  });

  it('re-enables auto-scroll on downward wheel when already clamped at the bottom without a scroll event', () => {
    const controller = new ChatAutoScrollController();
    const { container, content, setScrollHeight } = createFakeContainer({
      scrollHeight: 1500,
      clientHeight: 500,
      scrollTop: 1000,
    });

    controller.attach(container, content);
    controller.setActive(true);
    flushAnimationFrames();

    // User scrolled up 20px, then content shrank 30px clamping scrollTop to maxScrollTop (distance = 0).
    container.dispatchEvent(createFakeEvent('wheel', { deltaY: -20, target: container }));
    container.scrollTop = 980;
    container.dispatchEvent(createFakeEvent('scroll', { target: container }));
    expect(controller.isAutoScrollEnabled()).toBe(false);

    setScrollHeight(1470);
    container.scrollTop = 970;
    container.dispatchEvent(createFakeEvent('scroll', { target: container }));
    expect(controller.isAutoScrollEnabled()).toBe(false);

    // User wheels down at the bottom — no scroll event fires, but wheel intent re-enables!
    container.dispatchEvent(createFakeEvent('wheel', { deltaY: 100, target: container }));
    expect(controller.isAutoScrollEnabled()).toBe(true);

    setScrollHeight(1650);
    triggerResize();
    expect(container.scrollTop).toBe(1150);

    controller.destroy();
  });

  it('ignores downward wheel events consumed by an inner scrollable container', () => {
    const controller = new ChatAutoScrollController();
    const { container, content } = createFakeContainer({
      scrollHeight: 1500,
      clientHeight: 500,
      scrollTop: 980,
    });

    controller.attach(container, content);
    controller.setActive(true);
    controller.pauseAutoScroll();

    const innerThinkingBox = {
      tagName: 'DIV',
      _overflowY: 'auto',
      scrollHeight: 600,
      clientHeight: 200,
      scrollTop: 50,
    };

    container.dispatchEvent(
      createFakeEvent('wheel', {
        deltaY: 60,
        target: innerThinkingBox,
        composedPath: [innerThinkingBox, content, container],
      }),
    );

    // Inner box can still scroll down, so outer auto-scroll must NOT re-enable yet.
    expect(controller.isAutoScrollEnabled()).toBe(false);

    // Once the inner box reaches its own bottom, downward wheel re-enables outer auto-scroll.
    innerThinkingBox.scrollTop = 400;
    container.dispatchEvent(
      createFakeEvent('wheel', {
        deltaY: 60,
        target: innerThinkingBox,
        composedPath: [innerThinkingBox, content, container],
      }),
    );
    expect(controller.isAutoScrollEnabled()).toBe(true);

    controller.destroy();
  });

  it('handles touch drag upward to disengage and touch drag downward at bottom to re-enable', () => {
    const controller = new ChatAutoScrollController();
    const { container, content } = createFakeContainer({
      scrollHeight: 1500,
      clientHeight: 500,
      scrollTop: 1000,
    });

    controller.attach(container, content);
    controller.setActive(true);
    flushAnimationFrames();

    // Finger moves downward (+40px) -> scrolls content UP -> disengages auto-scroll.
    container.dispatchEvent(createFakeEvent('touchstart', { touches: [{ clientY: 300 }] }));
    container.dispatchEvent(createFakeEvent('touchmove', { touches: [{ clientY: 340 }] }));
    container.dispatchEvent(createFakeEvent('touchend', { touches: [] }));
    expect(controller.isAutoScrollEnabled()).toBe(false);

    // Finger moves upward (-40px) while near bottom -> re-enables auto-scroll.
    container.scrollTop = 980;
    container.dispatchEvent(createFakeEvent('touchstart', { touches: [{ clientY: 300 }] }));
    container.dispatchEvent(createFakeEvent('touchmove', { touches: [{ clientY: 260 }] }));
    container.dispatchEvent(createFakeEvent('touchend', { touches: [] }));
    expect(controller.isAutoScrollEnabled()).toBe(true);

    controller.destroy();
  });

  it('handles keyboard navigation while ignoring key presses inside inputs and unrelated panels', () => {
    const controller = new ChatAutoScrollController();
    const { container, content } = createFakeContainer({
      scrollHeight: 1500,
      clientHeight: 500,
      scrollTop: 1000,
    });

    controller.attach(container, content);
    controller.setActive(true);
    flushAnimationFrames();

    // ArrowUp inside a composer textarea must NOT disengage auto-scroll.
    const textarea = { tagName: 'TEXTAREA', isContentEditable: false, getAttribute: () => null };
    fakeWindow.dispatchEvent(
      createFakeEvent('keydown', { key: 'ArrowUp', target: textarea, composedPath: [textarea, fakeBody] }),
    );
    expect(controller.isAutoScrollEnabled()).toBe(true);

    // ArrowUp inside sidebar (outside .messages, not body) must NOT disengage auto-scroll.
    const sidebarButton = { tagName: 'BUTTON', isContentEditable: false, getAttribute: () => null };
    fakeWindow.dispatchEvent(
      createFakeEvent('keydown', { key: 'ArrowUp', target: sidebarButton, composedPath: [sidebarButton, fakeBody] }),
    );
    expect(controller.isAutoScrollEnabled()).toBe(true);

    // PageUp while focused on body or inside .messages disengages auto-scroll.
    fakeWindow.dispatchEvent(
      createFakeEvent('keydown', { key: 'PageUp', target: fakeBody, composedPath: [fakeBody] }),
    );
    expect(controller.isAutoScrollEnabled()).toBe(false);

    // End key re-enables auto-scroll and scrolls to bottom.
    container.scrollTop = 400;
    fakeWindow.dispatchEvent(
      createFakeEvent('keydown', { key: 'End', target: container, composedPath: [container, fakeBody] }),
    );
    expect(controller.isAutoScrollEnabled()).toBe(true);
    flushAnimationFrames();
    expect(container.scrollTop).toBe(1000);

    controller.destroy();
  });

  it('coalesces rapid scrollToBottom calls into a single animation frame', () => {
    const controller = new ChatAutoScrollController();
    const { container, content, setScrollHeight } = createFakeContainer({
      scrollHeight: 1500,
      clientHeight: 500,
      scrollTop: 500,
    });

    controller.attach(container, content);
    setScrollHeight(1600);
    controller.scrollToBottom();
    controller.scrollToBottom();
    controller.scrollToBottom();
    expect(rafQueue).toHaveLength(1);

    flushAnimationFrames();
    expect(container.scrollTop).toBe(1100);

    controller.destroy();
  });

  it('follows brief post-turn media settle resizes but stops immediately on user pointerdown or after timeout', () => {
    jest.useFakeTimers({
      doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask', 'requestAnimationFrame', 'cancelAnimationFrame'],
    });
    const controller = new ChatAutoScrollController();
    const { container, content, setScrollHeight } = createFakeContainer({
      scrollHeight: 1000,
      clientHeight: 500,
      scrollTop: 500,
    });

    controller.attach(container, content);
    controller.setActive(true);
    flushAnimationFrames();

    // Workflow finishes -> starts brief settle window for late-rendered diagrams / images.
    controller.setActive(false);
    flushAnimationFrames();

    setScrollHeight(1250);
    triggerResize();
    expect(container.scrollTop).toBe(750);

    // Clicking inside .messages (e.g. expanding work summary) cancels settle immediately!
    container.dispatchEvent(createFakeEvent('pointerdown', { target: content }));
    setScrollHeight(1450);
    triggerResize();
    expect(container.scrollTop).toBe(750);

    // Also verify settle expires naturally after POST_ACTIVE_SETTLE_MS.
    controller.setActive(true);
    flushAnimationFrames();
    expect(container.scrollTop).toBe(950);

    controller.setActive(false);
    flushAnimationFrames();
    jest.advanceTimersByTime(POST_ACTIVE_SETTLE_MS + 10);

    setScrollHeight(1650);
    triggerResize();
    expect(container.scrollTop).toBe(950);

    controller.destroy();
  });

  it('scrolls newly attached containers when already active (e.g. Project View to Chat transition) and cleans up listeners', () => {
    const controller = new ChatAutoScrollController();
    controller.setActive(true);

    const { container, content } = createFakeContainer({
      scrollHeight: 1200,
      clientHeight: 500,
      scrollTop: 0,
    });

    controller.attach(container, content);
    flushAnimationFrames();
    expect(container.scrollTop).toBe(700);
    expect(container.listenerCount('scroll')).toBe(1);
    expect(container.listenerCount('wheel')).toBe(1);
    expect(fakeWindow.listenerCount('keydown')).toBe(1);

    controller.destroy();
    expect(container.listenerCount('scroll')).toBe(0);
    expect(container.listenerCount('scrollend')).toBe(0);
    expect(container.listenerCount('wheel')).toBe(0);
    expect(fakeWindow.listenerCount('keydown')).toBe(0);
    expect(resizeCallbacks).toHaveLength(0);
  });

  it('tracks isAtBottom across scroll, idle content growth, active streaming, and detach', () => {
    const changes: boolean[] = [];
    const controller = new ChatAutoScrollController({
      onAtBottomChange: atBottom => changes.push(atBottom),
    });
    const { container, content, setScrollHeight } = createFakeContainer({
      scrollHeight: 1500,
      clientHeight: 500,
      scrollTop: 1000,
    });

    controller.attach(container, content);
    expect(controller.isAtBottom()).toBe(true);
    expect(changes).toEqual([]);

    // Scrolling up within threshold keeps isAtBottom true.
    container.scrollTop = 1000 - AT_BOTTOM_REENABLE_THRESHOLD_PX;
    container.dispatchEvent(createFakeEvent('scroll', { target: container }));
    expect(controller.isAtBottom()).toBe(true);
    expect(changes).toEqual([]);

    // Scrolling past threshold flips isAtBottom to false.
    container.scrollTop = 1000 - (AT_BOTTOM_REENABLE_THRESHOLD_PX + 20);
    container.dispatchEvent(createFakeEvent('scroll', { target: container }));
    expect(controller.isAtBottom()).toBe(false);
    expect(changes).toEqual([false]);

    // Scrolling further up does not emit duplicate callbacks.
    container.scrollTop = 400;
    container.dispatchEvent(createFakeEvent('scroll', { target: container }));
    expect(controller.isAtBottom()).toBe(false);
    expect(changes).toEqual([false]);

    // Scrolling back into bottom zone flips isAtBottom back to true.
    container.scrollTop = 1000 - (AT_BOTTOM_REENABLE_THRESHOLD_PX - 10);
    container.dispatchEvent(createFakeEvent('scroll', { target: container }));
    expect(controller.isAtBottom()).toBe(true);
    expect(changes).toEqual([false, true]);

    // Expanding content while idle pushes bottom away -> isAtBottom becomes false.
    setScrollHeight(1800);
    triggerResize();
    expect(controller.isAtBottom()).toBe(false);
    expect(changes).toEqual([false, true, false]);

    // Shrinking content back -> isAtBottom becomes true.
    setScrollHeight(1500);
    triggerResize();
    expect(controller.isAtBottom()).toBe(true);
    expect(changes).toEqual([false, true, false, true]);

    // While actively streaming and auto-following, growth before next frame must not flicker false.
    controller.setActive(true);
    flushAnimationFrames();
    setScrollHeight(1900);
    controller.syncBottomState();
    expect(controller.isAtBottom()).toBe(true);
    expect(changes).toEqual([false, true, false, true]);

    // Detaching while scrolled up resets isAtBottom to true.
    container.dispatchEvent(createFakeEvent('wheel', { deltaY: -300, target: container }));
    container.scrollTop = 600;
    container.dispatchEvent(createFakeEvent('scroll', { target: container }));
    expect(controller.isAtBottom()).toBe(false);

    controller.detach();
    expect(controller.isAtBottom()).toBe(true);
    expect(changes).toEqual([false, true, false, true, false, true]);

    controller.destroy();
  });

  it('smoothly scrolls to bottom, preserves smooth animation during streaming, and catches up on scrollend', () => {
    const changes: boolean[] = [];
    const controller = new ChatAutoScrollController({
      onAtBottomChange: atBottom => changes.push(atBottom),
    });
    const { container, content, setScrollHeight } = createFakeContainer({
      scrollHeight: 2000,
      clientHeight: 500,
      scrollTop: 1500,
    });
    const scrollToSpy = jest.fn();
    (container as any).scrollTo = scrollToSpy;

    controller.attach(container, content);
    controller.setActive(true);
    flushAnimationFrames();

    // User scrolls up to read earlier messages while streaming.
    container.dispatchEvent(createFakeEvent('wheel', { deltaY: -600, target: container }));
    container.scrollTop = 900;
    container.dispatchEvent(createFakeEvent('scroll', { target: container }));
    expect(controller.isAutoScrollEnabled()).toBe(false);
    expect(controller.isAtBottom()).toBe(false);

    // User clicks Scroll to bottom -> smooth scroll begins and auto-scroll re-enables.
    controller.scrollToBottom({ force: true, behavior: 'smooth' });
    expect(controller.isAutoScrollEnabled()).toBe(true);
    expect(scrollToSpy).toHaveBeenCalledWith({ top: 1500, behavior: 'smooth' });
    expect(controller.isAtBottom()).toBe(false);

    // Streaming adds more content mid-animation -> must NOT abruptly overwrite scrollTop!
    setScrollHeight(2250);
    triggerResize();
    controller.scrollToBottom();
    flushAnimationFrames();
    expect(container.scrollTop).toBe(900);

    // Smooth scroll animates downward toward the original target (1500), then finishes with scrollend.
    container.scrollTop = 1200;
    container.dispatchEvent(createFakeEvent('scroll', { target: container }));
    container.scrollTop = 1500;
    container.dispatchEvent(createFakeEvent('scroll', { target: container }));
    container.dispatchEvent(createFakeEvent('scrollend', { target: container }));

    // After scrollend, controller catches up to the new bottom (1750) and stays pinned.
    flushAnimationFrames();
    expect(container.scrollTop).toBe(1750);
    expect(controller.isAtBottom()).toBe(true);

    setScrollHeight(2400);
    triggerResize();
    expect(container.scrollTop).toBe(1900);

    controller.destroy();
  });

  it('cancels smooth scroll on upward user wheel and supports fallback timer when scrollend is absent', () => {
    jest.useFakeTimers({
      doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask', 'requestAnimationFrame', 'cancelAnimationFrame'],
    });
    const controller = new ChatAutoScrollController();
    const { container, content, setScrollHeight } = createFakeContainer({
      scrollHeight: 2000,
      clientHeight: 500,
      scrollTop: 500,
    });
    const scrollToSpy = jest.fn();
    (container as any).scrollTo = scrollToSpy;

    controller.attach(container, content);
    controller.setActive(true);
    controller.pauseAutoScroll();

    // Start smooth scroll, then interrupt with upward wheel mid-flight.
    controller.scrollToBottom({ force: true, behavior: 'smooth' });
    expect(controller.isAutoScrollEnabled()).toBe(true);

    container.dispatchEvent(createFakeEvent('wheel', { deltaY: -80, target: container }));
    expect(controller.isAutoScrollEnabled()).toBe(false);
    expect(controller.isAtBottom()).toBe(false);

    // Fallback timer must NOT snap back to bottom after user interrupted.
    jest.advanceTimersByTime(SMOOTH_SCROLL_INITIAL_TIMEOUT_MS + 50);
    flushAnimationFrames();
    expect(container.scrollTop).toBe(500);

    // Trigger smooth scroll again without firing scrollend -> idle timeout finishes and catches up.
    controller.scrollToBottom({ force: true, behavior: 'smooth' });
    setScrollHeight(2100);
    container.scrollTop = 1300;
    container.dispatchEvent(createFakeEvent('scroll', { target: container }));
    jest.advanceTimersByTime(SMOOTH_SCROLL_IDLE_TIMEOUT_MS + 20);
    flushAnimationFrames();
    expect(container.scrollTop).toBe(1600);
    expect(controller.isAtBottom()).toBe(true);

    controller.destroy();
  });

  it('falls back to instant scroll when prefers-reduced-motion is enabled', () => {
    const controller = new ChatAutoScrollController();
    const { container, content } = createFakeContainer({
      scrollHeight: 2000,
      clientHeight: 500,
      scrollTop: 400,
    });
    const scrollToSpy = jest.fn();
    (container as any).scrollTo = scrollToSpy;
    (fakeWindow as any).matchMedia = jest.fn(() => ({ matches: true }));

    controller.attach(container, content);
    expect(controller.isAtBottom()).toBe(false);

    controller.scrollToBottom({ force: true, behavior: 'smooth' });
    expect(scrollToSpy).not.toHaveBeenCalled();
    expect(container.scrollTop).toBe(1500);
    expect(controller.isAtBottom()).toBe(true);

    controller.destroy();
  });

  it('snaps immediately to bottom on conversation open, follows brief settle layout growth, and stops on user wheel', () => {
    jest.useFakeTimers({
      doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask', 'requestAnimationFrame', 'cancelAnimationFrame'],
    });
    const controller = new ChatAutoScrollController();
    const { container, content, setScrollHeight } = createFakeContainer({
      scrollHeight: 1800,
      clientHeight: 500,
      scrollTop: 0,
    });

    controller.attach(container, content);
    expect(container.scrollTop).toBe(0);
    expect(controller.isAtBottom()).toBe(false);

    controller.snapToBottomForConversationOpen();
    expect(container.scrollTop).toBe(1300);
    expect(controller.isAtBottom()).toBe(true);

    // Late-rendering diagrams/images during initial settle keep the view pinned to bottom.
    setScrollHeight(2050);
    triggerResize();
    expect(container.scrollTop).toBe(1550);

    // User wheel upward immediately cancels settle follow.
    container.dispatchEvent(createFakeEvent('wheel', { deltaY: -120, target: container }));
    container.scrollTop = 1430;
    container.dispatchEvent(createFakeEvent('scroll', { target: container }));
    setScrollHeight(2250);
    triggerResize();
    expect(container.scrollTop).toBe(1430);

    controller.destroy();
  });
});
