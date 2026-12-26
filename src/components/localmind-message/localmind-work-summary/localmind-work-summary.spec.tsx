import { describe, expect, it, jest } from '@jest/globals';
import { newSpecPage } from '@stencil/core/testing';

jest.mock('../../../services/markdown.service', () => ({
  MarkdownService: { render: (markdown: string) => markdown },
}));

import { LocalMindAgentStatus } from '../../localmind-agent-status/localmind-agent-status';
import { LocalMindCodeExecution } from '../localmind-code-execution/localmind-code-execution';
import { LocalMindWorkSummary } from './localmind-work-summary';
import { WorkStep } from '../../../utils/workflow-view';
import { StatusPart } from '../../../utils/tool-status';

type WorkSummaryEl = HTMLElement & {
  steps: WorkStep[];
  isLive: boolean;
  liveLabel: StatusPart[];
  liveLabelKey: string;
  doneLabel: string;
};

describe('localmind-work-summary', () => {
  it('starts collapsed and toggles steps when clicking the header', async () => {
    const execCall = { function: { name: 'execute_code', arguments: { language: 'python', code: 'print(1)' } } };
    const assistantMsg = { id: 'a1', role: 'assistant' as const, content: '', timestamp: 1, tool_calls: [execCall] };
    const toolMsg = {
      id: 't1',
      role: 'tool' as const,
      name: 'execute_code',
      content: JSON.stringify({ language: 'python', stdout: '1\n', stderr: '', exit_code: 0, success: true, duration_ms: 41, running: false }),
      timestamp: 2,
    };

    const page = await newSpecPage({
      components: [LocalMindWorkSummary, LocalMindAgentStatus, LocalMindCodeExecution],
      html: '<localmind-work-summary></localmind-work-summary>',
    });
    const el = page.root as WorkSummaryEl;
    el.steps = [
      { kind: 'thinking', key: 'a1:0', content: 'Let me think', durationMs: 7000, live: false },
      { kind: 'tool', key: 'a1:1', call: execCall, assistantMessage: assistantMsg, callIndex: 0, resultMessage: toolMsg, state: 'done' },
      {
        kind: 'tool',
        key: 'a1:2',
        call: { function: { name: 'search_web', arguments: { query: 'ramen tokyo' } } },
        assistantMessage: assistantMsg,
        callIndex: 1,
        state: 'done',
      },
    ];
    el.isLive = false;
    el.doneLabel = 'Worked for 18s';
    await page.waitForChanges();

    const header = el.shadowRoot!.querySelector<HTMLButtonElement>('.work-header')!;
    const collapse = el.shadowRoot!.querySelector('.steps-collapse')!;
    expect(header.getAttribute('aria-expanded')).toBe('false');
    expect(collapse.getAttribute('data-open')).toBe('false');
    expect(header.querySelector('localmind-agent-status')?.shadowRoot?.querySelector('.layer.current')?.textContent).toBe('Worked for 18s');

    header.click();
    await page.waitForChanges();

    expect(header.getAttribute('aria-expanded')).toBe('true');
    expect(collapse.getAttribute('data-open')).toBe('true');

    const stepElements = el.shadowRoot!.querySelectorAll('.step');
    expect(stepElements).toHaveLength(3);
    expect(stepElements[0].querySelector('.step-row')?.textContent).toContain('Thought for 7s');
    expect(stepElements[0].querySelector('.step-row .chevron')).not.toBeNull();
    expect(stepElements[1].querySelector('.step-row')?.textContent).toContain('Ran Python');
    expect(stepElements[1].querySelector('.step-row .chevron')).not.toBeNull();
    expect(stepElements[2].querySelector('.step-row')?.textContent).toContain('Searched for ramen tokyo');
    expect(stepElements[2].querySelector('.step-row .chevron')).toBeNull();

    // Expanding Ran Python renders compact code-step block
    stepElements[1].querySelector<HTMLButtonElement>('.step-row')!.click();
    await page.waitForChanges();
    const codeStep = stepElements[1].querySelector('localmind-code-execution')?.shadowRoot?.querySelector('.code-step');
    expect(codeStep).not.toBeNull();
    expect(codeStep?.textContent).toContain('print(1)');
    expect(codeStep?.textContent).toContain('Exit code 0 · 41 ms');
  });

  it('shows live label and hides chevron when there are no steps yet', async () => {
    const page = await newSpecPage({
      components: [LocalMindWorkSummary, LocalMindAgentStatus],
      html: '<localmind-work-summary></localmind-work-summary>',
    });
    const el = page.root as WorkSummaryEl;
    el.steps = [];
    el.isLive = true;
    el.liveLabelKey = 'thinking';
    el.liveLabel = [{ text: 'Thinking…' }];
    await page.waitForChanges();

    const header = el.shadowRoot!.querySelector('.work-header')!;
    expect(header.querySelector('.chevron')).toBeNull();
    expect(header.querySelector('localmind-agent-status')?.shadowRoot?.querySelector('.layer.current')?.textContent).toBe('Thinking…');
  });

  it('shows failed, timed out, and denied suffixes on tool steps', async () => {
    const assistantMsg = { id: 'a1', role: 'assistant' as const, content: '', timestamp: 1 };
    const page = await newSpecPage({
      components: [LocalMindWorkSummary, LocalMindAgentStatus],
      html: '<localmind-work-summary></localmind-work-summary>',
    });
    const el = page.root as WorkSummaryEl;
    el.steps = [
      {
        kind: 'tool',
        key: 'a1:0',
        call: { function: { name: 'execute_code', arguments: { language: 'python' } } },
        assistantMessage: assistantMsg,
        callIndex: 0,
        state: 'failed',
        timedOut: true,
      },
      {
        kind: 'tool',
        key: 'a1:1',
        call: { function: { name: 'search_web', arguments: { query: 'x' } } },
        assistantMessage: assistantMsg,
        callIndex: 1,
        state: 'failed',
      },
      {
        kind: 'tool',
        key: 'a1:2',
        call: { function: { name: 'execute_code', arguments: { language: 'javascript' } } },
        assistantMessage: assistantMsg,
        callIndex: 2,
        state: 'denied',
      },
    ];
    el.doneLabel = 'Worked for 3s';
    await page.waitForChanges();

    const rows = el.shadowRoot!.querySelectorAll('.step-row');
    expect(rows[0].textContent).toContain('Ran Python · timed out');
    expect(rows[1].textContent).toContain('Searched for x · failed');
    expect(rows[2].textContent).toContain('Ran JavaScript · denied');
  });
});
