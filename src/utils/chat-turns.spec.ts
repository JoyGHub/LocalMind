import { describe, expect, it } from '@jest/globals';
import { Message } from '../types/interfaces';
import {
  buildChatTurns,
  findActiveTurnId,
  formatTurnTimestamp,
  stripMarkdownForPreview,
  TurnGeometry,
} from './chat-turns';

function makeMessage(overrides: Partial<Message> & Pick<Message, 'id' | 'role'>): Message {
  return {
    content: '',
    timestamp: 1700000000000,
    ...overrides,
  };
}

describe('stripMarkdownForPreview', () => {
  it('strips headings, links, bold/italic, inline code, lists, and code fences into readable prose', () => {
    const md = [
      '## Summary',
      '',
      'Done — removed the **row hover** highlight in `localmind-message.css` and checked [docs](https://example.com).',
      '',
      '- First item',
      '- Second *italic* item',
      '',
      '```ts',
      'const ok = true;',
      '```',
    ].join('\n');

    expect(stripMarkdownForPreview(md)).toBe(
      'Summary Done — removed the row hover highlight in localmind-message.css and checked docs. First item Second italic item const ok = true;',
    );
  });

  it('truncates long responses with an ellipsis', () => {
    const longText = 'word '.repeat(80);
    const preview = stripMarkdownForPreview(longText);
    expect(preview.endsWith('…')).toBe(true);
    expect(preview.length).toBeLessThanOrEqual(241);
  });
});

describe('buildChatTurns', () => {
  it('pairs each user message with its following assistant message(s)', () => {
    const messages: Message[] = [
      makeMessage({ id: 'u1', role: 'user', content: 'First prompt', timestamp: 1000 }),
      makeMessage({ id: 'a1', role: 'assistant', content: 'First **answer**.', timestamp: 2000 }),
      makeMessage({ id: 'u2', role: 'user', content: 'Second prompt', timestamp: 3000 }),
      makeMessage({ id: 'a2', role: 'assistant', content: 'Part one.', timestamp: 4000 }),
      makeMessage({ id: 'a2b', role: 'assistant', content: 'Part two.', timestamp: 4500 }),
    ];

    const turns = buildChatTurns(messages);
    expect(turns).toHaveLength(2);

    expect(turns[0]).toEqual({
      id: 'u1',
      index: 0,
      targetMessageId: 'u1',
      messageIds: ['u1', 'a1'],
      promptPreview: 'First prompt',
      responsePreview: 'First answer.',
      responseIsPlaceholder: false,
      timestamp: 1000,
    });

    expect(turns[1]).toEqual({
      id: 'u2',
      index: 1,
      targetMessageId: 'u2',
      messageIds: ['u2', 'a2', 'a2b'],
      promptPreview: 'Second prompt',
      responsePreview: 'Part one. Part two.',
      responseIsPlaceholder: false,
      timestamp: 3000,
    });
  });

  it('provides clean fallbacks for attachment-only prompts and streaming or media-only replies', () => {
    const messages: Message[] = [
      makeMessage({
        id: 'u1',
        role: 'user',
        content: '',
        attachedFiles: [{ name: 'report.pdf', size: 1024, type: 'application/pdf' }],
        timestamp: 1000,
      }),
      makeMessage({
        id: 'a1',
        role: 'assistant',
        content: '',
        attachment: { type: 'diagram', title: 'Architecture', mermaidCode: 'graph TD; A-->B;' },
        timestamp: 2000,
      }),
      makeMessage({
        id: 'u2',
        role: 'user',
        content: '',
        images: ['data:image/png;base64,abc', 'data:image/png;base64,def'],
        timestamp: 3000,
      }),
      makeMessage({
        id: 'a2',
        role: 'assistant',
        content: '',
        timestamp: 4000,
      }),
    ];

    const turns = buildChatTurns(messages, { isGenerating: true });
    expect(turns[0].promptPreview).toBe('report.pdf');
    expect(turns[0].responsePreview).toBe('Diagram: Architecture');
    expect(turns[0].responseIsPlaceholder).toBe(true);

    expect(turns[1].promptPreview).toBe('2 attached images');
    expect(turns[1].responsePreview).toBe('Thinking…');
    expect(turns[1].responseIsPlaceholder).toBe(true);
  });

  it('ignores leading orphan assistant messages without a preceding user turn', () => {
    const messages: Message[] = [
      makeMessage({ id: 'a0', role: 'assistant', content: 'Orphan', timestamp: 500 }),
      makeMessage({ id: 'u1', role: 'user', content: 'Hello', timestamp: 1000 }),
    ];

    const turns = buildChatTurns(messages);
    expect(turns).toHaveLength(1);
    expect(turns[0].id).toBe('u1');
  });

  it('summarizes widget-only assistant replies using the widget title', () => {
    const messages: Message[] = [
      makeMessage({ id: 'u1', role: 'user', content: 'Show me a comparator', timestamp: 1000 }),
      makeMessage({
        id: 'a1',
        role: 'assistant',
        content: '',
        attachments: [
          {
            type: 'widget',
            id: 'w-turn-1',
            title: 'Continuous Corner Comparator',
            html: '<div>widget</div>',
          },
        ],
        timestamp: 2000,
      }),
    ];

    const turns = buildChatTurns(messages);
    expect(turns[0].responsePreview).toBe('Widget: Continuous Corner Comparator');
    expect(turns[0].responseIsPlaceholder).toBe(true);
  });
});

