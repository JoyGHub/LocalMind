import { newSpecPage } from '@stencil/core/testing';
import { describe, expect, it, jest } from '@jest/globals';
import { LocalMindQuestionCard } from './localmind-question-card/localmind-question-card';

jest.mock('../../services/markdown.service', () => ({
  MarkdownService: { render: (markdown: string) => markdown },
}));

jest.mock('../../services/diagram.service', () => ({
  renderDiagram: jest.fn(async () => '<svg class="rendered-diagram"></svg>'),
  sanitizeDiagramSvg: jest.fn((svg: string) => svg),
}));

import { LocalMindAgentStatus } from '../localmind-agent-status/localmind-agent-status';
import { LocalMindMessage } from './localmind-message';
import { LocalMindGeneratedImageCard } from './localmind-generated-image-card/localmind-generated-image-card';
import { LocalMindCodeExecution } from './localmind-code-execution/localmind-code-execution';
import { LocalMindDiagramCard } from './localmind-diagram-card/localmind-diagram-card';
import { LocalMindWidgetCard } from './localmind-widget-card/localmind-widget-card';
import { LocalMindToolApprovalCard } from './localmind-tool-approval-card/localmind-tool-approval-card';
import { LocalMindUserMessageEdit } from './localmind-user-message-edit/localmind-user-message-edit';
import { LocalMindWorkSummary } from './localmind-work-summary/localmind-work-summary';
import { renderDiagram } from '../../services/diagram.service';

