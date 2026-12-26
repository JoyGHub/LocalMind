import { afterEach, describe, expect, it, jest } from '@jest/globals';
import { newSpecPage } from '@stencil/core/testing';
import { LocalMindAgentStatus } from './localmind-agent-status';

describe('localmind-agent-status', () => {
  afterEach(() => {
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

  it('does not play the enter animation on first render', async () => {
    const page = await newSpecPage({
      components: [LocalMindAgentStatus],
      html: '<localmind-agent-status></localmind-agent-status>',
    });
    const el = page.root as HTMLElement & {
      labelKey: string;
      label: Array<{ text: string; emphasis?: boolean }>;
      shimmer: boolean;
    };
    el.labelKey = 'thinking';
    el.label = [{ text: 'Thinking…' }];
    await page.waitForChanges();

    const current = el.shadowRoot!.querySelector('.layer.current')!;
    expect(current.classList.contains('enter')).toBe(false);
    expect(current.classList.contains('shimmer')).toBe(true);
    expect(el.shadowRoot!.querySelector('.layer.exit')).toBeNull();
    expect(el.shadowRoot!.querySelector('.sr-only')?.textContent).toBe('Thinking…');
  });

  it('updates text in place when labelKey does not change', async () => {
    const page = await newSpecPage({
      components: [LocalMindAgentStatus],
      html: '<localmind-agent-status></localmind-agent-status>',
    });
    const el = page.root as HTMLElement & {
      labelKey: string;
      label: Array<{ text: string; emphasis?: boolean }>;
      shimmer: boolean;
    };
    el.labelKey = 'tool:a1:0';
    el.label = [{ text: 'Generating image (12/20)…' }];
    await page.waitForChanges();

    el.label = [{ text: 'Generating image (13/20)…' }];
    await page.waitForChanges();

    expect(el.shadowRoot!.querySelector('.layer.exit')).toBeNull();
    expect(el.shadowRoot!.querySelector('.layer.current')?.classList.contains('enter')).toBe(false);
    expect(el.shadowRoot!.querySelector('.layer.current')?.textContent).toBe('Generating image (13/20)…');
  });

  it('swipes between two layers on key change and removes the outgoing layer after exit', async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask', 'requestAnimationFrame', 'cancelAnimationFrame'] });
    const page = await newSpecPage({
      components: [LocalMindAgentStatus],
      html: '<localmind-agent-status></localmind-agent-status>',
    });
    const el = page.root as HTMLElement & {
      labelKey: string;
      label: Array<{ text: string; emphasis?: boolean }>;
      shimmer: boolean;
    };
    el.labelKey = 'thinking';
    el.label = [{ text: 'Thinking…' }];
    await page.waitForChanges();

    jest.advanceTimersByTime(500);
    el.labelKey = 'tool:a1:0';
    el.label = [{ text: 'Running ' }, { text: 'Python', emphasis: true }, { text: '…' }];
    await page.waitForChanges();

    const exit = el.shadowRoot!.querySelector('.layer.exit');
    const current = el.shadowRoot!.querySelector('.layer.current');
    expect(exit?.textContent).toBe('Thinking…');
    expect(current?.textContent).toBe('Running Python…');
    expect(current?.classList.contains('enter')).toBe(true);
    expect(current?.querySelector('strong')?.textContent).toBe('Python');

    // Non-exit animations (e.g., shimmer) must not prematurely clear the outgoing layer
    exit?.dispatchEvent(Object.assign(new Event('animationend'), { animationName: 'shimmer' }));
    await page.waitForChanges();
    expect(el.shadowRoot!.querySelector('.layer.exit')).not.toBeNull();

    // Completing ticker-out immediately removes the outgoing layer
    exit?.dispatchEvent(Object.assign(new Event('animationend'), { animationName: 'ticker-out' }));
    await page.waitForChanges();
    expect(el.shadowRoot!.querySelector('.layer.exit')).toBeNull();
    page.rootInstance.disconnectedCallback();
  });

  it('queues rapid live key changes during dwell time and keeps only the latest label', async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask', 'requestAnimationFrame', 'cancelAnimationFrame'] });
    const page = await newSpecPage({
      components: [LocalMindAgentStatus],
      html: '<localmind-agent-status></localmind-agent-status>',
    });
    const el = page.root as HTMLElement & {
      labelKey: string;
      label: Array<{ text: string; emphasis?: boolean }>;
      shimmer: boolean;
    };
    el.labelKey = 'thinking';
    el.label = [{ text: 'Thinking…' }];
    await page.waitForChanges();

    jest.advanceTimersByTime(100);
    el.labelKey = 'tool:calc';
    el.label = [{ text: 'Calculating…' }];
    await page.waitForChanges();

    jest.advanceTimersByTime(50);
    el.labelKey = 'tool:search';
    el.label = [{ text: 'Searching…' }];
    await page.waitForChanges();

    expect(el.shadowRoot!.querySelector('.layer.current')?.textContent).toBe('Thinking…');

    jest.advanceTimersByTime(300);
    await page.waitForChanges();

    const current = el.shadowRoot!.querySelector('.layer.current');
    expect(current?.textContent).toBe('Searching…');
    expect(current?.classList.contains('shimmer')).toBe(true);
    expect(el.shadowRoot!.querySelector('.layer.exit')?.textContent).toBe('Thinking…');
    page.rootInstance.disconnectedCallback();
  });

  it('bypasses dwell delay immediately when transitioning to a done or paused state', async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask', 'requestAnimationFrame', 'cancelAnimationFrame'] });
    const page = await newSpecPage({
      components: [LocalMindAgentStatus],
      html: '<localmind-agent-status></localmind-agent-status>',
    });
    const el = page.root as HTMLElement & {
      labelKey: string;
      label: Array<{ text: string; emphasis?: boolean }>;
      shimmer: boolean;
    };
    el.labelKey = 'tool:search';
    el.label = [{ text: 'Searching…' }];
    el.shimmer = true;
    await page.waitForChanges();

    jest.advanceTimersByTime(100);
    el.labelKey = 'done:Waiting for approval';
    el.label = [{ text: 'Waiting for approval' }];
    el.shimmer = false;
    await page.waitForChanges();

    const current = el.shadowRoot!.querySelector('.layer.current');
    expect(current?.textContent).toBe('Waiting for approval');
    expect(current?.classList.contains('shimmer')).toBe(false);
    expect(el.shadowRoot!.querySelector('.layer.exit')?.textContent).toBe('Searching…');
    page.rootInstance.disconnectedCallback();
  });
});
