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

    expect(onStateChange).toHaveBeenCalledWith({
      widgetId: 'widget-test-1',
      state: { radius: 42, k: 1.21 },
    });
    expect(onViewSource).toHaveBeenCalledWith({ widgetId: 'widget-test-1' });
    expect(onFullscreen).toHaveBeenCalledWith({ widgetId: 'widget-test-1' });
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
