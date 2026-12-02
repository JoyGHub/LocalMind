import { afterEach, describe, expect, it, jest } from '@jest/globals';

const mockState: any = {
  activeConversationId: 'conv-1',
  activeProjectId: null,
  activeProjectSources: [],
  isTemporaryChat: false,
  activeMessages: [],
};

jest.mock('../store/store', () => ({
  __esModule: true,
  default: mockState,
  storeService: {
    updateMessageInUI: jest.fn((id: string, updates: any) => {
      mockState.activeMessages = mockState.activeMessages.map((msg: any) => (msg.id === id ? { ...msg, ...updates } : msg));
    }),
    pushMessageToUI: jest.fn((msg: any) => {
      mockState.activeMessages = [...mockState.activeMessages, msg];
    }),
    commitMessageToDB: jest.fn(async () => {}),
  },
}));
jest.mock('./alert.service', () => ({
  Alert: { error: jest.fn(), success: jest.fn() },
}));
jest.mock('nanoid', () => ({ nanoid: () => 'test-id' }));
jest.mock('./tools', () => ({
  getOllamaToolsSchema: () => [
    {
      type: 'function',
      function: { name: 'search_web', description: 'search', parameters: { type: 'object', properties: {}, required: [] } },
    },
    {
      type: 'function',
      function: { name: 'generate_image', description: 'gen', parameters: { type: 'object', properties: {}, required: [] } },
    },
    {
      type: 'function',
      function: { name: 'upscale_image', description: 'upscale', parameters: { type: 'object', properties: {}, required: [] } },
    },
  ],
}));
jest.mock('./settings.service', () => ({
  settingsState: {
    instructions: [],
    readMemories: false,
    saveMemories: false,
    imageGenEnabled: true,
    upscalerEnabled: false,
    temperature: 0.8,
    top_p: 0.9,
    top_k: 40,
    contextWindow: 4096,
    maxTokens: 1024,
  },
}));

import { Alert } from './alert.service';
import { storeService } from '../store/store';
import { settingsState } from './settings.service';
import { ChatService } from './chat.service';
import { ollamaService } from './ollama.service';
import { toolService } from './tool.service';

describe('ChatService.readChatStream', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('keeps thinking, text, and tool calls in stream order', async () => {
    const updates = jest.spyOn(storeService, 'updateMessageInUI').mockImplementation(() => {});
    const events = [
      { message: { thinking: 'first thought' } },
      { message: { content: 'first answer' } },
      { message: { thinking: 'second thought' } },
      { message: { content: 'second answer' } },
      {
        message: {
          tool_calls: [{ function: { name: 'search_web', arguments: { query: 'example' } } }],
        },
      },
    ];
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(events.map(event => `data: ${JSON.stringify(event)}\n\n`).join('')));
        controller.close();
      },
    });

    const chatService = new ChatService();
    jest.spyOn(chatService, 'scrollToBottom').mockImplementation(() => {});
    await chatService.readChatStream(stream, 'assistant-message');

    const lastUpdate = updates.mock.calls[updates.mock.calls.length - 1][1];
    expect(lastUpdate.parts).toEqual([
      { type: 'thinking', content: 'first thought' },
      { type: 'text', content: 'first answer' },
      { type: 'thinking', content: 'second thought' },
      { type: 'text', content: 'second answer' },
      { type: 'tool_call', call: { function: { name: 'search_web', arguments: { query: 'example' } } } },
    ]);
  });
});

