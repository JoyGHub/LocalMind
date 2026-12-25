import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { newSpecPage } from '@stencil/core/testing';

const mockResultsResponse = {
  results: [
    {
      conversationId: 'conv-1',
      title: 'Italian Cooking & Traditional Pasta Recipes',
      titleSegments: [
        { text: 'Italian ', highlight: false },
        { text: 'Cooking', highlight: true },
        { text: ' & Traditional Pasta Recipes', highlight: false },
      ],
      projectId: 'proj-1',
      projectName: 'Cooking',
      projectSegments: [{ text: 'Cooking', highlight: true }],
      updatedAt: Date.now() - 2 * 3_600_000,
      messageId: 'msg-1',
      displayMessageId: 'msg-1',
      snippetRole: 'assistant' as const,
      snippetSegments: [
        { text: 'Here is a guide on traditional Italian ', highlight: false },
        { text: 'cooking', highlight: true },
        { text: ' techniques.', highlight: false },
      ],
      isCodeMatch: false,
      score: 12,
    },
    {
      conversationId: 'conv-2',
      title: 'Python Timer Script for Kitchen Cooking',
      titleSegments: [
        { text: 'Python Timer Script for Kitchen ', highlight: false },
        { text: 'Cooking', highlight: true },
      ],
      projectId: 'proj-2',
      projectName: 'Tools',
      projectSegments: [{ text: 'Tools', highlight: false }],
      updatedAt: Date.now() - 86_400_000,
      messageId: 'msg-2',
      displayMessageId: 'msg-2-first',
      snippetRole: 'assistant' as const,
      snippetSegments: [
        { text: 'def ', highlight: false },
        { text: 'cooking', highlight: true },
        { text: '_timer(): pass', highlight: false },
      ],
      isCodeMatch: true,
      score: 9,
    },
  ],
  totalMatches: 2,
  totalConversations: 2,
  isRecentList: false,
};

const mockRecentResponse = {
  results: [mockResultsResponse.results[0]],
  totalMatches: 2,
  totalConversations: 2,
  isRecentList: true,
};

const ensureIndexMock = jest.fn(async () => {});
const isIndexFreshMock = jest.fn(() => true);
const searchSyncMock = jest.fn((query: string) => (query.trim() ? mockResultsResponse : mockRecentResponse));

jest.mock('../../services/conversation-search.service', () => {
  const actual = jest.requireActual<typeof import('../../services/conversation-search.service')>('../../services/conversation-search.service');
  return {
    ...actual,
    conversationSearchService: {
      ensureIndex: () => ensureIndexMock(),
      isIndexFresh: () => isIndexFreshMock(),
      searchSync: (query: string) => searchSyncMock(query),
    },
  };
});

import { LocalMindSearchConversationsModal } from './localmind-search-conversations-modal';

