import { newSpecPage } from '@stencil/core/testing';
import { afterEach, describe, expect, it, jest } from '@jest/globals';
import * as imageDownload from '../../../utils/image-download';
import { LocalMindFullscreenImage } from './localmind-fullscreen-image';

describe('localmind-fullscreen-image', () => {
  afterEach(() => {
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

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

  it('renders top-right options menu left of close button with Share (disabled), Copy, and Download submenu', async () => {
    const page = await newSpecPage({
      components: [LocalMindFullscreenImage],
      html: '<localmind-fullscreen-image src="data:image/png;base64,AA==" file-name="sample.png"></localmind-fullscreen-image>',
    });

    const shadow = page.root!.shadowRoot!;
    const topActions = shadow.querySelector('.fullscreen-top-actions')!;
    expect(topActions).not.toBeNull();

    const children = Array.from(topActions.children);
    expect(children[0].tagName.toLowerCase()).toBe('sl-dropdown');
    expect(children[0].getAttribute('placement')).toBe('bottom-end');
    expect(children[1].classList.contains('fullscreen-close-button')).toBe(true);

    const triggerIcon = children[0].querySelector('button[slot="trigger"] sl-icon');
    expect(triggerIcon?.getAttribute('name')).toBe('three-dots-vertical');

    const topMenu = Array.from(children[0].children).find(el => el.tagName.toLowerCase() === 'sl-menu')!;
    const topItems = Array.from(topMenu.children).filter(el => el.tagName.toLowerCase() === 'sl-menu-item');
    expect(topItems).toHaveLength(3);

    expect(topItems[0].getAttribute('value')).toBe('share');
    expect(topItems[0].hasAttribute('disabled')).toBe(true);
    expect(topItems[0].querySelector('sl-icon[slot="prefix"]')?.getAttribute('name')).toBe('share');

    expect(topItems[1].getAttribute('value')).toBe('copy');
    expect(topItems[1].hasAttribute('disabled')).toBe(false);
    expect(topItems[1].querySelector('sl-icon[slot="prefix"]')?.getAttribute('name')).toBe('copy');

    expect(topItems[2].querySelector('sl-icon[slot="prefix"]')?.getAttribute('name')).toBe('download');
    const submenu = topItems[2].querySelector('sl-menu[slot="submenu"]')!;
    expect(submenu).not.toBeNull();
    const formatValues = Array.from(submenu.querySelectorAll('sl-menu-item')).map(el => el.getAttribute('value'));
    expect(formatValues).toEqual(['png', 'jpg', 'webp', 'bmp', 'gif', 'ico']);
  });

  it('copies the image, closes the menu, and shows an auto-dismissing success toast', async () => {
    jest.useFakeTimers({
      doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask', 'requestAnimationFrame', 'cancelAnimationFrame'],
    });
    const copySpy = jest.spyOn(imageDownload, 'copyImageToClipboard').mockResolvedValue(undefined);

    const page = await newSpecPage({
      components: [LocalMindFullscreenImage],
      html: '<localmind-fullscreen-image src="data:image/png;base64,AA=="></localmind-fullscreen-image>',
    });
    const viewer = page.rootInstance;
    const hideSpy = jest.fn();
    viewer.dropdownEl = Object.assign(viewer.dropdownEl || {}, { hide: hideSpy });

    viewer.menuEl.dispatchEvent(new CustomEvent('sl-select', { detail: { item: { value: 'copy' } } }));
    await Promise.resolve();
    await page.waitForChanges();

    expect(hideSpy).toHaveBeenCalledTimes(1);
    expect(copySpy).toHaveBeenCalledWith('data:image/png;base64,AA==');

    const toast = page.root!.shadowRoot!.querySelector('.fullscreen-toast');
    expect(toast).not.toBeNull();
    expect(toast!.classList.contains('is-success')).toBe(true);
    expect(toast!.textContent).toContain('Image copied to clipboard');

    jest.advanceTimersByTime(2500);
    await page.waitForChanges();
    expect(page.root!.shadowRoot!.querySelector('.fullscreen-toast')).toBeNull();
  });

  it('shows an error toast when copying the image fails', async () => {
    jest.spyOn(imageDownload, 'copyImageToClipboard').mockRejectedValue(new Error('denied'));

    const page = await newSpecPage({
      components: [LocalMindFullscreenImage],
      html: '<localmind-fullscreen-image src="data:image/png;base64,AA=="></localmind-fullscreen-image>',
    });
    const viewer = page.rootInstance;
    const hideSpy = jest.fn();
    viewer.dropdownEl = Object.assign(viewer.dropdownEl || {}, { hide: hideSpy });

    viewer.menuEl.dispatchEvent(new CustomEvent('sl-select', { detail: { item: { value: 'copy' } } }));
    await Promise.resolve();
    await page.waitForChanges();

    expect(hideSpy).toHaveBeenCalledTimes(1);
    const toast = page.root!.shadowRoot!.querySelector('.fullscreen-toast');
    expect(toast).not.toBeNull();
    expect(toast!.classList.contains('is-error')).toBe(true);
    expect(toast!.textContent).toContain('Failed to copy image');
  });

  it('downloads the selected format from the Download submenu', async () => {
    const downloadSpy = jest.spyOn(imageDownload, 'downloadImageAsFormat').mockResolvedValue(undefined);

    const page = await newSpecPage({
      components: [LocalMindFullscreenImage],
      html: '<localmind-fullscreen-image src="data:image/png;base64,AA==" file-name="cat.png"></localmind-fullscreen-image>',
    });
    const viewer = page.rootInstance;
    const hideSpy = jest.fn();
    viewer.dropdownEl = Object.assign(viewer.dropdownEl || {}, { hide: hideSpy });

    viewer.menuEl.dispatchEvent(new CustomEvent('sl-select', { detail: { item: { value: 'webp' } } }));
    await page.waitForChanges();

    expect(hideSpy).toHaveBeenCalledTimes(1);
    expect(downloadSpy).toHaveBeenCalledWith('data:image/png;base64,AA==', 'webp', 'cat.png');
  });

  it('emits closeFullscreen when Escape is pressed, or hides open menu first', async () => {
    const page = await newSpecPage({
      components: [LocalMindFullscreenImage],
      html: '<localmind-fullscreen-image src="data:image/png;base64,AA=="></localmind-fullscreen-image>',
    });
    const viewer = page.rootInstance;
    const onClose = jest.fn();
    page.root!.addEventListener('closeFullscreen', onClose);

    page.win.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', cancelable: true }));
    expect(onClose).not.toHaveBeenCalled();

    const hideSpy = jest.fn();
    viewer.dropdownEl = Object.assign(viewer.dropdownEl || {}, { open: true, hide: hideSpy });
    const escapeMenuEvent = new KeyboardEvent('keydown', { key: 'Escape', cancelable: true });
    page.win.dispatchEvent(escapeMenuEvent);
    expect(escapeMenuEvent.defaultPrevented).toBe(true);
    expect(hideSpy).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();

    viewer.dropdownEl.open = false;
    const escapeEvent = new KeyboardEvent('keydown', { key: 'Escape', cancelable: true });
    page.win.dispatchEvent(escapeEvent);
    expect(escapeEvent.defaultPrevented).toBe(true);
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
