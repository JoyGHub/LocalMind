import { describe, expect, it } from '@jest/globals';
import { appendMessagePart } from './message-parts';

describe('appendMessagePart', () => {
  it('preserves and sums durationMs when merging thinking parts', () => {
    const kept = appendMessagePart([{ type: 'thinking', content: 'First', durationMs: 1200 }], {
      type: 'thinking',
      content: ' part',
    });
    expect(kept).toEqual([{ type: 'thinking', content: 'First part', durationMs: 1200 }]);

    const summed = appendMessagePart(kept, { type: 'thinking', content: '\n\nSecond', durationMs: 800 });
    expect(summed).toEqual([{ type: 'thinking', content: 'First part\n\nSecond', durationMs: 2000 }]);
  });
});
