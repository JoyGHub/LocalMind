import { describe, expect, it } from '@jest/globals';
import {
  buildMessageDisplayText,
  ConversationSearchService,
  formatSearchRelativeTime,
} from './conversation-search.service';
import type { Conversation, Message, Project } from '../types/interfaces';

function makeConversation(overrides: Partial<Conversation> & { id: string; name: string }): Conversation {
  return {
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000,
    isTemporary: false,
    projectId: null,
    ...overrides,
  };
}

function makeMessage(overrides: Partial<Message> & { id: string; conversationId: string; role: 'user' | 'assistant' | 'tool'; content: string }): Message {
  return {
    timestamp: 1_700_000_000_000,
    ...overrides,
  };
}

describe('ConversationSearchService', () => {
  const projects: Project[] = [
    { id: 'proj-cooking', name: 'Cooking', createdAt: 1, updatedAt: 1 },
    { id: 'proj-tools', name: 'Tools', createdAt: 1, updatedAt: 1 },
  ];

  const baseNow = new Date('2026-12-25T12:00:00Z').getTime();

  it('ranks title matches above project and body matches, and attaches project names', () => {
    const service = new ConversationSearchService();
    service.buildIndexFromCorpus({
      projects,
      conversations: [
        makeConversation({ id: 'c-body', name: 'Weekend Plans', updatedAt: baseNow - 1000 }),
        makeConversation({ id: 'c-project', name: 'Meal Prep Ideas', projectId: 'proj-cooking', updatedAt: baseNow - 2000 }),
        makeConversation({ id: 'c-title', name: 'Italian Cooking Recipes', projectId: 'proj-cooking', updatedAt: baseNow - 3000 }),
      ],
      messages: [
        makeMessage({ id: 'm1', conversationId: 'c-body', role: 'user', content: 'I might try cooking soup on Sunday.' }),
        makeMessage({ id: 'm2', conversationId: 'c-project', role: 'assistant', content: 'Here is a simple meal plan.' }),
        makeMessage({ id: 'm3', conversationId: 'c-title', role: 'assistant', content: 'Fresh pasta takes only minutes.' }),
      ],
    }, 1);

    const res = service.searchSync('cooking', 50, baseNow);
    expect(res.isRecentList).toBe(false);
    expect(res.results.map(r => r.conversationId)).toEqual(['c-title', 'c-project', 'c-body']);
    expect(res.results[0].projectName).toBe('Cooking');
    expect(res.results[0].titleSegments.some(s => s.highlight && s.text.toLowerCase() === 'cooking')).toBe(true);
    expect(res.results[1].projectSegments.some(s => s.highlight && s.text.toLowerCase() === 'cooking')).toBe(true);
    // Title/project-only matches provide a preview snippet without falsely flagging a message jump target.
    expect(res.results[0].messageId).toBeNull();
    expect(res.results[0].displayMessageId).toBeNull();
    expect(res.results[0].snippetSegments.length).toBeGreaterThan(0);
    // Body match sets messageId and highlights the matched word.
    expect(res.results[2].messageId).toBe('m1');
    expect(res.results[2].snippetSegments.some(s => s.highlight && s.text.toLowerCase() === 'cooking')).toBe(true);
  });

  it('supports prefix matching and typo-tolerant fuzzy matching', () => {
    const service = new ConversationSearchService();
    service.buildIndexFromCorpus({
      projects: [],
      conversations: [
        makeConversation({ id: 'c1', name: 'Batch Cooking', updatedAt: baseNow - 1000 }),
        makeConversation({ id: 'c2', name: 'Python Automation', updatedAt: baseNow - 2000 }),
      ],
      messages: [
        makeMessage({ id: 'm1', conversationId: 'c1', role: 'assistant', content: 'Batch cooking on Sundays saves hours.' }),
        makeMessage({ id: 'm2', conversationId: 'c2', role: 'user', content: 'Write a python script for reminders.' }),
      ],
    }, 1);

    // Prefix: cook -> cooking
    const prefixRes = service.searchSync('cook', 50, baseNow);
    expect(prefixRes.results.map(r => r.conversationId)).toEqual(['c1']);
    expect(prefixRes.results[0].snippetSegments.some(s => s.highlight && s.text.toLowerCase() === 'cooking')).toBe(true);

    // Fuzzy transposition: pytohn -> python
    const fuzzyRes = service.searchSync('pytohn', 50, baseNow);
    expect(fuzzyRes.results.map(r => r.conversationId)).toEqual(['c2']);
    expect(fuzzyRes.results[0].titleSegments.some(s => s.highlight && s.text.toLowerCase() === 'python')).toBe(true);
  });

  it('enforces quoted phrases and boosts full multi-word coverage', () => {
    const service = new ConversationSearchService();
    service.buildIndexFromCorpus({
      projects: [],
      conversations: [
        makeConversation({ id: 'c-both', name: 'Pasta Tips', updatedAt: baseNow - 1000 }),
        makeConversation({ id: 'c-only-one', name: 'Baking Notes', updatedAt: baseNow }),
      ],
      messages: [
        makeMessage({ id: 'm1', conversationId: 'c-both', role: 'assistant', content: 'Cook pasta until it is al dente for best texture.' }),
        makeMessage({ id: 'm2', conversationId: 'c-only-one', role: 'assistant', content: 'Keep flour and yeast in a cool spot. al is short for aluminum.' }),
      ],
    }, 1);

    const phraseRes = service.searchSync('"al dente"', 50, baseNow);
    expect(phraseRes.results.map(r => r.conversationId)).toEqual(['c-both']);
    expect(phraseRes.results[0].snippetSegments.some(s => s.highlight && s.text.toLowerCase() === 'al dente')).toBe(true);

    const multiRes = service.searchSync('pasta dente', 50, baseNow);
    expect(multiRes.results[0].conversationId).toBe('c-both');
  });

  it('detects matches inside fenced code blocks and inline code, and supports symbol queries', () => {
    const service = new ConversationSearchService();
    service.buildIndexFromCorpus({
      projects,
      conversations: [
        makeConversation({ id: 'c-code', name: 'Python Timer Script', projectId: 'proj-tools', updatedAt: baseNow - 1000 }),
        makeConversation({ id: 'c-prose', name: 'Cooking Tips', updatedAt: baseNow - 2000 }),
        makeConversation({ id: 'c-cpp', name: 'Systems Chat', updatedAt: baseNow - 3000 }),
      ],
      messages: [
        makeMessage({
          id: 'm-code',
          conversationId: 'c-code',
          role: 'assistant',
          content: 'Here is the helper:\n```python\ndef start_kitchen_timer():\n  return "cooking"\n```',
        }),
        makeMessage({
          id: 'm-prose',
          conversationId: 'c-prose',
          role: 'assistant',
          content: 'Start cooking by boiling salted water.',
        }),
        makeMessage({
          id: 'm-cpp',
          conversationId: 'c-cpp',
          role: 'user',
          content: 'Should I learn C++ or Rust for audio plugins?',
        }),
      ],
    }, 1);

    const res = service.searchSync('cooking', 50, baseNow);
    const codeResult = res.results.find(r => r.conversationId === 'c-code');
    const proseResult = res.results.find(r => r.conversationId === 'c-prose');
    expect(codeResult?.isCodeMatch).toBe(true);
    expect(proseResult?.isCodeMatch).toBe(false);

    const cppRes = service.searchSync('c++', 50, baseNow);
    expect(cppRes.results.map(r => r.conversationId)).toEqual(['c-cpp']);

    // Subtoken matching inside snake_case identifier.
    const snakeRes = service.searchSync('kitchen', 50, baseNow);
    expect(snakeRes.results[0].conversationId).toBe('c-code');
    expect(snakeRes.results[0].isCodeMatch).toBe(true);
  });

  it('excludes temporary chats, thinking blocks, tool messages, and hiddenContext', () => {
    const service = new ConversationSearchService();
    service.buildIndexFromCorpus({
      projects: [],
      conversations: [
        makeConversation({ id: 'c-temp', name: 'Secret Temporary Chat', isTemporary: true }),
        makeConversation({ id: 'c-saved', name: 'Normal Chat' }),
      ],
      messages: [
        makeMessage({ id: 'm-temp', conversationId: 'c-temp', role: 'user', content: 'quasar secret' }),
        makeMessage({
          id: 'm-saved',
          conversationId: 'c-saved',
          role: 'assistant',
          content: 'Visible answer only.',
          thinking: 'hiddenreasoningtoken',
          hiddenContext: 'hiddencontexttoken',
          parts: [
            { type: 'thinking', content: 'hiddenpartthought' },
            { type: 'text', content: 'Visible answer only.' },
          ],
        }),
        makeMessage({
          id: 'm-tool',
          conversationId: 'c-saved',
          role: 'tool',
          content: 'hiddentooloutput',
        }),
      ],
    }, 1);

    expect(service.searchSync('quasar').results).toHaveLength(0);
    expect(service.searchSync('hiddenreasoningtoken').results).toHaveLength(0);
    expect(service.searchSync('hiddencontexttoken').results).toHaveLength(0);
    expect(service.searchSync('hiddenpartthought').results).toHaveLength(0);
    expect(service.searchSync('hiddentooloutput').results).toHaveLength(0);
    expect(service.searchSync('visible').results.map(r => r.conversationId)).toEqual(['c-saved']);
  });

  it('resolves displayMessageId to the first displayable assistant message in a workflow', () => {
    const service = new ConversationSearchService();
    service.buildIndexFromCorpus({
      projects: [],
      conversations: [makeConversation({ id: 'c1', name: 'Tool Chat' })],
      messages: [
        makeMessage({ id: 'a-first', conversationId: 'c1', role: 'assistant', content: 'Checking...', timestamp: 100, workflowId: 'wf-1' }),
        makeMessage({ id: 'a-second', conversationId: 'c1', role: 'assistant', content: 'Found saffron risotto recipe.', timestamp: 200, workflowId: 'wf-1' }),
      ],
    }, 1);

    const res = service.searchSync('saffron', 50, baseNow);
    expect(res.results[0].messageId).toBe('a-second');
    expect(res.results[0].displayMessageId).toBe('a-first');
  });

  it('returns recent conversations sorted by updatedAt when query is empty', () => {
    const service = new ConversationSearchService();
    service.buildIndexFromCorpus({
      projects,
      conversations: [
        makeConversation({ id: 'c-old', name: 'Old Chat', updatedAt: baseNow - 86_400_000 * 5 }),
        makeConversation({ id: 'c-new', name: 'New Chat', projectId: 'proj-cooking', updatedAt: baseNow - 60_000 }),
      ],
      messages: [
        makeMessage({ id: 'm1', conversationId: 'c-new', role: 'user', content: 'Hello there' }),
      ],
    }, 1);

    const res = service.searchSync('   ', 50, baseNow);
    expect(res.isRecentList).toBe(true);
    expect(res.results.map(r => r.conversationId)).toEqual(['c-new', 'c-old']);
    expect(res.results[0].projectName).toBe('Cooking');
    expect(res.results[0].snippetSegments.map(s => s.text).join('')).toBe('Hello there');
    expect(res.results[0].messageId).toBeNull();
  });

  it('highlights accented Unicode text accurately without offset drift', () => {
    const service = new ConversationSearchService();
    service.buildIndexFromCorpus({
      projects: [],
      conversations: [makeConversation({ id: 'c1', name: 'Café Guide' })],
      messages: [makeMessage({ id: 'm1', conversationId: 'c1', role: 'assistant', content: 'Try the crème brûlée at Café Lumière.' })],
    }, 1);

    const res = service.searchSync('cafe', 50, baseNow);
    expect(res.results).toHaveLength(1);
    expect(res.results[0].titleSegments.filter(s => s.highlight).map(s => s.text)).toEqual(['Café']);
    expect(res.results[0].snippetSegments.filter(s => s.highlight).map(s => s.text)).toEqual(['Café']);
  });

  it('formats relative times clearly and builds clean code ranges', () => {
    expect(formatSearchRelativeTime(baseNow - 20_000, baseNow)).toBe('Just now');
    expect(formatSearchRelativeTime(baseNow - 2 * 3_600_000, baseNow)).toBe('2 hours ago');
    expect(formatSearchRelativeTime(baseNow - 86_400_000, baseNow)).toBe('Yesterday');
    expect(formatSearchRelativeTime(baseNow - 3 * 86_400_000, baseNow)).toBe('3 days ago');
    expect(formatSearchRelativeTime(new Date('2026-10-12T10:00:00Z').getTime(), baseNow)).toBe('Oct 12');

    const parsed = buildMessageDisplayText('Use `foo()` inside:\n```ts\nconst bar = 1;\n```\nDone.');
    expect(parsed.displayText).toBe('Use foo() inside: const bar = 1; Done.');
    expect(parsed.codeRanges.length).toBe(2);
    expect(parsed.displayText.slice(parsed.codeRanges[0][0], parsed.codeRanges[0][1])).toBe('foo()');
    expect(parsed.displayText.slice(parsed.codeRanges[1][0], parsed.codeRanges[1][1])).toBe('const bar = 1;');
  });

  it('indexes and searches 500 conversations efficiently', () => {
    const conversations: Conversation[] = [];
    const messages: Message[] = [];

    for (let i = 0; i < 500; i++) {
      const id = `conv-${i}`;
      conversations.push(makeConversation({ id, name: `Conversation ${i} topic ${i % 17}`, updatedAt: baseNow - i * 10_000 }));
      for (let j = 0; j < 20; j++) {
        messages.push(
          makeMessage({
            id: `${id}-m-${j}`,
            conversationId: id,
            role: j % 2 === 0 ? 'user' : 'assistant',
            timestamp: baseNow - i * 10_000 + j,
            content: i === 321 && j === 10
              ? 'Needle saffron risotto technique with arborio rice.'
              : `Sample discussion about architecture database indexing query planning iteration ${j} in chat ${i}.`,
          }),
        );
      }
    }

    const service = new ConversationSearchService();
    const indexStart = performance.now();
    service.buildIndexFromCorpus({ projects: [], conversations, messages }, 1);
    const indexDuration = performance.now() - indexStart;

    const searchStart = performance.now();
    const res = service.searchSync('saffron risotto', 50, baseNow);
    const searchDuration = performance.now() - searchStart;

    expect(res.results[0].conversationId).toBe('conv-321');
    expect(indexDuration).toBeLessThan(2000);
    expect(searchDuration).toBeLessThan(200);
  });
});
