import { describe, expect, it, jest } from '@jest/globals';
import { newSpecPage } from '@stencil/core/testing';
import type { WidgetAttachment } from '../../../types/interfaces';
import { LocalMindWidgetCard } from './localmind-widget-card';

const sampleWidget: WidgetAttachment = {
  type: 'widget',
  id: 'widget-test-1',
  title: 'Continuous Corner Comparator',
  subtitle: 'Compare circular border-radius and superellipse geometry',
  html: '<div id="app">Hello</div>',
  css: '#app { color: var(--lm-text-primary); }',
  js: 'console.log(window.lm.theme);',
  height: 420,
  initialState: { radius: 42, k: 1.21 },
  state: { radius: 55, k: 1.5 },
};

function getChannelIdFromSrc(iframe: HTMLIFrameElement): string {
  const src = iframe.getAttribute('src') || '';
  const query = src.split('?')[1] || '';
  return new URLSearchParams(query).get('cid') || '';
}

function attachFakeContentWindow(iframe: HTMLIFrameElement) {
  const postMessage = jest.fn();
  const fakeWindow = { postMessage } as unknown as Window;
  Object.defineProperty(iframe, 'contentWindow', {
    configurable: true,
    value: fakeWindow,
  });
  return { fakeWindow, postMessage };
}

function dispatchIframeMessage(win: Window, source: Window, data: Record<string, unknown>) {
  const event = new (win as any).Event('message');
  event.data = data;
  event.source = source;
  win.dispatchEvent(event);
}