describe('formatTurnTimestamp', () => {
  it('formats same-day timestamps as time only', () => {
    const now = new Date(2026, 4, 15, 18, 0, 0).getTime();
    const ts = new Date(2026, 4, 15, 17, 34, 0).getTime();

    const formatted = formatTurnTimestamp(ts, now, 'en-US');
    expect(formatted).toMatch(/5:34\s*PM/i);
    expect(formatted).not.toContain('May');
  });

  it('includes month and day for earlier dates in the same year', () => {
    const now = new Date(2026, 4, 15, 18, 0, 0).getTime();
    const ts = new Date(2026, 4, 12, 9, 15, 0).getTime();

    const formatted = formatTurnTimestamp(ts, now, 'en-US');
    expect(formatted).toContain('May 12');
    expect(formatted).toMatch(/9:15\s*AM/i);
    expect(formatted).not.toContain('2026');
  });

  it('includes year for timestamps in a prior year', () => {
    const now = new Date(2026, 4, 15, 18, 0, 0).getTime();
    const ts = new Date(2025, 11, 25, 14, 5, 0).getTime();

    const formatted = formatTurnTimestamp(ts, now, 'en-US');
    expect(formatted).toContain('2025');
    expect(formatted).toContain('Dec 25');
  });

  it('returns empty string for invalid timestamps', () => {
    expect(formatTurnTimestamp(0)).toBe('');
    expect(formatTurnTimestamp(Number.NaN)).toBe('');
  });
});

describe('findActiveTurnId', () => {
  const geometries: TurnGeometry[] = [
    { id: 't1', top: -400, bottom: -50 },
    { id: 't2', top: -30, bottom: 260 },
    { id: 't3', top: 280, bottom: 720 },
    { id: 't4', top: 740, bottom: 1100 },
  ];

  it('returns null for empty list and single id for one turn', () => {
    expect(
      findActiveTurnId([], {
        containerTop: 0,
        containerHeight: 600,
        scrollTop: 0,
        scrollHeight: 600,
        clientHeight: 600,
      }),
    ).toBeNull();

    expect(
      findActiveTurnId([{ id: 't1', top: 0, bottom: 200 }], {
        containerTop: 0,
        containerHeight: 600,
        scrollTop: 0,
        scrollHeight: 600,
        clientHeight: 600,
      }),
    ).toBe('t1');
  });

  it('selects the last turn when content does not overflow', () => {
    expect(
      findActiveTurnId(geometries, {
        containerTop: 0,
        containerHeight: 600,
        scrollTop: 0,
        scrollHeight: 500,
        clientHeight: 600,
      }),
    ).toBe('t4');
  });

  it('selects the first turn when scrolled to the very top of a scrollable chat', () => {
    expect(
      findActiveTurnId(geometries, {
        containerTop: 0,
        containerHeight: 600,
        scrollTop: 0,
        scrollHeight: 2000,
        clientHeight: 600,
      }),
    ).toBe('t1');
  });

  it('selects the last turn when scrolled to the very bottom', () => {
    expect(
      findActiveTurnId(geometries, {
        containerTop: 0,
        containerHeight: 600,
        scrollTop: 1398,
        scrollHeight: 2000,
        clientHeight: 600,
      }),
    ).toBe('t4');
  });

  it('selects the turn crossing the upper-third anchor line during mid-chat scrolling', () => {
    // containerHeight = 600 -> anchorY = 0 + min(180, 180) = 180 -> crosses t2 (-30..260)
    expect(
      findActiveTurnId(geometries, {
        containerTop: 0,
        containerHeight: 600,
        scrollTop: 500,
        scrollHeight: 2000,
        clientHeight: 600,
      }),
    ).toBe('t2');

    // Shift geometry so t3 crosses 180
    const shifted: TurnGeometry[] = [
      { id: 't1', top: -700, bottom: -350 },
      { id: 't2', top: -330, bottom: 20 },
      { id: 't3', top: 40, bottom: 480 },
      { id: 't4', top: 500, bottom: 900 },
    ];
    expect(
      findActiveTurnId(shifted, {
        containerTop: 0,
        containerHeight: 600,
        scrollTop: 800,
        scrollHeight: 2000,
        clientHeight: 600,
      }),
    ).toBe('t3');
  });
});