describe('ChatService.executeWorkflow image-to-image context', () => {
  afterEach(() => {
    jest.restoreAllMocks();
    mockState.activeMessages = [];
  });

  it('strips raw images for non-vision tool models while passing image IDs and image tools', async () => {
    mockState.activeMessages = [
      {
        id: 'user-1',
        conversationId: 'conv-1',
        role: 'user',
        content: 'Make this watercolor',
        timestamp: 1,
        images: ['iVBORw0KGgo='],
        attachedFiles: [{ name: 'sketch.png', size: 1024, type: 'image/png' }],
      },
    ];

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(
          new TextEncoder().encode(`data: ${JSON.stringify({ message: { content: 'All done.' }, done: true })}\n\n`),
        );
        controller.close();
      },
    });
    const chatSpy = jest.spyOn(ollamaService, 'chat').mockResolvedValue(stream);
    jest.spyOn(storeService, 'pushMessageToUI').mockImplementation((msg: any) => {
      mockState.activeMessages = [...mockState.activeMessages, msg];
    });
    jest.spyOn(storeService, 'updateMessageInUI').mockImplementation((id: string, updates: any) => {
      mockState.activeMessages = mockState.activeMessages.map((msg: any) => (msg.id === id ? { ...msg, ...updates } : msg));
    });
    const chatService = new ChatService();
    jest.spyOn(chatService, 'scrollToBottom').mockImplementation(() => {});

    await chatService.executeWorkflow(
      {
        model: 'qwen3:8b',
        label: 'qwen3:8b',
        size: 1,
        formattedSize: '1 GB',
        digest: 'd',
        modified_at: '',
        details: {},
        capabilities: ['tools'],
      },
      'off',
      () => {},
    );

    expect(chatSpy).toHaveBeenCalledTimes(1);
    const sentMessages = chatSpy.mock.calls[0][1];
    const systemImageMsg = sentMessages.find(msg => msg.role === 'system' && msg.content.includes('img_1'));
    expect(systemImageMsg).toBeDefined();
    expect(systemImageMsg?.content).toContain('cannot inspect image pixels directly');

    const userMsg = sentMessages.find(msg => msg.role === 'user');
    expect(userMsg?.images).toBeUndefined();
    expect(userMsg?.content).toContain('[Images in this message: img_1 (sketch.png)]');
    expect(userMsg?.content).not.toContain('Image Generation mode is active');
    const sentTools = chatSpy.mock.calls[0][3] ?? [];
    expect(sentTools.map((tool: any) => tool.function.name)).toEqual(['search_web', 'generate_image']);
  });

  it('aborts in-flight generate_image tool execution when cancelWorkflow is called', async () => {
    mockState.activeMessages = [
      {
        id: 'user-1',
        conversationId: 'conv-1',
        role: 'user',
        content: 'Draw a fox',
        timestamp: 1,
      },
    ];

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(
          new TextEncoder().encode(
            `data: ${JSON.stringify({
              message: {
                tool_calls: [{ function: { name: 'generate_image', arguments: { prompt: 'a fox' } } }],
              },
              done: true,
            })}\n\n`,
          ),
        );
        controller.close();
      },
    });
    const chatSpy = jest.spyOn(ollamaService, 'chat').mockResolvedValue(stream);
    const alertSpy = jest.spyOn(Alert, 'error').mockImplementation(() => {});

    let capturedSignal: AbortSignal | undefined;
    let toolStarted!: () => void;
    const toolStartedPromise = new Promise<void>(resolve => {
      toolStarted = resolve;
    });

    const toolSpy = jest.spyOn(toolService, 'executeToolCalls').mockImplementation(async (_calls, _convId, _wfId, signal) => {
      capturedSignal = signal;
      toolStarted();
      return await new Promise((_resolve, reject) => {
        signal?.addEventListener(
          'abort',
          () => {
            const abortError = new Error('The operation was aborted.');
            abortError.name = 'AbortError';
            reject(abortError);
          },
          { once: true },
        );
      });
    });

    const chatService = new ChatService();
    jest.spyOn(chatService, 'scrollToBottom').mockImplementation(() => {});
    const onComplete = jest.fn();

    const workflowPromise = chatService.executeWorkflow(
      {
        model: 'qwen3:8b',
        label: 'qwen3:8b',
        size: 1,
        formattedSize: '1 GB',
        digest: 'd',
        modified_at: '',
        details: {},
        capabilities: ['tools'],
      },
      'off',
      onComplete,
    );

    await toolStartedPromise;
    expect(capturedSignal?.aborted).toBe(false);

    chatService.cancelWorkflow();
    await workflowPromise;

    expect(capturedSignal?.aborted).toBe(true);
    expect(toolSpy).toHaveBeenCalledTimes(1);
    expect(chatSpy).toHaveBeenCalledTimes(1);
    expect(alertSpy).not.toHaveBeenCalled();
    expect(onComplete).not.toHaveBeenCalled();
  });

  it('strips raw images for non-vision models and injects upscaler SYSTEM NOTE independently of imageGenEnabled', async () => {
    const prevImageGen = settingsState.imageGenEnabled;
    const prevUpscaler = settingsState.upscalerEnabled;
    settingsState.imageGenEnabled = false;
    settingsState.upscalerEnabled = true;

    try {
      mockState.activeMessages = [
        {
          id: 'user-1',
          conversationId: 'conv-1',
          role: 'user',
          content: 'Upscale this 2x please',
          timestamp: 1,
          images: ['iVBORw0KGgo='],
          attachedFiles: [{ name: 'photo.png', size: 1024, type: 'image/png' }],
          stagedImages: [{ imageId: 'staged-42', fileName: 'staged-42.png', width: 640, height: 480 }],
        },
      ];

      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(
            new TextEncoder().encode(`data: ${JSON.stringify({ message: { content: 'Upscaled!' }, done: true })}\n\n`),
          );
          controller.close();
        },
      });
      const chatSpy = jest.spyOn(ollamaService, 'chat').mockResolvedValue(stream);
      jest.spyOn(storeService, 'pushMessageToUI').mockImplementation((msg: any) => {
        mockState.activeMessages = [...mockState.activeMessages, msg];
      });
      jest.spyOn(storeService, 'updateMessageInUI').mockImplementation((id: string, updates: any) => {
        mockState.activeMessages = mockState.activeMessages.map((msg: any) => (msg.id === id ? { ...msg, ...updates } : msg));
      });
      const chatService = new ChatService();
      jest.spyOn(chatService, 'scrollToBottom').mockImplementation(() => {});

      await chatService.executeWorkflow(
        {
          model: 'qwen3:8b',
          label: 'qwen3:8b',
          size: 1,
          formattedSize: '1 GB',
          digest: 'd',
          modified_at: '',
          details: {},
          capabilities: ['tools'],
        },
        'off',
        () => {},
      );

      expect(chatSpy).toHaveBeenCalledTimes(1);
      const sentMessages = chatSpy.mock.calls[0][1];
      const sentTools = chatSpy.mock.calls[0][3] ?? [];
      expect(sentTools.map((t: any) => t.function.name)).toEqual(['search_web', 'upscale_image']);

      const userMsg = sentMessages.find(msg => msg.role === 'user');
      expect(userMsg?.images).toBeUndefined();
      expect(userMsg?.content).toContain(
        '[SYSTEM NOTE: The user attached an image (id: "staged-42", 640x480). If the user asks to upscale, enlarge, or improve its resolution/quality, call the upscale_image tool.]',
      );
    } finally {
      settingsState.imageGenEnabled = prevImageGen;
      settingsState.upscalerEnabled = prevUpscaler;
    }
  });
});

