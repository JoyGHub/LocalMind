import { newSpecPage } from '@stencil/core/testing';
import { afterEach, describe, expect, it, jest } from '@jest/globals';
import * as diagramDownload from '../../../utils/diagram-download';
import { LocalMindFullscreenDiagram } from './localmind-fullscreen-diagram';

describe('localmind-fullscreen-diagram', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('zooms around the cursor and supports pointer-drag panning', async () => {
    const page = await newSpecPage({
      components: [LocalMindFullscreenDiagram],
      html: '<localmind-fullscreen-diagram></localmind-fullscreen-diagram>',
    });
    const viewer = page.rootInstance;
    viewer.svg = '<svg><rect width="10" height="10"></rect></svg>';
    await page.waitForChanges();

    const stageBounds = { x: 0, y: 0, left: 0, top: 0, right: 100, bottom: 100, width: 100, height: 100, toJSON: () => ({}) } as DOMRect;
    Object.defineProperty(viewer.stageEl, 'getBoundingClientRect', { value: () => stageBounds });

    viewer.handleWheel(Object.assign(new Event('wheel', { cancelable: true }), { deltaY: -1, clientX: 75, clientY: 50 }) as WheelEvent);
    expect(viewer.scale).toBe(1.15);
    expect(viewer.panX).toBeCloseTo(-3.75);
    expect(viewer.panY).toBe(0);

    viewer.handlePointerDown(Object.assign(new Event('pointerdown'), { button: 0, pointerId: 1, clientX: 10, clientY: 20 }) as PointerEvent);
    viewer.handlePointerMove(Object.assign(new Event('pointermove'), { pointerId: 1, clientX: 30, clientY: 35 }) as PointerEvent);
    expect(viewer.panX).toBeCloseTo(16.25);
    expect(viewer.panY).toBe(15);

    viewer.handlePointerUp(Object.assign(new Event('pointerup'), { pointerId: 1 }) as PointerEvent);
    expect(viewer.isDragging).toBe(false);
  });

  it('renders top-right download button left of close button alongside zoom indicator', async () => {
    const page = await newSpecPage({
      components: [LocalMindFullscreenDiagram],
      html: '<localmind-fullscreen-diagram diagram-title="Architecture" file-name="architecture"></localmind-fullscreen-diagram>',
    });

    const shadow = page.root!.shadowRoot!;
    expect(shadow.querySelector('.zoom-indicator')?.textContent).toBe('100%');

    const topActions = shadow.querySelector('.fullscreen-top-actions')!;
    expect(topActions).not.toBeNull();

    const children = Array.from(topActions.children);
    expect(children).toHaveLength(2);
    expect(children[0].classList.contains('fullscreen-download-button')).toBe(true);
    expect(children[0].querySelector('sl-icon')?.getAttribute('name')).toBe('download');
    expect(children[1].classList.contains('fullscreen-close-button')).toBe(true);
    expect(children[1].querySelector('sl-icon')?.getAttribute('name')).toBe('x');
  });

  it('downloads the sanitized diagram SVG when clicking the download button', async () => {
    const downloadSpy = jest.spyOn(diagramDownload, 'downloadSvg').mockImplementation(() => undefined);

    const page = await newSpecPage({
      components: [LocalMindFullscreenDiagram],
      html: '<localmind-fullscreen-diagram diagram-title="System flow" file-name="system-flow"></localmind-fullscreen-diagram>',
    });
    page.rootInstance.svg = '<svg><script>alert(1)</script><rect width="20" height="20"></rect></svg>';
    await page.waitForChanges();

    page.root!.shadowRoot!.querySelector<HTMLButtonElement>('.fullscreen-download-button')!.click();

    expect(downloadSpy).toHaveBeenCalledTimes(1);
    const [downloadedSvg, downloadedName] = downloadSpy.mock.calls[0];
    expect(downloadedSvg).not.toMatch(/<script/i);
    expect(downloadedSvg).toContain('<rect');
    expect(downloadedName).toBe('system-flow');
  });

  it('emits closeFullscreen when Escape is pressed or close button is clicked', async () => {
    const page = await newSpecPage({
      components: [LocalMindFullscreenDiagram],
      html: '<localmind-fullscreen-diagram></localmind-fullscreen-diagram>',
    });
    const onClose = jest.fn();
    page.root!.addEventListener('closeFullscreen', onClose);

    page.win.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', cancelable: true }));
    expect(onClose).not.toHaveBeenCalled();

    const preventedEscape = new KeyboardEvent('keydown', { key: 'Escape', cancelable: true });
    preventedEscape.preventDefault();
    page.win.dispatchEvent(preventedEscape);
    expect(onClose).not.toHaveBeenCalled();

    const escapeEvent = new KeyboardEvent('keydown', { key: 'Escape', cancelable: true });
    page.win.dispatchEvent(escapeEvent);
    expect(escapeEvent.defaultPrevented).toBe(true);
    expect(onClose).toHaveBeenCalledTimes(1);

    page.root!.shadowRoot!.querySelector<HTMLButtonElement>('.fullscreen-close-button')!.click();
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});