describe('localmind-message', () => {
  it('associates a grouped ask-user card with the original assistant message and keeps it outside work summary', async () => {
    const searchCall = { function: { name: 'search_web', arguments: { query: 'logo palettes' } } };
    const askUserCall = { function: { name: 'ask_user', arguments: { question: 'Which colors?', options: ['Bright pink'] } } };
    const firstMessage = {
      id: 'assistant-first',
      role: 'assistant' as const,
      content: 'Searching...',
      timestamp: 1,
      workflowId: 'workflow-1',
      tool_calls: [searchCall],
      parts: [{ type: 'tool_call' as const, call: searchCall }],
    };
    const questionMessage = {
      id: 'assistant-question',
      role: 'assistant' as const,
      content: '',
      timestamp: 2,
      workflowId: 'workflow-1',
      tool_calls: [askUserCall],
      parts: [{ type: 'tool_call' as const, call: askUserCall }],
    };
    const page = await newSpecPage({
      components: [LocalMindMessage, LocalMindQuestionCard, LocalMindWorkSummary, LocalMindAgentStatus],
      html: '<localmind-message></localmind-message>',
    });
    page.rootInstance.message = {
      ...firstMessage,
      tool_calls: [searchCall, askUserCall],
    };
    page.rootInstance.workflowMessages = [firstMessage, questionMessage];
    page.rootInstance.history = [firstMessage, questionMessage];
    await page.waitForChanges();

    const summary = page.root!.shadowRoot!.querySelector('localmind-work-summary');
    expect(summary).not.toBeNull();
    expect(summary!.shadowRoot!.querySelector('.steps-collapse')?.getAttribute('data-open')).toBe('false');
    const questionCard = page.root!.shadowRoot!.querySelector('localmind-question-card') as HTMLLocalmindQuestionCardElement;
    expect(questionCard).not.toBeNull();
    expect(questionCard.assistantMessage.id).toBe('assistant-question');
    expect(summary!.shadowRoot!.querySelector('localmind-question-card')).toBeNull();
  });

  it('moves thinking and intermediate text into work summary and keeps maps and final answer outside', async () => {
    const page = await newSpecPage({
      components: [LocalMindMessage, LocalMindWorkSummary, LocalMindAgentStatus],
      html: '<localmind-message></localmind-message>',
    });
    page.rootInstance.message = {
      id: 'assistant-message',
      role: 'assistant',
      content: 'first answer second answer',
      timestamp: 0,
      parts: [
        { type: 'thinking', content: 'first thought', durationMs: 3000 },
        { type: 'text', content: 'first answer' },
        { type: 'map', mapData: { center: [0, 0], userLocation: null, places: [] } },
        { type: 'thinking', content: 'second thought', durationMs: 4000 },
        { type: 'text', content: 'second answer' },
      ],
    };
    await page.waitForChanges();

    expect(page.root!.shadowRoot!.querySelector('.thinking-block')).toBeNull();
    const summary = page.root!.shadowRoot!.querySelector('localmind-work-summary')!;
    expect(summary).not.toBeNull();
    expect(summary.shadowRoot!.querySelector('localmind-agent-status')?.shadowRoot?.querySelector('.layer.current')?.textContent).toBe(
      'Thought for 7s',
    );
    expect(summary.shadowRoot!.querySelectorAll('.step')).toHaveLength(2);

    const answerOrder = Array.from(
      page.root!.shadowRoot!.querySelectorAll('.assistant-response-content, .map-widgets'),
    ).map(element => (element.classList.contains('map-widgets') ? 'map' : 'text'));
    expect(answerOrder).toEqual(['text', 'map', 'text']);
  });

  it('renders diagram attachments through Mermaid without changing Markdown rendering', async () => {
    const page = await newSpecPage({
      components: [LocalMindMessage, LocalMindDiagramCard],
      html: '<localmind-message></localmind-message>',
    });
    const fullscreenHandler = jest.fn<(event: Event) => void>();
    page.root!.addEventListener('fullscreenDiagramRequested', fullscreenHandler);
    page.rootInstance.message = {
      id: 'diagram-message',
      role: 'assistant',
      content: 'Here is the architecture.',
      timestamp: 0,
      attachment: {
        type: 'diagram',
        title: 'Service architecture',
        mermaidCode: 'flowchart LR\n  web --> api',
      },
    };
    await page.waitForChanges();
    await Promise.resolve();
    await page.waitForChanges();

    const diagramCard = page.root!.shadowRoot!.querySelector('localmind-diagram-card')!;
    expect(renderDiagram).toHaveBeenCalledWith('flowchart LR\n  web --> api', expect.any(String));
    expect(diagramCard.shadowRoot!.querySelector('.diagram-title')?.textContent).toBe('Service architecture');
    expect(diagramCard.shadowRoot!.querySelector('.diagram-render .rendered-diagram')).not.toBeNull();
    expect(diagramCard.shadowRoot!.querySelector('.diagram-source code')?.textContent).toBe('flowchart LR\n  web --> api');
    expect(page.root!.shadowRoot!.querySelector('.assistant-response-content')?.innerHTML).toBe('Here is the architecture.');
    expect(diagramCard.shadowRoot!.querySelector('[aria-label="View diagram fullscreen"]')).not.toBeNull();
    expect(diagramCard.shadowRoot!.querySelector('[aria-label="Download diagram as SVG"]')).not.toBeNull();

    diagramCard.shadowRoot!.querySelector<HTMLButtonElement>('[aria-label="View diagram fullscreen"]')!.click();
    await page.waitForChanges();
    expect(fullscreenHandler).toHaveBeenCalledTimes(1);
    expect((fullscreenHandler.mock.calls[0][0] as CustomEvent).detail).toEqual({
      svg: '<svg class="rendered-diagram"></svg>',
      title: 'Service architecture',
      fileName: 'Service architecture',
    });
    expect(page.root!.shadowRoot!.querySelector('localmind-fullscreen-diagram')).toBeNull();
  });

  it('shows tool calls inside work summary steps even when the assistant also returned preamble text', async () => {
    const page = await newSpecPage({
      components: [LocalMindMessage, LocalMindWorkSummary, LocalMindAgentStatus],
      html: '<localmind-message></localmind-message>',
    });
    const searchCall = { function: { name: 'search_web', arguments: { query: 'example' } } };
    const assistantMsg = {
      id: 'assistant-message',
      role: 'assistant' as const,
      content: 'I will look that up.',
      timestamp: 0,
      workflowId: 'wf-1',
      tool_calls: [searchCall],
      parts: [
        { type: 'text' as const, content: 'I will look that up.' },
        { type: 'tool_call' as const, call: searchCall },
      ],
    };
    const toolMsg = {
      id: 'tool-1',
      role: 'tool' as const,
      name: 'search_web',
      content: JSON.stringify({ results: [] }),
      timestamp: 1,
      workflowId: 'wf-1',
    };
    page.rootInstance.message = assistantMsg;
    page.rootInstance.workflowMessages = [assistantMsg, toolMsg];
    page.rootInstance.history = [assistantMsg, toolMsg];
    await page.waitForChanges();

    expect(page.root!.shadowRoot!.querySelector('.assistant-response-content')).toBeNull();
    const summary = page.root!.shadowRoot!.querySelector('localmind-work-summary')!;
    const rows = summary.shadowRoot!.querySelectorAll('.step');
    expect(rows).toHaveLength(2);
    expect(rows[0].textContent).toContain('I will look that up.');
    expect(rows[1].textContent).toContain('Searched for example');
    expect(rows[1].querySelector('strong')?.textContent).toBe('example');
  });

  it('formats tool arguments into past-tense step labels', async () => {
    const page = await newSpecPage({
      components: [LocalMindMessage, LocalMindWorkSummary, LocalMindAgentStatus],
      html: '<localmind-message></localmind-message>',
    });
    const msg = {
      id: 'assistant-message',
      role: 'assistant' as const,
      content: '',
      timestamp: 0,
      tool_calls: [
        { function: { name: 'convert_units', arguments: { from_unit: 'km', to_unit: 'mi' } } },
        { function: { name: 'generate_pdf_report', arguments: { title: 'A guide to gardening' } } },
      ],
    };
    page.rootInstance.message = msg;
    page.rootInstance.workflowMessages = [msg];
    page.rootInstance.history = [msg];
    await page.waitForChanges();

    const rows = Array.from(page.root!.shadowRoot!.querySelector('localmind-work-summary')!.shadowRoot!.querySelectorAll('.step-row'));
    expect(rows[0].textContent).toContain('Converted km to mi');
    expect(Array.from(rows[0].querySelectorAll('strong')).map(element => element.textContent)).toEqual(['km', 'mi']);
    expect(rows[1].textContent).toContain('Generated a PDF about A guide to gardening');
    expect(rows[1].querySelector('strong')?.textContent).toBe('A guide to gardening');
  });

  it('updates code execution output as progress messages arrive inside a step', async () => {
    const page = await newSpecPage({
      components: [LocalMindMessage, LocalMindWorkSummary, LocalMindAgentStatus, LocalMindCodeExecution],
      html: '<localmind-message></localmind-message>',
    });
    const assistantMsg = {
      id: 'assistant-message',
      role: 'assistant' as const,
      content: '',
      timestamp: 0,
      workflowId: 'workflow-1',
      tool_calls: [{ function: { name: 'execute_code', arguments: { language: 'python', code: 'print("hello")' } } }],
    };
    const runningToolMsg = {
      id: 'tool-message',
      role: 'tool' as const,
      name: 'execute_code',
      content: JSON.stringify({
        language: 'python',
        stdout: 'hello',
        stderr: '',
        exit_code: null,
        success: false,
        error: null,
        duration_ms: 0,
        running: true,
      }),
      timestamp: 0,
      workflowId: 'workflow-1',
    };
    page.rootInstance.message = assistantMsg;
    page.rootInstance.isWorkflowLive = true;
    page.rootInstance.workflowMessages = [assistantMsg, runningToolMsg];
    page.rootInstance.history = [assistantMsg, runningToolMsg];
    await page.waitForChanges();

    const summary = page.root!.shadowRoot!.querySelector('localmind-work-summary')!;
    const codeStep = summary.shadowRoot!.querySelector('localmind-code-execution')?.shadowRoot?.querySelector('.code-step');
    expect(codeStep).not.toBeNull();
    expect(codeStep?.textContent).toContain('print("hello")');
    expect(codeStep?.textContent).toContain('hello');
    expect(codeStep?.textContent).toContain('Running…');

    const completedToolMsg = {
      ...runningToolMsg,
      content: JSON.stringify({
        language: 'python',
        stdout: 'hello world 🚀',
        stderr: '',
        exit_code: 0,
        success: true,
        error: null,
        duration_ms: 12,
        running: false,
      }),
    };
    page.rootInstance.isWorkflowLive = false;
    page.rootInstance.workflowMessages = [assistantMsg, completedToolMsg];
    page.rootInstance.history = [assistantMsg, completedToolMsg];
    await page.waitForChanges();

    expect(codeStep?.textContent).toContain('hello world 🚀');
    expect(codeStep?.textContent).toContain('Exit code 0 · 12 ms');
  });

  it('strips ANSI escape sequences from stderr and marks failed executions', async () => {
    const page = await newSpecPage({
      components: [LocalMindMessage, LocalMindWorkSummary, LocalMindAgentStatus, LocalMindCodeExecution],
      html: '<localmind-message></localmind-message>',
    });
    const assistantMsg = {
      id: 'assistant-message',
      role: 'assistant' as const,
      content: '',
      timestamp: 0,
      workflowId: 'workflow-1',
      tool_calls: [{ function: { name: 'execute_code', arguments: { language: 'python', code: 'value = 1 / 0' } } }],
    };
    const toolMsg = {
      id: 'tool-message',
      role: 'tool' as const,
      name: 'execute_code',
      content: JSON.stringify({
        language: 'python',
        stdout: '',
        stderr:
          'Traceback (most recent call last):\r\n' +
          '  File \u001b[35m"main.py"\u001b[0m, line \u001b[35m1\u001b[0m, in \u001b[35m<module>\u001b[0m\r\n' +
          '    \u001b[31m1\u001b[0m\u001b[1;31m/\u001b[0m\u001b[31m0\u001b[0m\r\n' +
          '\u001b[1;35mZeroDivisionError\u001b[0m: \u001b[35mdivision by zero\u001b[0m\r\n',
        exit_code: 1,
        success: false,
        error: null,
        duration_ms: 45,
        running: false,
      }),
      timestamp: 0,
      workflowId: 'workflow-1',
    };
    page.rootInstance.message = assistantMsg;
    page.rootInstance.workflowMessages = [assistantMsg, toolMsg];
    page.rootInstance.history = [assistantMsg, toolMsg];
    await page.waitForChanges();

    const summary = page.root!.shadowRoot!.querySelector('localmind-work-summary')!;
    expect(summary.shadowRoot!.querySelector('.step-row')?.textContent).toContain('Ran Python · failed');

    const codeStep = summary.shadowRoot!.querySelector('localmind-code-execution')?.shadowRoot?.querySelector('.code-step');
    expect(codeStep?.classList.contains('is-failed')).toBe(true);
    expect(codeStep?.textContent).toContain('File "main.py", line 1, in <module>');
    expect(codeStep?.textContent).toContain('ZeroDivisionError: division by zero');
    expect(codeStep?.textContent).not.toContain('[35m');
    expect(codeStep?.textContent).not.toContain('[0m');
    expect(codeStep?.textContent).toContain('Exit code 1 · 45 ms');
  });

  it('renders clean failure status when execute_code fails without exit_code or duration_ms', async () => {
    const page = await newSpecPage({
      components: [LocalMindMessage, LocalMindWorkSummary, LocalMindAgentStatus, LocalMindCodeExecution],
      html: '<localmind-message></localmind-message>',
    });
    const assistantMsg = {
      id: 'assistant-message',
      role: 'assistant' as const,
      content: '',
      timestamp: 0,
      workflowId: 'workflow-1',
      tool_calls: [{ function: { name: 'execute_code', arguments: { language: 'python', code: 'import time; time.sleep(20)' } } }],
    };
    const toolMsg = {
      id: 'tool-message',
      role: 'tool' as const,
      name: 'execute_code',
      content: JSON.stringify({ error: 'network error', running: false }),
      timestamp: 0,
      workflowId: 'workflow-1',
    };
    page.rootInstance.message = assistantMsg;
    page.rootInstance.workflowMessages = [assistantMsg, toolMsg];
    page.rootInstance.history = [assistantMsg, toolMsg];
    await page.waitForChanges();

    const codeStep = page.root!.shadowRoot!.querySelector('localmind-work-summary')!.shadowRoot!.querySelector('localmind-code-execution')?.shadowRoot?.querySelector('.code-step');
    expect(codeStep?.classList.contains('is-failed')).toBe(true);
    expect(codeStep?.classList.contains('is-running')).toBe(false);
    expect(codeStep?.textContent).toContain('network error');
    expect(codeStep?.textContent).not.toContain('undefined');
    expect(codeStep?.querySelector('.code-step-footer')?.textContent?.trim()).toBe('Failed');
  });

  it('preserves user collapse state on pending card variant across updates', async () => {
    const page = await newSpecPage({
      components: [LocalMindMessage, LocalMindCodeExecution],
      html: '<localmind-message></localmind-message>',
    });
    const assistantMsg = {
      id: 'assistant-message',
      role: 'assistant' as const,
      content: '',
      timestamp: 0,
      workflowId: 'workflow-1',
      tool_calls: [{ function: { name: 'execute_code', arguments: { language: 'python', code: 'print(1)' } } }],
    };
    page.rootInstance.message = assistantMsg;
    page.rootInstance.workflowMessages = [assistantMsg];
    page.rootInstance.history = [assistantMsg];
    await page.waitForChanges();

    const codeExecution = page.root!.shadowRoot!.querySelector('localmind-code-execution')!.shadowRoot!.querySelector('.code-execution')!;
    expect(codeExecution.hasAttribute('open')).toBe(true);

    codeExecution.dispatchEvent(new CustomEvent('sl-hide', { bubbles: true }));
    await page.waitForChanges();
    expect(codeExecution.hasAttribute('open')).toBe(false);

    page.rootInstance.isHovered = true;
    await page.waitForChanges();
    expect(codeExecution.hasAttribute('open')).toBe(false);
  });

  it('renders user-uploaded images as previews and shows Image-to-Image badge on edited results', async () => {
    const page = await newSpecPage({
      components: [LocalMindMessage, LocalMindGeneratedImageCard, LocalMindWorkSummary, LocalMindAgentStatus, LocalMindUserMessageEdit],
      html: '<localmind-message></localmind-message>',
    });
    page.rootInstance.message = {
      id: 'user-msg',
      role: 'user',
      content: 'Make this watercolor',
      timestamp: 0,
      images: ['iVBORw0KGgo='],
      attachedFiles: [
        { name: 'cat.png', size: 1024, type: 'image/png' },
        { name: 'notes.txt', size: 256, type: 'text/plain' },
      ],
    };
    await page.waitForChanges();

    const userImgs = page.root!.shadowRoot!.querySelectorAll('.user-attached-image');
    expect(userImgs).toHaveLength(1);
    expect(userImgs[0].getAttribute('src')).toBe('data:image/png;base64,iVBORw0KGgo=');
    const fileCards = page.root!.shadowRoot!.querySelectorAll('.file-card.read-only');
    expect(fileCards).toHaveLength(1);
    expect(fileCards[0].textContent).toContain('notes.txt');

    const assistantMsg = {
      id: 'assistant-msg',
      role: 'assistant' as const,
      content: 'Done.',
      timestamp: 1,
      tool_calls: [{ function: { name: 'generate_image', arguments: { prompt: 'watercolor cat', input_image: 'img_1' } } }],
      attachment: {
        type: 'generated-image' as const,
        name: 'out.png',
        url: 'http://localhost:5000/api/image-gen/images/out.png',
        prompt: 'watercolor cat',
        modelName: 'SD Turbo',
        width: 512,
        height: 512,
        mode: 'img2img' as const,
      },
    };
    page.rootInstance.message = assistantMsg;
    page.rootInstance.workflowMessages = [assistantMsg];
    page.rootInstance.history = [assistantMsg];
    await page.waitForChanges();

    const stepRow = page.root!.shadowRoot!.querySelector('localmind-work-summary')!.shadowRoot!.querySelector('.step-row');
    expect(stepRow?.textContent).toContain('Edited img_1');
    const imageCard = page.root!.shadowRoot!.querySelector('localmind-generated-image-card');
    expect(imageCard).not.toBeNull();
    const modeBadge = imageCard!.shadowRoot!.querySelector('.generated-image-mode-badge');
    expect(modeBadge?.textContent).toBe('Image-to-Image');
  });

  it('applies the highlighted class for matched search jump targets', async () => {
    const page = await newSpecPage({
      components: [LocalMindMessage],
      html: '<localmind-message></localmind-message>',
    });
    page.rootInstance.message = {
      id: 'user-msg',
      role: 'user',
      content: 'Cooking pasta tips',
      timestamp: 0,
    };
    page.rootInstance.highlighted = true;
    await page.waitForChanges();
    expect(page.root!.shadowRoot!.querySelector('.user-message')?.classList.contains('highlighted')).toBe(true);

    page.rootInstance.message = {
      id: 'assistant-msg',
      role: 'assistant',
      content: 'Boil salted water first.',
      timestamp: 1,
    };
    await page.waitForChanges();
    expect(page.root!.shadowRoot!.querySelector('.assistant-message')?.classList.contains('highlighted')).toBe(true);
  });

  it('emits fullscreenImageRequested instead of rendering the viewer inside the message', async () => {
    const page = await newSpecPage({
      components: [LocalMindMessage],
      html: '<localmind-message></localmind-message>',
    });
    const handler = jest.fn<(event: Event) => void>();
    page.root!.addEventListener('fullscreenImageRequested', handler);

    page.rootInstance.message = {
      id: 'user-msg',
      role: 'user',
      content: '',
      timestamp: 0,
      images: ['iVBORw0KGgo='],
      attachedFiles: [{ name: 'cat.png', size: 1024, type: 'image/png' }],
    };
    await page.waitForChanges();

    page.root!.shadowRoot!.querySelector<HTMLImageElement>('.user-attached-image')!.click();
    await page.waitForChanges();

    expect(handler).toHaveBeenCalledTimes(1);
    expect((handler.mock.calls[0][0] as CustomEvent).detail).toEqual({
      src: 'data:image/png;base64,iVBORw0KGgo=',
      alt: 'cat.png',
      fileName: 'cat.png',
    });
    expect(page.root!.shadowRoot!.querySelector('localmind-fullscreen-image')).toBeNull();
  });

  it('preserves line breaks in user message content', async () => {
    const page = await newSpecPage({
      components: [LocalMindMessage],
      html: '<localmind-message></localmind-message>',
    });
    const multilinePrompt = 'Test only the following tool calls:\nask_user\nget_world_time\nsearch_web';
    page.rootInstance.message = {
      id: 'user-multiline',
      role: 'user',
      content: multilinePrompt,
      timestamp: 0,
    };
    await page.waitForChanges();

    const paragraph = page.root!.shadowRoot!.querySelector('.user-message p');
    expect(paragraph).not.toBeNull();
    expect(paragraph!.textContent).toBe(multilinePrompt);
  });

  it('folds answered ask_user into work summary and propagates same-batch untrusted warnings without duplicating add_memory warning', async () => {
    const searchCall = { function: { name: 'search_web', arguments: { query: 'cats' } } };
    const execCall = { function: { name: 'execute_code', arguments: { language: 'python', code: 'print(1)' } } };
    const memoryCall = { function: { name: 'add_memory', arguments: { content: 'Cat fact' } } };
    const askCall = { function: { name: 'ask_user', arguments: { question: 'Color?', options: ['Red'] } } };

    const assistantMsg = {
      id: 'a-batch',
      role: 'assistant' as const,
      content: '',
      timestamp: 1,
      workflowId: 'wf-batch',
      tool_calls: [askCall, searchCall, execCall, memoryCall],
    };
    const askToolMsg = {
      id: 't-ask',
      role: 'tool' as const,
      name: 'ask_user',
      content: JSON.stringify({ answer: 'Red' }),
      timestamp: 2,
      workflowId: 'wf-batch',
    };
    const searchToolMsg = {
      id: 't-search',
      role: 'tool' as const,
      name: 'search_web',
      content: JSON.stringify({ results: [{ url: 'https://example.com' }] }),
      timestamp: 3,
      workflowId: 'wf-batch',
    };

    const page = await newSpecPage({
      components: [LocalMindMessage, LocalMindQuestionCard, LocalMindWorkSummary, LocalMindAgentStatus, LocalMindCodeExecution, LocalMindToolApprovalCard],
      html: '<localmind-message></localmind-message>',
    });
    page.rootInstance.message = assistantMsg;
    page.rootInstance.workflowMessages = [assistantMsg, askToolMsg, searchToolMsg];
    page.rootInstance.history = [assistantMsg, askToolMsg, searchToolMsg];
    await page.waitForChanges();

    // Answered ask_user is folded inside work-summary, not pinned outside
    expect(page.root!.shadowRoot!.querySelector('.interactive-call-item localmind-question-card')).toBeNull();
    const summary = page.root!.shadowRoot!.querySelector('localmind-work-summary')!;
    expect(summary.shadowRoot!.querySelector('localmind-question-card')).not.toBeNull();

    // Pending execute_code receives untrusted warning from same-batch search_web
    const codeCard = page.root!.shadowRoot!.querySelector<HTMLElement>('localmind-code-execution')!;
    expect(codeCard).not.toBeNull();
    expect(codeCard.shadowRoot!.querySelector('.approval-warning')?.textContent).toContain('fetched web content');

    // Now resolve execute_code so add_memory becomes pending
    const execToolMsg = {
      id: 't-exec',
      role: 'tool' as const,
      name: 'execute_code',
      content: JSON.stringify({ language: 'python', stdout: '1', stderr: '', exit_code: 0, success: true, duration_ms: 5, running: false }),
      timestamp: 4,
      workflowId: 'wf-batch',
    };
    page.rootInstance.workflowMessages = [assistantMsg, askToolMsg, searchToolMsg, execToolMsg];
    page.rootInstance.history = [assistantMsg, askToolMsg, searchToolMsg, execToolMsg];
    await page.waitForChanges();

    const approvalCard = page.root!.shadowRoot!.querySelector<HTMLElement>('localmind-tool-approval-card')!;
    expect(approvalCard).not.toBeNull();
    const warningText = approvalCard.shadowRoot!.querySelector('.approval-warning')?.textContent ?? '';
    expect(warningText).toContain('fetched web content');
    expect(warningText).not.toContain('Untrusted content in conversation');
  });

  it('renders interactive widget attachments outside work-summary and shows actions for widget-only replies', async () => {
    const page = await newSpecPage({
      components: [LocalMindMessage, LocalMindWidgetCard],
      html: '<localmind-message></localmind-message>',
    });
    page.rootInstance.isWritingAnswer = false;
    page.rootInstance.message = {
      id: 'widget-only-msg',
      role: 'assistant',
      content: '',
      timestamp: 1,
      attachments: [
        {
          type: 'widget',
          id: 'w-msg-1',
          title: 'Spline Playground',
          html: '<canvas></canvas>',
        },
      ],
    };
    await page.waitForChanges();

    const widgetCard = page.root!.shadowRoot!.querySelector('localmind-widget-card');
    expect(widgetCard).not.toBeNull();
    expect(widgetCard!.shadowRoot!.querySelector('.widget-title')?.textContent).toBe('Spline Playground');
    expect(page.root!.shadowRoot!.querySelector('localmind-message-actions')).not.toBeNull();
  });
});
