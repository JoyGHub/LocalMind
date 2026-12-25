import { describe, expect, it, jest } from '@jest/globals';
import { h } from '@stencil/core';
import { newSpecPage } from '@stencil/core/testing';

jest.mock('../../../services/markdown.service', () => ({
  MarkdownService: { render: (markdown: string) => `<p>${markdown}</p>` },
}));

import type { Message } from '../../../types/interfaces';
import { LocalMindCompactionDivider } from './localmind-compaction-divider';

const sampleCompaction: Message = {
  id: 'compact-1',
  role: 'system',
  content: 'User Goal: Build compaction.',
  timestamp: 1000,
  isCompactionSummary: true,
  compaction: {
    upToMessageId: 'a2',
    compactedMessageCount: 6,
    keptRecentMessageCount: 2,
    originalTokens: 6400,
    summaryTokens: 640,
    model: 'deepseek-v3.1:cloud',
    isCloudModel: true,
    cost: {
      totalUsd: 0.0042,
      inputUsd: 0.003,
      cachedInputUsd: 0,
      outputUsd: 0.0012,
      cacheSavingsUsd: 0,
      uncachedInputTokens: 3000,
      cachedInputTokens: 0,
      outputTokens: 600,
      isEstimated: false,
      pricingSnapshot: { inputPerMillion: 1, outputPerMillion: 2, source: 'bundled' },
    },
    createdAt: 1000,
    trigger: 'auto',
  },
};

describe('localmind-compaction-divider', () => {
  it('expands to show summary metadata and emits undoCompactionRequested', async () => {
    const page = await newSpecPage({
      components: [LocalMindCompactionDivider],
      template: () => <localmind-compaction-divider message={sampleCompaction}></localmind-compaction-divider>,
    });
    const undoSpy = jest.fn();
    page.root!.addEventListener('undoCompactionRequested', undoSpy);
    await page.waitForChanges();

    const shadow = page.root!.shadowRoot!;
    const pill = shadow.querySelector<HTMLButtonElement>('.divider-pill')!;
    expect(pill.textContent).toContain('Auto-compacted');
    expect(pill.textContent).toContain('6 messages summarized');
    expect(shadow.querySelector('.summary-card')).toBeNull();

    pill.click();
    await page.waitForChanges();

    const card = shadow.querySelector('.summary-card')!;
    expect(card).not.toBeNull();
    expect(card.textContent).toContain('deepseek-v3.1:cloud');
    expect(card.textContent).toContain('−90%');
    expect(card.textContent).toContain('User Goal: Build compaction.');
    expect(card.textContent).toContain('$0.0042');

    const undoBtn = shadow.querySelector<HTMLElement>('sl-button.undo-btn')!;
    undoBtn.click();
    expect(undoSpy).toHaveBeenCalledTimes(1);
    expect((undoSpy.mock.calls[0][0] as CustomEvent<string>).detail).toBe('compact-1');
  });
});
