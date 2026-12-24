import { describe, expect, it } from '@jest/globals';
import { newSpecPage } from '@stencil/core/testing';
import { LocalMindSearchConversationsModal } from './localmind-search-conversations-modal';

describe('localmind-search-conversations-modal', () => {
  it('stays hidden until show() is called and leaves the body empty', async () => {
    const page = await newSpecPage({
      components: [LocalMindSearchConversationsModal],
      html: '<localmind-search-conversations-modal></localmind-search-conversations-modal>',
    });

    expect(page.root?.shadowRoot?.querySelector('.backdrop')).toBeNull();

    await page.rootInstance.show();
    await page.waitForChanges();

    expect(page.rootInstance.open).toBe(true);
    expect(page.root?.shadowRoot?.querySelector('#search-conversations-title')?.textContent).toBe('Search Conversations');
    expect(page.root?.shadowRoot?.querySelector('.modal-body')?.children.length).toBe(0);
  });

  it('closes on close button, Escape key, and backdrop click', async () => {
    const page = await newSpecPage({
      components: [LocalMindSearchConversationsModal],
      html: '<localmind-search-conversations-modal></localmind-search-conversations-modal>',
    });

    await page.rootInstance.show();
    await page.waitForChanges();

    (page.root?.shadowRoot?.querySelector('sl-icon-button') as HTMLElement)?.click();
    await page.waitForChanges();
    expect(page.rootInstance.open).toBe(false);

    await page.rootInstance.show();
    await page.waitForChanges();

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    await page.waitForChanges();
    expect(page.rootInstance.open).toBe(false);

    await page.rootInstance.show();
    await page.waitForChanges();

    const backdrop = page.root?.shadowRoot?.querySelector('.backdrop') as HTMLElement;
    backdrop.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    backdrop.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    await page.waitForChanges();
    expect(page.rootInstance.open).toBe(false);
  });
});
