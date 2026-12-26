import { describe, expect, it, jest } from '@jest/globals';
import { newSpecPage } from '@stencil/core/testing';
import type { WidgetAttachment } from '../../../types/interfaces';
import { LocalMindWidgetSourceModal } from './localmind-widget-source-modal';

const sampleWidget: WidgetAttachment = {
  type: 'widget',
  id: 'widget-src-1',
  title: 'Spring Visualizer',
  html: '<div class="panel">Demo</div>',
  css: '.panel { background: var(--lm-settings-card-bg); }',
  js: 'console.log(window.lm.theme);',
};

describe('localmind-widget-source-modal', () => {
  it('renders elevated modal layout with icon badge, segmented tabs, and copy button inside the code card', async () => {
    const page = await newSpecPage({
      components: [LocalMindWidgetSourceModal],
      html: '<localmind-widget-source-modal></localmind-widget-source-modal>',
    });

    page.rootInstance.widget = sampleWidget;
    await page.waitForChanges();

    const shadow = page.root!.shadowRoot!;
    expect(shadow.querySelector('.source-backdrop.modal-backdrop-enter')).not.toBeNull();
    expect(shadow.querySelector('.source-dialog.modal-surface-enter')).not.toBeNull();
    expect(shadow.querySelector('.source-icon-box')).not.toBeNull();
    expect(shadow.querySelector('.source-card')).not.toBeNull();

    const tabs = Array.from(shadow.querySelectorAll<HTMLButtonElement>('.source-tab'));
    expect(tabs.map(t => t.textContent?.trim())).toEqual(['HTML', 'CSS', 'JavaScript', 'Combined']);

    const copyBtn = shadow.querySelector('sl-copy-button.source-copy-button');
    expect(copyBtn?.getAttribute('value')).toBe(sampleWidget.html);

    tabs[1].click();
    await page.waitForChanges();
    expect(shadow.querySelector('.source-code-body code')?.textContent).toBe(sampleWidget.css);
    expect(copyBtn?.getAttribute('value')).toBe(sampleWidget.css);

    tabs[3].click();
    await page.waitForChanges();
    const combined = shadow.querySelector('.source-code-body code')?.textContent || '';
    expect(combined).toContain('<style>');
    expect(combined).toContain('<script>');
  });

  it('closes on Escape and drag-safe backdrop click only', async () => {
    const page = await newSpecPage({
      components: [LocalMindWidgetSourceModal],
      html: '<localmind-widget-source-modal></localmind-widget-source-modal>',
    });

    const onClose = jest.fn();
    page.root!.addEventListener('closeSourceModal', () => onClose());
    page.rootInstance.widget = sampleWidget;
    await page.waitForChanges();

    const backdrop = page.root!.shadowRoot!.querySelector<HTMLElement>('.source-backdrop')!;
    const dialog = page.root!.shadowRoot!.querySelector<HTMLElement>('.source-dialog')!;

    // Drag starting inside dialog and ending on backdrop must NOT close the modal.
    dialog.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    backdrop.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    expect(onClose).not.toHaveBeenCalled();

    // Direct backdrop click closes the modal.
    backdrop.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    backdrop.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    expect(onClose).toHaveBeenCalledTimes(1);

    // Escape closes the modal.
    page.win.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});
