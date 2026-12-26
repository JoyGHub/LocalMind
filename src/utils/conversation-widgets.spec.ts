import { describe, expect, it } from '@jest/globals';
import type { Message, WidgetAttachment } from '../types/interfaces';
import {
  clampWidgetHeight,
  collectConversationWidgets,
  DEFAULT_WIDGET_HEIGHT,
  findWidgetInMessages,
  formatConversationWidgetsContext,
  MAX_WIDGET_HEIGHT,
  MIN_WIDGET_HEIGHT,
  sanitizeWidgetState,
} from './conversation-widgets';

function makeWidget(overrides: Partial<WidgetAttachment> = {}): WidgetAttachment {
  return {
    type: 'widget',
    id: overrides.id ?? 'w-1',
    title: overrides.title ?? 'Corner Comparator',
    html: overrides.html ?? '<div>demo</div>',
    ...overrides,
  };
}

describe('conversation-widgets', () => {
  it('preserves uncapped normal heights while enforcing min and runaway ceiling', () => {
    expect(clampWidgetHeight(undefined)).toBe(DEFAULT_WIDGET_HEIGHT);
    expect(clampWidgetHeight(50)).toBe(MIN_WIDGET_HEIGHT);
    expect(clampWidgetHeight(940)).toBe(940);
    expect(clampWidgetHeight(2000)).toBe(2000);
    expect(clampWidgetHeight(12000)).toBe(MAX_WIDGET_HEIGHT);
    expect(clampWidgetHeight(420.6)).toBe(421);
    expect(clampWidgetHeight('360')).toBe(360);
    expect(clampWidgetHeight('not-a-number')).toBe(DEFAULT_WIDGET_HEIGHT);
  });

  it('sanitizes widget state objects and rejects arrays, primitives, or oversized blobs', () => {
    expect(sanitizeWidgetState(null)).toBeUndefined();
    expect(sanitizeWidgetState([1, 2, 3])).toBeUndefined();
    expect(sanitizeWidgetState('hello')).toBeUndefined();

    const original = { radius: 42, k: 1.21, nested: { mode: 'apple' } };
    const sanitized = sanitizeWidgetState(original);
    expect(sanitized).toEqual(original);
    expect(sanitized).not.toBe(original);

    const huge = { payload: 'x'.repeat(20_000) };
    expect(sanitizeWidgetState(huge)).toBeUndefined();
  });

  it('collects widgets chronologically across messages and resolves them by widgetId', () => {
    const messages: Message[] = [
      { id: 'u1', role: 'user', content: 'compare corners', timestamp: 1 },
      {
        id: 'a1',
        role: 'assistant',
        content: 'Here you go',
        timestamp: 2,
        attachments: [
          { type: 'diagram', title: 'Flow', mermaidCode: 'graph TD; A-->B;' },
          makeWidget({ id: 'w-first', title: 'First Widget', initialState: { a: 1 }, state: { a: 5 } }),
        ],
      },
      {
        id: 'a2',
        role: 'assistant',
        content: 'Second',
        timestamp: 3,
        attachments: [makeWidget({ id: 'w-second', title: 'Second Widget', state: { b: true } })],
      },
    ];

    const index = collectConversationWidgets(messages);
    expect(index.entries).toHaveLength(2);
    expect(index.entries[0].refId).toBe('widget_1');
    expect(index.entries[0].state).toEqual({ a: 5 });
    expect(index.entries[1].refId).toBe('widget_2');
    expect(index.byWidgetId.get('w-second')?.title).toBe('Second Widget');

    const found = findWidgetInMessages(messages, 'w-first');
    expect(found?.message.id).toBe('a1');
    expect(found?.widget.title).toBe('First Widget');
    expect(findWidgetInMessages(messages, 'missing')).toBeUndefined();
  });

  it('formats widget context prioritizing newest widgets when exceeding budget', () => {
    const messages: Message[] = Array.from({ length: 12 }, (_, idx) => ({
      id: `a${idx}`,
      role: 'assistant',
      content: '',
      timestamp: idx + 1,
      attachments: [
        makeWidget({
          id: `w-${idx + 1}`,
          title: `Interactive Explorer ${idx + 1}`,
          state: { step: idx + 1, note: 'a'.repeat(80) },
        }),
      ],
    }));

    const { entries } = collectConversationWidgets(messages);
    const context = formatConversationWidgetsContext(entries, { maxChars: 650 });

    expect(context).toContain('widget_12: "Interactive Explorer 12" [most recent]');
    expect(context).toContain('omitted for brevity');
    expect(context).not.toContain('widget_1: "Interactive Explorer 1"');
  });

  it('returns empty string when conversation has no widgets', () => {
    expect(formatConversationWidgetsContext([])).toBe('');
  });
});