describe('ChatService.ask_user workflow', () => {
  afterEach(() => {
    jest.restoreAllMocks();
    mockState.activeMessages = [];
  });

  const model = {
    model: 'qwen3:8b',
    label: 'qwen3:8b',
    size: 1,
    formattedSize: '1 GB',
    digest: 'd',
    modified_at: '',
    details: {},
    capabilities: ['tools'],
  };

  it('persists an ask_user assistant call and pauses without executing it', async () => {
    mockState.activeMessages = [
      { id: 'user-1', conversationId: 'conv-1', role: 'user', content: 'Build me an app', timestamp: 1 },
    ];
    jest.spyOn(storeService, 'pushMessageToUI').mockImplementation((message: any) => {
      mockState.activeMessages = [...mockState.activeMessages, message];
    });
    jest.spyOn(storeService, 'updateMessageInUI').mockImplementation((id: string, updates: any) => {
      mockState.activeMessages = mockState.activeMessages.map((message: any) => (message.id === id ? { ...message, ...updates } : message));
    });
    const commitSpy = jest.spyOn(storeService, 'commitMessageToDB').mockResolvedValue();
    const chatSpy = jest.spyOn(ollamaService, 'chat').mockResolvedValue(
      new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(
            new TextEncoder().encode(
              `data: ${JSON.stringify({
                message: {
                  tool_calls: [
                    {
                      function: {
                        name: 'ask_user',
                        arguments: { question: 'Which platform?', options: ['Web', 'Mobile'] },
                      },
                    },
                  ],
                },
                done: true,
              })}\n\n`,
            ),
          );
          controller.close();
        },
      }),
    );
    const executeToolSpy = jest.spyOn(toolService, 'executeToolCalls');
    const onComplete = jest.fn();
    const chatService = new ChatService();
    jest.spyOn(chatService, 'scrollToBottom').mockImplementation(() => {});

    await chatService.executeWorkflow(model, 'off', onComplete);

    const assistant = mockState.activeMessages.find((message: any) => message.role === 'assistant');
    expect(assistant.tool_calls[0].function.name).toBe('ask_user');
    expect(commitSpy).toHaveBeenCalledWith(assistant);
    expect(executeToolSpy).not.toHaveBeenCalled();
    expect(chatSpy).toHaveBeenCalledTimes(1);
    expect(onComplete).toHaveBeenCalledTimes(1);
  });

  it('persists the selected answer as a tool message and resumes generation with it in context', async () => {
    const assistant: any = {
      id: 'assistant-question',
      conversationId: 'conv-1',
      role: 'assistant',
      content: '',
      timestamp: 1,
      workflowId: 'workflow-question',
      tool_calls: [{ function: { name: 'ask_user', arguments: { question: 'Which platform?', options: ['Web'] } } }],
    };
    mockState.activeMessages = [
      { id: 'user-1', conversationId: 'conv-1', role: 'user', content: 'Build me an app', timestamp: 0 },
      assistant,
    ];
    jest.spyOn(storeService, 'pushMessageToUI').mockImplementation((message: any) => {
      mockState.activeMessages = [...mockState.activeMessages, message];
    });
    jest.spyOn(storeService, 'updateMessageInUI').mockImplementation((id: string, updates: any) => {
      mockState.activeMessages = mockState.activeMessages.map((message: any) => (message.id === id ? { ...message, ...updates } : message));
    });
    const commitSpy = jest.spyOn(storeService, 'commitMessageToDB').mockResolvedValue();
    const chatSpy = jest.spyOn(ollamaService, 'chat').mockResolvedValue(
      new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ message: { content: 'Here is the web app.' }, done: true })}\n\n`));
          controller.close();
        },
      }),
    );
    const onComplete = jest.fn();
    const chatService = new ChatService();
    jest.spyOn(chatService, 'scrollToBottom').mockImplementation(() => {});

    await chatService.submitUserAnswer('Web', model, 'off', onComplete, assistant.id);

    const toolMessage = commitSpy.mock.calls
      .map(([message]) => message)
      .find((message: any) => message.role === 'tool' && message.name === 'ask_user');
    expect(toolMessage).toMatchObject({
      conversationId: 'conv-1',
      name: 'ask_user',
      content: JSON.stringify({ answer: 'Web' }),
      workflowId: 'workflow-question',
    });
    expect(commitSpy).toHaveBeenCalledWith(toolMessage);
    expect(chatSpy).toHaveBeenCalledTimes(1);
    expect(chatSpy.mock.calls[0][1]).toContainEqual(expect.objectContaining({ role: 'tool', name: 'ask_user', content: JSON.stringify({ answer: 'Web' }) }));
    expect(onComplete).toHaveBeenCalledTimes(1);
  });
});
