import { newSpecPage } from '@stencil/core/testing';
import { describe, expect, it, jest } from '@jest/globals';
import { LocalMindDiffCard } from './localmind-diff-card';
import type { DiffAttachment } from '../../../types/interfaces';

describe('localmind-diff-card', () => {
  const sampleDiff: DiffAttachment = {
    type: 'diff',
    id: 'diff-1',
    title: 'Config diff',
    beforeLabel: 'old.json',
    afterLabel: 'new.json',
    before: '{\n  "port": 3000,\n  "debug": false\n}\n',
    after: '{\n  "port": 5000,\n  "debug": true,\n  "host": "127.0.0.1"\n}\n',
    language: 'json',
    viewMode: 'split',
    additions: 3,
    deletions: 2,
    hunkCount: 1,
    isIdentical: false,
  };

  it('renders split view by default and switches to unified view on toggle', async () => {
    const page = await newSpecPage({
      components: [LocalMindDiffCard],
      html: '<localmind-diff-card></localmind-diff-card>',
    });

    page.rootInstance.diff = sampleDiff;
    await page.waitForChanges();

    const root = page.root!.shadowRoot!;
    expect(root.querySelector('.diff-title')?.textContent).toBe('Config diff');
    expect(root.querySelector('.diff-stat-pill.is-add')?.textContent).toBe('+3');
    expect(root.querySelector('.diff-stat-pill.is-remove')?.textContent).toBe('-2');
    expect(root.querySelector('.diff-table.is-split')).not.toBeNull();
    expect(root.querySelector('.diff-column-headers')).not.toBeNull();

    const buttons = Array.from(root.querySelectorAll('.diff-toggle-btn')) as HTMLButtonElement[];
    const unifiedBtn = buttons.find(btn => btn.textContent?.trim() === 'Unified')!;
    unifiedBtn.click();
    await page.waitForChanges();

    expect(root.querySelector('.diff-table.is-unified')).not.toBeNull();
    expect(root.querySelector('.diff-column-headers')).toBeNull();
  });

  it('emits fullscreenDiffRequested with active viewMode when expand is clicked', async () => {
    const page = await newSpecPage({
      components: [LocalMindDiffCard],
      html: '<localmind-diff-card></localmind-diff-card>',
    });

    page.rootInstance.diff = sampleDiff;
    await page.waitForChanges();

    const onFullscreen = jest.fn();
    page.root!.addEventListener('fullscreenDiffRequested', onFullscreen);

    const expandBtn = page.root!.shadowRoot!.querySelector('button[aria-label="View diff fullscreen"]') as HTMLButtonElement;
    expandBtn.click();

    expect(onFullscreen).toHaveBeenCalledTimes(1);
    expect((onFullscreen.mock.calls[0][0] as CustomEvent).detail).toEqual({
      diff: sampleDiff,
      viewMode: 'split',
    });
  });

  it('renders identical state cleanly without split/unified toggle', async () => {
    const page = await newSpecPage({
      components: [LocalMindDiffCard],
      html: '<localmind-diff-card></localmind-diff-card>',
    });

    page.rootInstance.diff = {
      ...sampleDiff,
      id: 'diff-same',
      after: sampleDiff.before,
      additions: 0,
      deletions: 0,
      hunkCount: 0,
      isIdentical: true,
    };
    await page.waitForChanges();

    const root = page.root!.shadowRoot!;
    expect(root.querySelector('.diff-empty-state')?.textContent).toContain('No differences');
    expect(root.querySelector('.diff-view-toggle')).toBeNull();
  });
});
