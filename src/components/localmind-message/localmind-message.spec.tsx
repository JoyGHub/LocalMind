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

import { LocalMindMessage } from './localmind-message';
import { LocalMindFullscreenDiagram } from './localmind-fullscreen-diagram/localmind-fullscreen-diagram';
import { LocalMindGeneratedImageCard } from './localmind-generated-image-card/localmind-generated-image-card';
import { LocalMindCodeExecution } from './localmind-code-execution/localmind-code-execution';
import { LocalMindDiagramCard } from './localmind-diagram-card/localmind-diagram-card';
import { LocalMindToolIndicator } from './localmind-tool-indicator/localmind-tool-indicator';
import { LocalMindUserMessageEdit } from './localmind-user-message-edit/localmind-user-message-edit';
import { renderDiagram } from '../../services/diagram.service';

describe('localmind-message', () => {
  it('associates a grouped ask-user card with the original assistant message', async () => {
    const searchCall = { function: { name: 'search_web', arguments: { query: 'logo palettes' } } };
    const askUserCall = { function: { name: 'ask_user', arguments: { question: 'Which colors?', options: ['Bright pink'] } } };
    const questionMessage = {
      id: 'assistant-question',
      role: 'assistant' as const,
      content: '',
      timestamp: 2,
      workflowId: 'workflow-1',
      tool_calls: [askUserCall],
    };
    const page = await newSpecPage({
      components: [LocalMindMessage, LocalMindQuestionCard],
      html: '<localmind-message></localmind-message>',
    });
    page.rootInstance.message = {
      id: 'assistant-first',
      role: 'assistant',
      content: 'Searching...',
      timestamp: 1,
      workflowId: 'workflow-1',
      tool_calls: [searchCall, askUserCall],
      parts: [{ type: 'tool_call', call: searchCall }, { type: 'tool_call', call: askUserCall }],
    };
    page.rootInstance.history = [
      {
        id: 'assistant-first',
        role: 'assistant',
        content: 'Searching...',
        timestamp: 1,
        workflowId: 'workflow-1',
        tool_calls: [searchCall],
      },
      questionMessage,
    ];
    await page.waitForChanges();

    const questionCard = page.root!.shadowRoot!.querySelector('localmind-question-card') as HTMLLocalmindQuestionCardElement;
    expect(questionCard.assistantMessage.id).toBe('assistant-question');
  });

  it('renders interleaved message parts in their original order', async () => {
    const page = await newSpecPage({
      components: [LocalMindMessage],
      html: '<localmind-message></localmind-message>',
    });
    page.rootInstance.message = {
      id: 'assistant-message',
      role: 'assistant',
      content: 'first answer second answer',
      timestamp: 0,
      parts: [
        { type: 'thinking', content: 'first thought' },
        { type: 'text', content: 'first answer' },
        { type: 'map', mapData: { center: [0, 0], userLocation: null, places: [] } },
        { type: 'thinking', content: 'second thought' },
        { type: 'text', content: 'second answer' },
      ],
    };
    await page.waitForChanges();

    const renderedOrder = Array.from(
      page.root!.shadowRoot!.querySelectorAll('.thinking-block, .assistant-response-content, .map-widgets'),
    ).map(element => {
      if (element.classList.contains('thinking-block')) return 'thinking';
      if (element.classList.contains('map-widgets')) return 'map';
      return 'text';
    });
    expect(renderedOrder).toEqual(['thinking', 'text', 'map', 'thinking', 'text']);
  });

  it('renders diagram attachments through Mermaid without changing Markdown rendering', async () => {
    const page = await newSpecPage({
      components: [LocalMindMessage, LocalMindDiagramCard, LocalMindFullscreenDiagram],
      html: '<localmind-message></localmind-message>',
    });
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
    const fullscreenDiagram = page.root!.shadowRoot!.querySelector('localmind-fullscreen-diagram') as (HTMLElement & { svg: string; diagramTitle: string }) | null;
    expect(fullscreenDiagram?.svg).toContain('<svg class="rendered-diagram"></svg>');
    expect(fullscreenDiagram?.diagramTitle).toBe('Service architecture');
    expect(fullscreenDiagram?.shadowRoot?.querySelector('.fullscreen-diagram svg.rendered-diagram')).not.toBeNull();
  });

  it('shows tool calls even when the assistant also returned text', async () => {
    const page = await newSpecPage({
      components: [LocalMindMessage, LocalMindToolIndicator],
      html: '<localmind-message></localmind-message>',
    });
    page.rootInstance.message = {
      id: 'assistant-message',
      role: 'assistant',
      content: 'I will look that up.',
      timestamp: 0,
      tool_calls: [{ function: { name: 'search_web', arguments: { query: 'example' } } }],
    };
    await page.waitForChanges();

    const indicator = page.root!.shadowRoot!.querySelector('localmind-tool-indicator')?.shadowRoot?.querySelector('.tool-indicator');
    expect(indicator?.textContent).toContain('Searching for example...');
    expect(indicator?.querySelector('strong')?.textContent).toBe('example');
    expect(indicator?.querySelector('sl-icon')?.getAttribute('name')).toBe('search');
  });

  it('formats tool arguments into clear status messages', async () => {
    const page = await newSpecPage({
      components: [LocalMindMessage, LocalMindToolIndicator],
      html: '<localmind-message></localmind-message>',
    });
    page.rootInstance.message = {
      id: 'assistant-message',
      role: 'assistant',
      content: '',
      timestamp: 0,
      tool_calls: [
        { function: { name: 'convert_units', arguments: { from_unit: 'km', to_unit: 'mi' } } },
        { function: { name: 'generate_pdf_report', arguments: { title: 'A guide to gardening' } } },
      ],
    };
    await page.waitForChanges();

    const indicators = Array.from(page.root!.shadowRoot!.querySelectorAll('localmind-tool-indicator')).map(el =>
      el.shadowRoot!.querySelector('.tool-indicator')!,
    );
    expect(indicators[0].textContent).toContain('Converting from km to mi...');
    expect(Array.from(indicators[0].querySelectorAll('strong')).map(element => element.textContent)).toEqual(['km', 'mi']);
    expect(indicators[1].textContent).toContain('Generating a PDF about A guide to gardening...');
    expect(indicators[1].querySelector('strong')?.textContent).toBe('A guide to gardening');
  });

  it('updates code execution output as progress messages arrive', async () => {
    const page = await newSpecPage({
      components: [LocalMindMessage, LocalMindCodeExecution],
      html: '<localmind-message></localmind-message>',
    });
    page.rootInstance.message = {
      id: 'assistant-message',
      role: 'assistant',
      content: '',
      timestamp: 0,
      workflowId: 'workflow-1',
      tool_calls: [{ function: { name: 'execute_code', arguments: { language: 'python', code: 'print("hello")' } } }],
    };
    page.rootInstance.executionMessages = [
      {
        id: 'tool-message',
        role: 'tool',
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
      },
    ];
    await page.waitForChanges();

    const codeExecution = page.root!.shadowRoot!.querySelector('localmind-code-execution')?.shadowRoot?.querySelector('.code-execution');
    expect(codeExecution?.hasAttribute('open')).toBe(true);
    expect(codeExecution?.textContent).toContain('Run Python');
    expect(codeExecution?.textContent).toContain('print("hello")');
    expect(codeExecution?.textContent).toContain('Output');
    expect(codeExecution?.textContent).not.toContain('stdout');
    expect(codeExecution?.textContent).toContain('hello');
    expect(codeExecution?.textContent).toContain('Execution in progress...');

    page.rootInstance.executionMessages = [
      {
        ...page.rootInstance.executionMessages[0],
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
      },
    ];
    await page.waitForChanges();

    expect(codeExecution?.textContent).toContain('hello world 🚀');
    expect(codeExecution?.textContent).not.toContain('stdout');
    expect(codeExecution?.textContent).toContain('Completed · 12 ms');
    expect(codeExecution?.textContent).toContain('Exit code: 0');
  });

  it('strips ANSI escape sequences from stderr and marks failed executions', async () => {
    const page = await newSpecPage({
      components: [LocalMindMessage, LocalMindCodeExecution],
      html: '<localmind-message></localmind-message>',
    });
    page.rootInstance.message = {
      id: 'assistant-message',
      role: 'assistant',
      content: '',
      timestamp: 0,
      workflowId: 'workflow-1',
      tool_calls: [{ function: { name: 'execute_code', arguments: { language: 'python', code: 'value = 1 / 0' } } }],
    };
    page.rootInstance.executionMessages = [
      {
        id: 'tool-message',
        role: 'tool',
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
      },
    ];
    await page.waitForChanges();

    const codeExecution = page.root!.shadowRoot!.querySelector('localmind-code-execution')?.shadowRoot?.querySelector('.code-execution');
    expect(codeExecution?.classList.contains('code-execution-failed')).toBe(true);
    expect(codeExecution?.textContent).toContain('stderr');
    expect(codeExecution?.textContent).not.toContain('Output');
    expect(codeExecution?.textContent).toContain('File "main.py", line 1, in <module>');
    expect(codeExecution?.textContent).toContain('ZeroDivisionError: division by zero');
    expect(codeExecution?.textContent).not.toContain('[35m');
    expect(codeExecution?.textContent).not.toContain('[0m');
    expect(codeExecution?.textContent).toContain('Failed (exit 1) · 45 ms');
    expect(codeExecution?.textContent).toContain('Exit code: 1');
  });

  it('renders clean failure status when execute_code fails without exit_code or duration_ms', async () => {
    const page = await newSpecPage({
      components: [LocalMindMessage, LocalMindCodeExecution],
      html: '<localmind-message></localmind-message>',
    });
    page.rootInstance.message = {
      id: 'assistant-message',
      role: 'assistant',
      content: '',
      timestamp: 0,
      workflowId: 'workflow-1',
      tool_calls: [{ function: { name: 'execute_code', arguments: { language: 'python', code: 'import time; time.sleep(20)' } } }],
    };
    page.rootInstance.executionMessages = [
      {
        id: 'tool-message',
        role: 'tool',
        name: 'execute_code',
        content: JSON.stringify({ error: 'network error', running: false }),
        timestamp: 0,
        workflowId: 'workflow-1',
      },
    ];
    await page.waitForChanges();

    const codeExecution = page.root!.shadowRoot!.querySelector('localmind-code-execution')?.shadowRoot?.querySelector('.code-execution');
    expect(codeExecution?.classList.contains('code-execution-failed')).toBe(true);
    expect(codeExecution?.classList.contains('code-execution-running')).toBe(false);
    expect(codeExecution?.textContent).toContain('network error');
    expect(codeExecution?.textContent).toContain('Execution failed');
    expect(codeExecution?.textContent).not.toContain('undefined');
    expect(codeExecution?.querySelector('.code-execution-badge')?.textContent?.trim()).toBe('Failed');
  });

  it('preserves user collapse state across execution updates', async () => {
    const page = await newSpecPage({
      components: [LocalMindMessage, LocalMindCodeExecution],
      html: '<localmind-message></localmind-message>',
    });
    page.rootInstance.message = {
      id: 'assistant-message',
      role: 'assistant',
      content: '',
      timestamp: 0,
      workflowId: 'workflow-1',
      tool_calls: [{ function: { name: 'execute_code', arguments: { language: 'python', code: 'print(1)' } } }],
    };
    await page.waitForChanges();

    const codeExecution = page.root!.shadowRoot!.querySelector('localmind-code-execution')!.shadowRoot!.querySelector('.code-execution')!;
    expect(codeExecution.hasAttribute('open')).toBe(true);

    codeExecution.dispatchEvent(new CustomEvent('sl-hide', { bubbles: true }));
    await page.waitForChanges();
    expect(codeExecution.hasAttribute('open')).toBe(false);

    page.rootInstance.executionMessages = [
      {
        id: 'tool-message',
        role: 'tool',
        name: 'execute_code',
        content: JSON.stringify({
          language: 'python',
          stdout: '1\n',
          stderr: '',
          exit_code: 0,
          success: true,
          error: null,
          duration_ms: 8,
          running: false,
        }),
        timestamp: 0,
        workflowId: 'workflow-1',
      },
    ];
    await page.waitForChanges();

    expect(codeExecution.hasAttribute('open')).toBe(false);
  });

  it('renders user-uploaded images as previews and shows Image-to-Image badge on edited results', async () => {
    const page = await newSpecPage({
      components: [LocalMindMessage, LocalMindGeneratedImageCard, LocalMindToolIndicator, LocalMindUserMessageEdit],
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

    page.rootInstance.message = {
      id: 'assistant-msg',
      role: 'assistant',
      content: 'Done.',
      timestamp: 1,
      tool_calls: [{ function: { name: 'generate_image', arguments: { prompt: 'watercolor cat', input_image: 'img_1' } } }],
      attachment: {
        type: 'generated-image',
        name: 'out.png',
        url: 'http://localhost:5000/api/image-gen/images/out.png',
        prompt: 'watercolor cat',
        modelName: 'SD Turbo',
        width: 512,
        height: 512,
        mode: 'img2img',
      },
    };
    await page.waitForChanges();

    const indicator = page.root!.shadowRoot!.querySelector('localmind-tool-indicator')?.shadowRoot?.querySelector('.tool-indicator');
    expect(indicator?.textContent).toContain('Editing img_1: watercolor cat...');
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
});
