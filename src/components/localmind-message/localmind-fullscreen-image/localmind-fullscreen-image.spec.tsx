import { newSpecPage } from '@stencil/core/testing';
import { describe, expect, it, jest } from '@jest/globals';
import { LocalMindFullscreenImage } from './localmind-fullscreen-image';

describe('localmind-fullscreen-image', () => {
  it('zooms around the cursor and supports pointer-drag panning', async () => {
    const page = await newSpecPage({
      components: [LocalMindFullscreenImage],
      html: '<localmind-fullscreen-image src="data:image/png;base64,AA=="></localmind-fullscreen-image>',
    });
    const viewer = page.rootInstance;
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

  it('emits closeFullscreen when Escape is pressed', async () => {
    const page = await newSpecPage({
      components: [LocalMindFullscreenImage],
      html: '<localmind-fullscreen-image src="data:image/png;base64,AA=="></localmind-fullscreen-image>',
    });
    const onClose = jest.fn();
    page.root!.addEventListener('closeFullscreen', onClose);

    page.win.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', cancelable: true }));
    expect(onClose).not.toHaveBeenCalled();

    const escapeEvent = new KeyboardEvent('keydown', { key: 'Escape', cancelable: true });
    page.win.dispatchEvent(escapeEvent);
    expect(escapeEvent.defaultPrevented).toBe(true);
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
