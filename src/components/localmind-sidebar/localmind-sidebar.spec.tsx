import { afterEach, describe, expect, it, jest } from '@jest/globals';
import { newSpecPage } from '@stencil/core/testing';

jest.mock('nanoid', () => ({ nanoid: () => 'test-id' }));
jest.mock('../../store/store', () => ({
  __esModule: true,
  default: {
    projects: [],
    activeProjectId: null,
    conversations: [],
    activeConversationId: null,
  },
  storeService: {
    startNewChat: jest.fn(),
    selectProject: jest.fn(async () => {}),
    renameProject: jest.fn(async () => {}),
    deleteProject: jest.fn(async () => {}),
  },
}));

jest.mock('../../services/conversation-search.service', () => {
  const actual = jest.requireActual<typeof import('../../services/conversation-search.service')>('../../services/conversation-search.service');
  return {
    ...actual,
    conversationSearchService: {
      ensureIndex: jest.fn(async () => {}),
      isIndexFresh: jest.fn(() => true),
      searchSync: jest.fn(() => ({
        results: [],
        totalMatches: 0,
        totalConversations: 0,
        isRecentList: true,
      })),
    },
  };
});

import { LocalMindSidebar } from './localmind-sidebar';
import { LocalMindSearchConversationsModal } from '../localmind-search-conversations-modal/localmind-search-conversations-modal';
import { initPlatformDetection, resetPlatformDetectionForTests } from '../../utils/platform';

describe('localmind-sidebar', () => {
  afterEach(() => {
    resetPlatformDetectionForTests();
  });

  it('displays singular and plural model counts in Models Manager button', async () => {
    const page = await newSpecPage({
      components: [LocalMindSidebar, LocalMindSearchConversationsModal],
      html: '<localmind-sidebar></localmind-sidebar>',
    });

    page.root!.models = [];
    await page.waitForChanges();
    expect(page.root?.shadowRoot?.querySelector('.models-count')?.textContent?.trim()).toBe('0 Models');

    page.root!.models = [{ model: 'llama3' }];
    await page.waitForChanges();
    expect(page.root?.shadowRoot?.querySelector('.models-count')?.textContent?.trim()).toBe('1 Model');

    page.root!.models = Array.from({ length: 12 }, (_, idx) => ({ model: `model-${idx}` }));
    await page.waitForChanges();
    expect(page.root?.shadowRoot?.querySelector('.models-count')?.textContent?.trim()).toBe('12 Models');
  });

  it('opens Search Conversations modal on search button click and shortcut', async () => {
    const originalUserAgent = navigator.userAgent;
    Object.defineProperty(navigator, 'userAgentData', {
      configurable: true,
      value: { platform: 'macOS' },
    });
    initPlatformDetection();

    const page = await newSpecPage({
      components: [LocalMindSidebar, LocalMindSearchConversationsModal],
      html: '<localmind-sidebar></localmind-sidebar>',
    });

    const modal = page.root?.shadowRoot?.querySelector('localmind-search-conversations-modal') as HTMLLocalmindSearchConversationsModalElement;
    expect(modal.open).toBe(false);
    expect(page.root?.shadowRoot?.querySelector('.search-shortcut')?.textContent?.trim()).toBe('⌘ K');

    (page.root?.shadowRoot?.querySelector('.search-button') as HTMLButtonElement)?.click();
    await page.waitForChanges();
    expect(modal.open).toBe(true);

    await modal.hide();
    await page.waitForChanges();
    expect(modal.open).toBe(false);

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', metaKey: true }));
    await page.waitForChanges();
    expect(modal.open).toBe(true);

    Object.defineProperty(navigator, 'userAgentData', { configurable: true, value: undefined });
    Object.defineProperty(navigator, 'userAgent', { configurable: true, value: originalUserAgent });
  });

  it('emits modelsCardEvent when Models Manager button is clicked', async () => {
    const page = await newSpecPage({
      components: [LocalMindSidebar, LocalMindSearchConversationsModal],
      html: '<localmind-sidebar></localmind-sidebar>',
    });

    const listener = jest.fn();
    page.root?.addEventListener('modelsCardEvent', listener);

    (page.root?.shadowRoot?.querySelector('.models-button') as HTMLButtonElement)?.click();
    expect(listener).toHaveBeenCalledTimes(1);
  });
});