describe('localmind-widget-card', () => {
  it('renders header, controls, and an opaque-origin sandboxed iframe without allow-same-origin', async () => {
    const page = await newSpecPage({
      components: [LocalMindWidgetCard],
      html: '<localmind-widget-card></localmind-widget-card>',
    });

    page.rootInstance.widget = sampleWidget;
    await page.waitForChanges();

    const title = page.root!.shadowRoot!.querySelector('.widget-title');
    const subtitle = page.root!.shadowRoot!.querySelector('.widget-subtitle');
    const iframe = page.root!.shadowRoot!.querySelector('iframe');

    expect(title?.textContent).toBe('Continuous Corner Comparator');
    expect(subtitle?.textContent).toBe('Compare circular border-radius and superellipse geometry');
    expect(iframe).not.toBeNull();
    expect(iframe?.getAttribute('sandbox')).toBe('allow-scripts');
    expect(iframe?.getAttribute('sandbox')).not.toContain('allow-same-origin');
    expect(iframe?.getAttribute('src')).toContain('/assets/widget-sandbox.html?cid=');
  });

  it('emits reset, source modal, and fullscreen events from header buttons', async () => {
    const page = await newSpecPage({
      components: [LocalMindWidgetCard],
      html: '<localmind-widget-card></localmind-widget-card>',
    });

    const onStateChange = jest.fn();
    const onViewSource = jest.fn();
    const onFullscreen = jest.fn();
    page.root!.addEventListener('widgetStateChange', (e: any) => onStateChange(e.detail));
    page.root!.addEventListener('viewWidgetSourceRequested', (e: any) => onViewSource(e.detail));
    page.root!.addEventListener('fullscreenWidgetRequested', (e: any) => onFullscreen(e.detail));

    page.rootInstance.widget = sampleWidget;
    await page.waitForChanges();

    const resetBtn = page.root!.shadowRoot!.querySelector<HTMLButtonElement>('button[aria-label="Reset widget"]');
    const sourceBtn = page.root!.shadowRoot!.querySelector<HTMLButtonElement>('button[aria-label="View widget source"]');
    const fullscreenBtn = page.root!.shadowRoot!.querySelector<HTMLButtonElement>('button[aria-label="View widget fullscreen"]');

    resetBtn?.click();
    sourceBtn?.click();
    fullscreenBtn?.click();
    await page.waitForChanges();
    page.root!.remove();

    expect(onStateChange).toHaveBeenCalledWith({
      widgetId: 'widget-test-1',
      state: { radius: 42, k: 1.21 },
    });
    expect(onViewSource).toHaveBeenCalledWith({ widgetId: 'widget-test-1' });
    expect(onFullscreen).toHaveBeenCalledWith({ widgetId: 'widget-test-1' });
  });

  it('performs double-buffered seamless reset without height collapse or loading shimmer', async () => {
    jest.useFakeTimers({
      doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask', 'requestAnimationFrame', 'cancelAnimationFrame'],
    });
    try {
      const page = await newSpecPage({
        components: [LocalMindWidgetCard],
        html: '<localmind-widget-card></localmind-widget-card>',
      });

      const onStateChange = jest.fn();
      page.root!.addEventListener('widgetStateChange', (e: any) => onStateChange(e.detail));

      page.rootInstance.widget = sampleWidget;
      await page.waitForChanges();

      const initialIframe = page.root!.shadowRoot!.querySelector<HTMLIFrameElement>('iframe')!;
      const initialCid = getChannelIdFromSrc(initialIframe);
      const initialWin = attachFakeContentWindow(initialIframe);

      // Simulate initial mount at an uncapped height (940px > legacy 760px cap).
      dispatchIframeMessage(page.win, initialWin.fakeWindow, {
        channelId: initialCid,
        type: 'lm:widget-mounted',
        height: 940,
        errors: [],
      });
      await page.waitForChanges();

      expect(initialIframe.style.height).toBe('940px');
      expect(initialIframe.classList.contains('is-loaded')).toBe(true);
      expect(page.root!.shadowRoot!.querySelector('.widget-loading-overlay')).toBeNull();

      // Click Reset: active iframe must remain visible at 940px while staging iframe mounts silently.
      const resetBtn = page.root!.shadowRoot!.querySelector<HTMLButtonElement>('button[aria-label="Reset widget"]')!;
      resetBtn.click();
      await page.waitForChanges();

      const iframesDuringSwap = Array.from(page.root!.shadowRoot!.querySelectorAll<HTMLIFrameElement>('iframe'));
      expect(iframesDuringSwap).toHaveLength(2);
      expect(iframesDuringSwap[0].classList.contains('is-loaded')).toBe(true);
      expect(iframesDuringSwap[0].style.height).toBe('940px');
      expect(iframesDuringSwap[1].classList.contains('is-staging')).toBe(true);
      expect(page.root!.shadowRoot!.querySelector('.widget-loading-overlay')).toBeNull();
      expect(resetBtn.hasAttribute('disabled')).toBe(true);
      expect(resetBtn.querySelector('.reset-icon')?.classList.contains('spinning')).toBe(true);

      // Late state flush from the retiring iframe must be ignored.
      onStateChange.mockClear();
      dispatchIframeMessage(page.win, initialWin.fakeWindow, {
        channelId: initialCid,
        type: 'lm:widget-state',
        state: { radius: 99 },
      });
      await page.waitForChanges();
      expect(onStateChange).not.toHaveBeenCalled();

      // Complete staging iframe handshake and mount.
      const stagingIframe = iframesDuringSwap[1];
      const stagingCid = getChannelIdFromSrc(stagingIframe);
      const stagingWin = attachFakeContentWindow(stagingIframe);

      dispatchIframeMessage(page.win, stagingWin.fakeWindow, {
        channelId: stagingCid,
        type: 'lm:widget-ready',
      });
      expect(stagingWin.postMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'lm:widget-init',
          channelId: stagingCid,
          initialState: { radius: 42, k: 1.21 },
        }),
        '*',
      );

      dispatchIframeMessage(page.win, stagingWin.fakeWindow, {
        channelId: stagingCid,
        type: 'lm:widget-mounted',
        height: 940,
        errors: [],
      });
      await page.waitForChanges();

      const iframesAfterSwap = Array.from(page.root!.shadowRoot!.querySelectorAll<HTMLIFrameElement>('iframe'));
      expect(iframesAfterSwap).toHaveLength(1);
      expect(getChannelIdFromSrc(iframesAfterSwap[0])).toBe(stagingCid);
      expect(iframesAfterSwap[0].classList.contains('is-loaded')).toBe(true);
      expect(iframesAfterSwap[0].classList.contains('no-fade')).toBe(true);
      expect(iframesAfterSwap[0].style.height).toBe('940px');

      jest.advanceTimersByTime(500);
      await page.waitForChanges();
      expect(resetBtn.hasAttribute('disabled')).toBe(false);
      page.root!.remove();
    } finally {
      jest.useRealTimers();
    }
  });

  it('shows an error banner without a Fix with AI button when loadError is present', async () => {
    const page = await newSpecPage({
      components: [LocalMindWidgetCard],
      html: '<localmind-widget-card></localmind-widget-card>',
    });

    page.rootInstance.widget = {
      ...sampleWidget,
      loadError: 'TypeError: Cannot read properties of null',
    };
    await page.waitForChanges();

    const banner = page.root!.shadowRoot!.querySelector('.widget-error-banner');
    expect(banner).not.toBeNull();
    expect(banner?.textContent).toContain('TypeError: Cannot read properties of null');
    expect(banner?.querySelector('button')).toBeNull();
  });
});