describe('localmind-search-conversations-modal', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    isIndexFreshMock.mockReturnValue(true);
  });

  it('stays hidden until show() is called and renders recent conversations without footer, model name, shortcut badge, or search button', async () => {
    const page = await newSpecPage({
      components: [LocalMindSearchConversationsModal],
      html: '<localmind-search-conversations-modal></localmind-search-conversations-modal>',
    });

    expect(page.root?.shadowRoot?.querySelector('.backdrop')).toBeNull();

    await page.rootInstance.show();
    await page.waitForChanges();

    const root = page.root!.shadowRoot!;
    expect(page.rootInstance.open).toBe(true);
    expect(root.querySelector('#search-conversations-title')?.textContent).toBe('Search Conversations');
    expect(root.querySelector('.header-subtitle')?.textContent).toBe('Search your chat history');
    expect(root.querySelector('.modal-footer')).toBeNull();
    expect(root.querySelector('kbd')).toBeNull();
    expect(root.querySelector('.clear-btn')).toBeNull();
    expect(root.querySelector('.status-line')?.textContent?.trim()).toBe('Recent conversations');
    expect(root.querySelectorAll('.result-card')).toHaveLength(1);
    expect(root.querySelector('.project-badge')?.textContent?.trim()).toBe('Cooking');
    // Only close icon button should exist when query is empty (no search button on right).
    expect(root.querySelectorAll('button')).toHaveLength(0);
  });

  it('searches live as the user types, highlights matches, shows code icon, and clears with the X button', async () => {
    const page = await newSpecPage({
      components: [LocalMindSearchConversationsModal],
      html: '<localmind-search-conversations-modal></localmind-search-conversations-modal>',
    });

    await page.rootInstance.show();
    await page.waitForChanges();

    const root = page.root!.shadowRoot!;
    const input = root.querySelector('.search-input') as HTMLInputElement;
    input.value = 'cooking';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await page.waitForChanges();

    expect(searchSyncMock).toHaveBeenLastCalledWith('cooking');
    expect(root.querySelector('.status-line')?.textContent?.trim()).toBe('Found 2 matching conversations');
    const cards = root.querySelectorAll('.result-card');
    expect(cards).toHaveLength(2);
    expect(cards[0].classList.contains('selected')).toBe(true);
    expect(cards[0].querySelector('.open-hint')?.textContent?.trim()).toBe('↵ Open');
    expect(cards[0].querySelector('.result-icon-box sl-icon')?.getAttribute('name')).toBe('chat-dots');
    expect(cards[1].querySelector('.result-icon-box sl-icon')?.getAttribute('name')).toBe('code-slash');
    expect(cards[0].querySelectorAll('mark.match-highlight').length).toBeGreaterThanOrEqual(2);

    const clearBtn = root.querySelector('.clear-btn') as HTMLButtonElement;
    expect(clearBtn).not.toBeNull();
    clearBtn.click();
    await page.waitForChanges();

    expect(input.value).toBe('');
    expect(root.querySelector('.clear-btn')).toBeNull();
    expect(root.querySelector('.status-line')?.textContent?.trim()).toBe('Recent conversations');
  });

  it('supports keyboard navigation and emits searchConversationSelected with displayMessageId on Enter', async () => {
    const page = await newSpecPage({
      components: [LocalMindSearchConversationsModal],
      html: '<localmind-search-conversations-modal></localmind-search-conversations-modal>',
    });

    const selectedSpy = jest.fn();
    page.root?.addEventListener('searchConversationSelected', selectedSpy);

    await page.rootInstance.show();
    await page.waitForChanges();

    const input = page.root!.shadowRoot!.querySelector('.search-input') as HTMLInputElement;
    input.value = 'cooking';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await page.waitForChanges();

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown' }));
    await page.waitForChanges();
    expect(page.rootInstance.selectedIndex).toBe(1);

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    await page.waitForChanges();

    expect(selectedSpy).toHaveBeenCalledTimes(1);
    expect((selectedSpy.mock.calls[0][0] as CustomEvent).detail).toEqual({
      conversationId: 'conv-2',
      projectId: 'proj-2',
      messageId: 'msg-2',
      displayMessageId: 'msg-2-first',
      query: 'cooking',
    });
    expect(page.rootInstance.open).toBe(false);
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

  it('uses latest typed query if indexing finishes after input changed', async () => {
    let resolveIndex!: () => void;
    isIndexFreshMock.mockReturnValue(false);
    ensureIndexMock.mockImplementationOnce(
      () =>
        new Promise<void>(resolve => {
          resolveIndex = resolve;
        }),
    );

    const page = await newSpecPage({
      components: [LocalMindSearchConversationsModal],
      html: '<localmind-search-conversations-modal></localmind-search-conversations-modal>',
    });

    const showPromise = page.rootInstance.show();
    await page.waitForChanges();

    expect(page.root?.shadowRoot?.querySelector('.status-line')?.textContent?.trim()).toBe('Searching chat history...');

    const input = page.root!.shadowRoot!.querySelector('.search-input') as HTMLInputElement;
    input.value = 'cooking';
    input.dispatchEvent(new Event('input', { bubbles: true }));

    resolveIndex();
    await showPromise;
    await page.waitForChanges();

    expect(searchSyncMock).toHaveBeenLastCalledWith('cooking');
    expect(page.root!.shadowRoot!.querySelectorAll('.result-card')).toHaveLength(2);
  });
});
