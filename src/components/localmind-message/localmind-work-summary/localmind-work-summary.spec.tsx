import { describe, expect, it, jest } from '@jest/globals';
import { newSpecPage } from '@stencil/core/testing';

const renderMarkdownMock = jest.fn((markdown: string, _options?: { plainCodeBlocks?: boolean }) => markdown);

jest.mock('../../../services/markdown.service', () => ({
  MarkdownService: { render: (markdown: string, options?: { plainCodeBlocks?: boolean }) => renderMarkdownMock(markdown, options) },
}));

import { LocalMindAgentStatus } from '../../localmind-agent-status/localmind-agent-status';
import { LocalMindCodeExecution } from '../localmind-code-execution/localmind-code-execution';
import { LocalMindFileInspection } from '../localmind-file-inspection/localmind-file-inspection';
import { LocalMindQuestionCard } from '../localmind-question-card/localmind-question-card';
import { LocalMindToolApprovalCard } from '../localmind-tool-approval-card/localmind-tool-approval-card';
import { LocalMindWorkSummary } from './localmind-work-summary';
import { WorkStep } from '../../../utils/workflow-view';
import { StatusPart } from '../../../utils/tool-status';
import { Message } from '../../../types/interfaces';

type WorkSummaryEl = HTMLElement & {
  steps: WorkStep[];
  isLive: boolean;
  liveLabel: StatusPart[];
  liveLabelKey: string;
  doneLabel: string;
  history: Message[];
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

  it('inlines a single completed thinking step without a nested toggle row', async () => {
    const page = await newSpecPage({
      components: [LocalMindWorkSummary, LocalMindAgentStatus],
      html: '<localmind-work-summary></localmind-work-summary>',
    });
    const el = page.root as WorkSummaryEl;
    el.steps = [{ kind: 'thinking', key: 'a1:0', content: 'Simple greeting.', durationMs: 2000, live: false }];
    el.isLive = false;
    el.doneLabel = 'Thought for 2s';
    await page.waitForChanges();

    const header = el.shadowRoot!.querySelector<HTMLButtonElement>('.work-header')!;
    const stepsInner = el.shadowRoot!.querySelector('.steps-inner')!;
    expect(stepsInner.classList.contains('is-single-thinking')).toBe(true);
    expect(stepsInner.querySelector('.step-row')).toBeNull();
    expect(stepsInner.querySelector('.thinking-detail')?.innerHTML).toBe('Simple greeting.');
    expect(header.getAttribute('aria-expanded')).toBe('false');

    header.click();
    await page.waitForChanges();

    expect(header.getAttribute('aria-expanded')).toBe('true');
    expect(el.shadowRoot!.querySelector('.steps-collapse')?.getAttribute('data-open')).toBe('true');
    expect(stepsInner.querySelector('.step-row')).toBeNull();
  });

  it('inlines a live single thinking step and switches to step rows when another step arrives', async () => {
    const page = await newSpecPage({
      components: [LocalMindWorkSummary, LocalMindAgentStatus],
      html: '<localmind-work-summary></localmind-work-summary>',
    });
    const el = page.root as WorkSummaryEl;
    el.steps = [{ kind: 'thinking', key: 'a1:0', content: 'Reasoning...', live: true }];
    el.isLive = true;
    el.liveLabelKey = 'thinking';
    el.liveLabel = [{ text: 'Thinking…' }];
    await page.waitForChanges();

    el.shadowRoot!.querySelector<HTMLButtonElement>('.work-header')!.click();
    await page.waitForChanges();

    let stepsInner = el.shadowRoot!.querySelector('.steps-inner')!;
    expect(stepsInner.classList.contains('is-single-thinking')).toBe(true);
    expect(stepsInner.querySelector('.step-row')).toBeNull();
    expect(stepsInner.querySelector('.thinking-detail')?.innerHTML).toBe('Reasoning...');

    const assistantMsg = { id: 'a1', role: 'assistant' as const, content: '', timestamp: 1 };
    el.steps = [
      { kind: 'thinking', key: 'a1:0', content: 'Reasoning...', durationMs: 1500, live: false },
      {
        kind: 'tool',
        key: 'a1:1',
        call: { function: { name: 'search_web', arguments: { query: 'test' } } },
        assistantMessage: assistantMsg,
        callIndex: 0,
        state: 'running',
      },
    ];
    await page.waitForChanges();

    stepsInner = el.shadowRoot!.querySelector('.steps-inner')!;
    expect(stepsInner.classList.contains('is-single-thinking')).toBe(false);
    expect(stepsInner.querySelectorAll('.step')).toHaveLength(2);
    expect(stepsInner.querySelector('.step-row')?.textContent).toContain('Thought for 2s');
  });

  it('keeps nested rows when there are multiple thinking-only steps', async () => {
    const page = await newSpecPage({
      components: [LocalMindWorkSummary, LocalMindAgentStatus],
      html: '<localmind-work-summary></localmind-work-summary>',
    });
    const el = page.root as WorkSummaryEl;
    el.steps = [
      { kind: 'thinking', key: 'a1:0', content: 'First thought', durationMs: 3000, live: false },
      { kind: 'thinking', key: 'a1:1', content: 'Second thought', durationMs: 4000, live: false },
    ];
    el.isLive = false;
    el.doneLabel = 'Thought for 7s';
    await page.waitForChanges();

    const stepsInner = el.shadowRoot!.querySelector('.steps-inner')!;
    expect(stepsInner.classList.contains('is-single-thinking')).toBe(false);
    const rows = stepsInner.querySelectorAll('.step-row');
    expect(rows).toHaveLength(2);
    expect(rows[0].textContent).toContain('Thought for 3s');
    expect(rows[1].textContent).toContain('Thought for 4s');
  });

  it('renders answered ask_user as a non-expandable step row and same-batch gated add_memory as expandable', async () => {
    const askCall = { function: { name: 'ask_user', arguments: { question: 'Color?', options: ['Option A', 'Option B'] } } };
    const searchCall = { function: { name: 'search_web', arguments: { query: 'cats' } } };
    const memoryCall = { function: { name: 'add_memory', arguments: { content: 'Likes cats' } } };
    const assistantMsg: Message = {
      id: 'a1',
      role: 'assistant',
      content: '',
      timestamp: 1,
      workflowId: 'wf-1',
      tool_calls: [askCall, searchCall, memoryCall],
    };
    const askMsg: Message = {
      id: 't-ask',
      role: 'tool',
      name: 'ask_user',
      content: JSON.stringify({ answer: 'Option A' }),
      timestamp: 2,
      workflowId: 'wf-1',
    };
    const searchMsg: Message = {
      id: 't-search',
      role: 'tool',
      name: 'search_web',
      content: JSON.stringify({ results: [{ url: 'https://example.com' }] }),
      timestamp: 3,
      workflowId: 'wf-1',
    };
    const memoryMsg: Message = {
      id: 't-mem',
      role: 'tool',
      name: 'add_memory',
      content: JSON.stringify({ status: 'saved', success: true }),
      timestamp: 4,
      workflowId: 'wf-1',
    };

    const page = await newSpecPage({
      components: [LocalMindWorkSummary, LocalMindAgentStatus, LocalMindQuestionCard, LocalMindToolApprovalCard],
      html: '<localmind-work-summary></localmind-work-summary>',
    });
    const el = page.root as WorkSummaryEl;
    el.history = [assistantMsg, askMsg, searchMsg, memoryMsg];
    el.steps = [
      { kind: 'tool', key: 'a1:0', call: askCall, assistantMessage: assistantMsg, callIndex: 0, resultMessage: askMsg, state: 'done' },
      { kind: 'tool', key: 'a1:1', call: searchCall, assistantMessage: assistantMsg, callIndex: 1, resultMessage: searchMsg, state: 'done' },
      { kind: 'tool', key: 'a1:2', call: memoryCall, assistantMessage: assistantMsg, callIndex: 2, resultMessage: memoryMsg, state: 'done' },
    ];
    el.doneLabel = 'Worked for 6s';
    await page.waitForChanges();

    const stepElements = el.shadowRoot!.querySelectorAll('.step');
    expect(stepElements).toHaveLength(3);
    expect(stepElements[0].querySelector('.step-row.static')?.textContent).toContain('Asked Color?');
    expect(stepElements[0].querySelector('.step-suffix.answered')?.textContent).toBe(' · Option A');
    expect(stepElements[0].querySelector('.step-row .chevron')).toBeNull();
    expect(stepElements[0].querySelector('localmind-question-card')).toBeNull();

    // add_memory ran after search_web in the same batch, so it must remain inspectable with a chevron
    expect(stepElements[2].querySelector('.step-row')?.textContent).toContain('Saved a memory');
    expect(stepElements[2].querySelector('.step-row .chevron')).not.toBeNull();
    expect(stepElements[2].querySelector('localmind-tool-approval-card')).not.toBeNull();
  });

  it('renders validation-failed ask_user steps as failed without an interactive question card', async () => {
    const failedAskCall = { function: { name: 'ask_user', arguments: { question: 'Color?', options: ['Only one'] } } };
    const assistantMsg: Message = {
      id: 'a-failed-ask',
      role: 'assistant',
      content: '',
      timestamp: 1,
      workflowId: 'wf-failed-ask',
      tool_calls: [failedAskCall],
    };
    const errorMsg: Message = {
      id: 't-failed-ask',
      role: 'tool',
      name: 'ask_user',
      content: JSON.stringify({ error: 'options must contain between 2 and 4 items.' }),
      timestamp: 2,
      workflowId: 'wf-failed-ask',
    };

    const page = await newSpecPage({
      components: [LocalMindWorkSummary, LocalMindAgentStatus, LocalMindQuestionCard],
      html: '<localmind-work-summary></localmind-work-summary>',
    });
    const el = page.root as WorkSummaryEl;
    el.history = [assistantMsg, errorMsg];
    el.steps = [
      {
        kind: 'tool',
        key: 'a-failed-ask:0',
        call: failedAskCall,
        assistantMessage: assistantMsg,
        callIndex: 0,
        resultMessage: errorMsg,
        state: 'failed',
      },
    ];
    el.doneLabel = 'Worked for 2s';
    await page.waitForChanges();

    const step = el.shadowRoot!.querySelector('.step')!;
    expect(step.querySelector('.step-suffix.failed')?.textContent).toBe(' · failed');
    expect(step.querySelector('localmind-question-card')).toBeNull();
    expect(step.querySelector('.step-row .chevron')).not.toBeNull();
    expect(step.querySelector('.tool-error-message')?.textContent).toBe('options must contain between 2 and 4 items.');
  });

  it('makes any failed tool step expandable and shows its failure reason', async () => {
    const readCall = { function: { name: 'read_document', arguments: { file_id: 'report.pdf' } } };
    const searchCall = { function: { name: 'search_web', arguments: { query: 'localmind' } } };
    const calcCall = { function: { name: 'calculator', arguments: { expression: '1/0' } } };
    const okSearchCall = { function: { name: 'search_web', arguments: { query: 'working' } } };
    const assistantMsg: Message = {
      id: 'a-fail',
      role: 'assistant',
      content: '',
      timestamp: 1,
      workflowId: 'wf-fail',
      tool_calls: [readCall, searchCall, calcCall, okSearchCall],
    };
    const readErrMsg: Message = {
      id: 't-read-err',
      role: 'tool',
      name: 'read_document',
      content: JSON.stringify({ status: 'error', message: 'PDF is encrypted and requires a password.' }),
      timestamp: 2,
      workflowId: 'wf-fail',
    };
    const searchErrMsg: Message = {
      id: 't-search-err',
      role: 'tool',
      name: 'search_web',
      content: JSON.stringify({ error: 'Search provider timed out.' }),
      timestamp: 3,
      workflowId: 'wf-fail',
    };
    const calcErrMsg: Message = {
      id: 't-calc-err',
      role: 'tool',
      name: 'calculator',
      content: JSON.stringify({ success: false }),
      timestamp: 4,
      workflowId: 'wf-fail',
    };
    const okSearchMsg: Message = {
      id: 't-search-ok',
      role: 'tool',
      name: 'search_web',
      content: JSON.stringify({ results: [] }),
      timestamp: 5,
      workflowId: 'wf-fail',
    };

    const page = await newSpecPage({
      components: [LocalMindWorkSummary, LocalMindAgentStatus],
      html: '<localmind-work-summary></localmind-work-summary>',
    });
    const el = page.root as WorkSummaryEl;
    el.history = [assistantMsg, readErrMsg, searchErrMsg, calcErrMsg, okSearchMsg];
    el.steps = [
      { kind: 'tool', key: 'a-fail:0', call: readCall, assistantMessage: assistantMsg, callIndex: 0, resultMessage: readErrMsg, state: 'failed' },
      { kind: 'tool', key: 'a-fail:1', call: searchCall, assistantMessage: assistantMsg, callIndex: 1, resultMessage: searchErrMsg, state: 'failed' },
      { kind: 'tool', key: 'a-fail:2', call: calcCall, assistantMessage: assistantMsg, callIndex: 2, resultMessage: calcErrMsg, state: 'failed' },
      { kind: 'tool', key: 'a-fail:3', call: okSearchCall, assistantMessage: assistantMsg, callIndex: 3, resultMessage: okSearchMsg, state: 'done' },
    ];
    el.doneLabel = 'Worked for 4s';
    await page.waitForChanges();

    el.shadowRoot!.querySelector<HTMLButtonElement>('.work-header')!.click();
    await page.waitForChanges();

    const stepElements = el.shadowRoot!.querySelectorAll('.step');
    expect(stepElements).toHaveLength(4);

    // Failed read_document is expandable and displays message
    const readRow = stepElements[0].querySelector<HTMLButtonElement>('button.step-row')!;
    expect(readRow).not.toBeNull();
    expect(readRow.querySelector('.chevron')).not.toBeNull();
    expect(stepElements[0].querySelector('.detail-collapse')?.getAttribute('data-open')).toBe('false');
    readRow.click();
    await page.waitForChanges();
    expect(stepElements[0].querySelector('.detail-collapse')?.getAttribute('data-open')).toBe('true');
    expect(stepElements[0].querySelector('.tool-error-message')?.textContent).toBe('PDF is encrypted and requires a password.');

    // Failed search_web displays error field
    expect(stepElements[1].querySelector('button.step-row .chevron')).not.toBeNull();
    expect(stepElements[1].querySelector('.tool-error-message')?.textContent).toBe('Search provider timed out.');

    // Failed tool without error/message text still expands with fallback text
    expect(stepElements[2].querySelector('button.step-row .chevron')).not.toBeNull();
    expect(stepElements[2].querySelector('.tool-error-message')?.textContent).toBe(
      'This tool call failed without returning an error message.',
    );

    // Successful search_web remains static (not expandable)
    expect(stepElements[3].querySelector('.step-row.static')).not.toBeNull();
    expect(stepElements[3].querySelector('.chevron')).toBeNull();
  });

  it('resolves real filenames and frame labels and makes only inspect_file steps expandable', async () => {
    const userMsg: Message = {
      id: 'u1',
      role: 'user',
      content: 'Analyze this video',
      timestamp: 1,
      stagedFiles: [
        {
          fileId: 'vid-abc',
          fileName: 'vid-abc.mp4',
          originalName: '2026-11-04-102730615.mp4',
          fileUrl: '/api/files/vid-abc.mp4',
          extension: 'mp4',
          mimeType: 'video/mp4',
          category: 'video',
          sizeBytes: 639_642,
        },
      ],
    };
    const inspectCall = { function: { name: 'inspect_file', arguments: { file_id: 'file_1' } } };
    const transcribeCall = { function: { name: 'transcribe_media', arguments: { file_id: 'file_1' } } };
    const extractCall = { function: { name: 'extract_video_frames', arguments: { file_id: 'file_1' } } };
    const ocrCall = { function: { name: 'extract_image_text', arguments: { image_id: 'img_1' } } };
    const reverseCall = { function: { name: 'reverse_image_search', arguments: { image_id: 'img_1' } } };

    const assistantMsg: Message = {
      id: 'a1',
      role: 'assistant',
      content: '',
      timestamp: 2,
      workflowId: 'wf-video',
      tool_calls: [inspectCall, transcribeCall, extractCall, ocrCall, reverseCall],
    };
    const inspectMsg: Message = {
      id: 't-inspect',
      role: 'tool',
      name: 'inspect_file',
      timestamp: 3,
      workflowId: 'wf-video',
      content: JSON.stringify({
        status: 'success',
        kind: 'video',
        id: 'file_1',
        originalName: '2026-11-04-102730615.mp4',
        extension: 'mp4',
        sizeBytes: 639_642,
        summary: 'MP4 video, 00:09.3, 360x640 @ 30.0 fps.',
        details: { formattedDuration: '00:09.3', hasAudio: true, hasEmbeddedSubtitles: false, videoStreams: [], audioStreams: [], subtitleStreams: [] },
      }),
    };
    const transcribeMsg: Message = {
      id: 't-transcribe',
      role: 'tool',
      name: 'transcribe_media',
      timestamp: 4,
      workflowId: 'wf-video',
      content: JSON.stringify({ status: 'success', id: 'file_1', originalName: '2026-11-04-102730615.mp4', content: '' }),
    };
    const framesMsg: Message = {
      id: 't-frames',
      role: 'tool',
      name: 'extract_video_frames',
      timestamp: 5,
      workflowId: 'wf-video',
      content: JSON.stringify({
        status: 'success',
        id: 'file_1',
        originalName: '2026-11-04-102730615.mp4',
        frames: [{ imageId: 'f1', fileName: 'f1.jpg', imageUrl: '/api/upscale/uploads/f1.jpg', formattedTime: '00:01.5' }],
      }),
    };
    const ocrMsg: Message = {
      id: 't-ocr',
      role: 'tool',
      name: 'extract_image_text',
      timestamp: 6,
      workflowId: 'wf-video',
      content: JSON.stringify({ status: 'success', imageId: 'img_1', text: 'SEPHORA' }),
    };
    const reverseMsg: Message = {
      id: 't-reverse',
      role: 'tool',
      name: 'reverse_image_search',
      timestamp: 7,
      workflowId: 'wf-video',
      content: JSON.stringify({ denied: true, message: 'User denied' }),
    };

    const page = await newSpecPage({
      components: [LocalMindWorkSummary, LocalMindAgentStatus, LocalMindFileInspection, LocalMindToolApprovalCard],
      html: '<localmind-work-summary></localmind-work-summary>',
    });
    const el = page.root as WorkSummaryEl;
    el.history = [userMsg, assistantMsg, inspectMsg, transcribeMsg, framesMsg, ocrMsg, reverseMsg];
    el.steps = [
      { kind: 'tool', key: 'a1:0', call: inspectCall, assistantMessage: assistantMsg, callIndex: 0, resultMessage: inspectMsg, state: 'done' },
      { kind: 'tool', key: 'a1:1', call: transcribeCall, assistantMessage: assistantMsg, callIndex: 1, resultMessage: transcribeMsg, state: 'done' },
      { kind: 'tool', key: 'a1:2', call: extractCall, assistantMessage: assistantMsg, callIndex: 2, resultMessage: framesMsg, state: 'done' },
      { kind: 'tool', key: 'a1:3', call: ocrCall, assistantMessage: assistantMsg, callIndex: 3, resultMessage: ocrMsg, state: 'done' },
      { kind: 'tool', key: 'a1:4', call: reverseCall, assistantMessage: assistantMsg, callIndex: 4, resultMessage: reverseMsg, state: 'denied' },
    ];
    el.doneLabel = 'Worked for 37s';
    await page.waitForChanges();

    el.shadowRoot!.querySelector<HTMLButtonElement>('.work-header')!.click();
    await page.waitForChanges();

    const stepElements = el.shadowRoot!.querySelectorAll('.step');
    expect(stepElements).toHaveLength(5);

    expect(stepElements[0].querySelector('.step-row')?.textContent).toContain('Inspected 2026-11-04-102730615.mp4');
    expect(stepElements[0].querySelector('.step-row .chevron')).not.toBeNull();

    expect(stepElements[1].querySelector('.step-row')?.textContent).toContain('Transcribed 2026-11-04-102730615.mp4');
    expect(stepElements[1].querySelector('.step-row .chevron')).toBeNull();

    expect(stepElements[2].querySelector('.step-row')?.textContent).toContain('Extracted frames from 2026-11-04-102730615.mp4');
    expect(stepElements[2].querySelector('.step-row .chevron')).toBeNull();

    expect(stepElements[3].querySelector('.step-row')?.textContent).toContain('Read text in frame at 00:01.5');
    expect(stepElements[3].querySelector('.step-row .chevron')).toBeNull();

    expect(stepElements[4].querySelector('.step-row')?.textContent).toContain('Searched the web for frame at 00:01.5 · denied');
    expect(stepElements[4].querySelector('.step-row .chevron')).not.toBeNull();

    // Expanding inspect_file shows tailored inspection metadata
    stepElements[0].querySelector<HTMLButtonElement>('.step-row')!.click();
    await page.waitForChanges();
    const inspectionEl = stepElements[0].querySelector('localmind-file-inspection');
    expect(inspectionEl?.shadowRoot?.textContent).toContain('MP4 video, 00:09.3, 360x640 @ 30.0 fps.');

    // Approval card for reverse_image_search also shows readable frame label instead of img_1
    const approvalCard = stepElements[4].querySelector('localmind-tool-approval-card');
    expect(approvalCard?.shadowRoot?.textContent).toContain('frame at 00:01.5');
    expect(approvalCard?.shadowRoot?.textContent).not.toContain('img_1');
  });

  it('renders thinking and intermediate text steps with plainCodeBlocks enabled', async () => {
    renderMarkdownMock.mockClear();
    const page = await newSpecPage({
      components: [LocalMindWorkSummary, LocalMindAgentStatus],
      html: '<localmind-work-summary></localmind-work-summary>',
    });
    const el = page.root as WorkSummaryEl;
    el.steps = [
      { kind: 'thinking', key: 'a1:0', content: '```py\nprint(1)\n```', durationMs: 1000, live: false },
      { kind: 'text', key: 'a1:1', content: 'Checking snippet:\n\n    const x = 1;' },
    ];
    el.doneLabel = 'Worked for 2s';
    await page.waitForChanges();

    expect(renderMarkdownMock).toHaveBeenCalledWith('```py\nprint(1)\n```', { plainCodeBlocks: true });
    expect(renderMarkdownMock).toHaveBeenCalledWith('Checking snippet:\n\n    const x = 1;', { plainCodeBlocks: true });
  });
});
