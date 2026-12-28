import { afterEach, describe, expect, it, jest } from '@jest/globals';

const mockState: any = {
  activeConversationId: 'conv-1',
  activeProjectId: null,
  activeProjectSources: [],
  activeWorkflowId: null,
  activeWorkflowStartedAt: null,
  isTemporaryChat: false,
  activeMessages: [],
};

jest.mock('../store/store', () => ({
  __esModule: true,
  default: mockState,
  storeService: {
    setActiveWorkflow: jest.fn((id: string | null) => {
      mockState.activeWorkflowId = id;
      mockState.activeWorkflowStartedAt = id ? Date.now() : null;
    }),
    updateMessageInUI: jest.fn((id: string, updates: any) => {
      mockState.activeMessages = mockState.activeMessages.map((msg: any) => (msg.id === id ? { ...msg, ...updates } : msg));
    }),
    pushMessageToUI: jest.fn((msg: any) => {
      mockState.activeMessages = [...mockState.activeMessages, msg];
    }),
    commitMessageToDB: jest.fn(async () => {}),
    removeMessagesFrom: jest.fn(async (ids: string[]) => {
      const idSet = new Set(ids);
      mockState.activeMessages = mockState.activeMessages.filter((msg: any) => !idSet.has(msg.id));
    }),
  },
}));
jest.mock('./alert.service', () => ({
  Alert: { error: jest.fn(), success: jest.fn() },
}));
let mockIdCounter = 0;
jest.mock('nanoid', () => ({ nanoid: () => `test-id-${++mockIdCounter}` }));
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
      { type: 'thinking', content: 'first thought', durationMs: expect.any(Number) },
      { type: 'text', content: 'first answer' },
      { type: 'thinking', content: 'second thought', durationMs: expect.any(Number) },
      { type: 'text', content: 'second answer' },
      { type: 'tool_call', call: { function: { name: 'search_web', arguments: { query: 'example' } } } },
    ]);
  });

  it('records durationMs on a trailing thinking part when the stream ends', async () => {
    const updates = jest.spyOn(storeService, 'updateMessageInUI').mockImplementation(() => {});
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ message: { thinking: 'only thought' }, done: true })}\n\n`));
        controller.close();
      },
    });

    const chatService = new ChatService();
    await chatService.readChatStream(stream, 'assistant-message');

    const lastUpdate = updates.mock.calls[updates.mock.calls.length - 1][1];
    expect(lastUpdate.parts).toEqual([{ type: 'thinking', content: 'only thought', durationMs: expect.any(Number) }]);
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
    (storeService.commitMessageToDB as jest.Mock).mockClear();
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

  it('returns a validation error to the model instead of pausing on invalid ask_user options', async () => {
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
    const chatSpy = jest
      .spyOn(ollamaService, 'chat')
      .mockResolvedValueOnce(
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
                          arguments: {
                            question: 'Which platform?',
                            options: ['Web', 'iOS', 'Android', 'Desktop', 'CLI'],
                          },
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
      )
      .mockResolvedValueOnce(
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
                          arguments: {
                            question: 'Which platform?',
                            options: ['Web', 'Mobile', 'Desktop'],
                          },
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

    expect(executeToolSpy).not.toHaveBeenCalled();
    expect(chatSpy).toHaveBeenCalledTimes(2);
    const errorToolMsg = mockState.activeMessages.find(
      (message: any) => message.role === 'tool' && message.name === 'ask_user',
    );
    expect(errorToolMsg).toBeDefined();
    expect(JSON.parse(errorToolMsg.content)).toEqual({
      error: 'options must contain between 2 and 4 items.',
    });
    expect(commitSpy).toHaveBeenCalledWith(errorToolMsg);
    expect(chatSpy.mock.calls[1][1]).toContainEqual(
      expect.objectContaining({
        role: 'tool',
        name: 'ask_user',
        content: JSON.stringify({ error: 'options must contain between 2 and 4 items.' }),
      }),
    );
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
      tool_calls: [
        { function: { name: 'ask_user', arguments: { question: 'Which platform?', options: ['Web', 'Mobile'] } } },
      ],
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

  it('handles multiple ask_user calls in one assistant message sequentially and in order', async () => {
    const assistant: any = {
      id: 'assistant-parallel-ask',
      conversationId: 'conv-1',
      role: 'assistant',
      content: '',
      timestamp: 1,
      workflowId: 'workflow-parallel',
      tool_calls: [
        { function: { name: 'ask_user', arguments: { question: 'Case 1?', options: ['Yes', 'No'] } } },
        { function: { name: 'ask_user', arguments: { question: 'Case 2?', options: ['A', 'B'] } } },
        { function: { name: 'ask_user', arguments: { question: 'Case 3?', options: ['X', 'Y', 'Z'] } } },
      ],
    };
    mockState.activeMessages = [
      { id: 'user-1', conversationId: 'conv-1', role: 'user', content: 'Test cases 1-3', timestamp: 0 },
      assistant,
    ];
    jest.spyOn(storeService, 'pushMessageToUI').mockImplementation((message: any) => {
      mockState.activeMessages = [...mockState.activeMessages, message];
    });
    jest.spyOn(storeService, 'updateMessageInUI').mockImplementation((id: string, updates: any) => {
      mockState.activeMessages = mockState.activeMessages.map((message: any) => (message.id === id ? { ...message, ...updates } : message));
    });
    jest.spyOn(storeService, 'commitMessageToDB').mockResolvedValue();
    const chatSpy = jest.spyOn(ollamaService, 'chat').mockResolvedValue(
      new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(
            new TextEncoder().encode(
              `data: ${JSON.stringify({ message: { content: 'All 3 cases recorded.' }, done: true })}\n\n`,
            ),
          );
          controller.close();
        },
      }),
    );
    const onComplete = jest.fn();
    const chatService = new ChatService();
    jest.spyOn(chatService, 'scrollToBottom').mockImplementation(() => {});

    await chatService.submitUserAnswer('Yes', model, 'off', onComplete, assistant.id);
    expect(chatSpy).not.toHaveBeenCalled();

    await chatService.submitUserAnswer('B', model, 'off', onComplete, assistant.id);
    expect(chatSpy).not.toHaveBeenCalled();

    await chatService.submitUserAnswer('custom d', model, 'off', onComplete, assistant.id);
    expect(chatSpy).toHaveBeenCalledTimes(1);

    const toolAnswers = mockState.activeMessages
      .filter((message: any) => message.role === 'tool' && message.name === 'ask_user')
      .map((message: any) => JSON.parse(message.content).answer);
    expect(toolAnswers).toEqual(['Yes', 'B', 'custom d']);
  });

  it('strips empty thinking-only assistant turns on retry and restores thinking on second retry', async () => {
    const thinkingModel = {
      ...model,
      capabilities: ['tools', 'thinking'],
    };
    mockState.activeMessages = [
      { id: 'user-1', conversationId: 'conv-1', role: 'user', content: 'Run case 4', timestamp: 1 },
    ];
    jest.spyOn(storeService, 'pushMessageToUI').mockImplementation((message: any) => {
      mockState.activeMessages = [...mockState.activeMessages, message];
    });
    jest.spyOn(storeService, 'updateMessageInUI').mockImplementation((id: string, updates: any) => {
      mockState.activeMessages = mockState.activeMessages.map((message: any) => (message.id === id ? { ...message, ...updates } : message));
    });
    jest.spyOn(storeService, 'commitMessageToDB').mockResolvedValue();

    const makeStream = (payload: Record<string, unknown>) =>
      new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(payload)}\n\n`));
          controller.close();
        },
      });

    const chatSpy = jest
      .spyOn(ollamaService, 'chat')
      .mockResolvedValueOnce(makeStream({ message: { thinking: 'Thinking about Case 4' }, done: true }))
      .mockResolvedValueOnce(makeStream({ message: { content: '' }, done: true }))
      .mockResolvedValueOnce(
        makeStream({
          message: {
            tool_calls: [
              {
                function: {
                  name: 'ask_user',
                  arguments: { question: 'Case 4?', options: ['A', 'B', 'C', 'D'], allow_custom: false },
                },
              },
            ],
          },
          done: true,
        }),
      );

    const onComplete = jest.fn();
    const chatService = new ChatService();
    jest.spyOn(chatService, 'scrollToBottom').mockImplementation(() => {});

    await chatService.executeWorkflow(thinkingModel, 'medium', onComplete);

    expect(chatSpy).toHaveBeenCalledTimes(3);
    // Attempt 1: medium thinking
    expect(chatSpy.mock.calls[0][2]).toBe('medium');
    // Retry 1: think disabled, and no empty assistant message in context
    expect(chatSpy.mock.calls[1][2]).toBe(false);
    expect(
      (chatSpy.mock.calls[1][1] as any[]).some(
        msg => msg.role === 'assistant' && !msg.content?.trim() && !(msg.tool_calls?.length > 0),
      ),
    ).toBe(false);
    // Retry 2: restores medium thinking and succeeds with Case 4 ask_user tool call
    expect(chatSpy.mock.calls[2][2]).toBe('medium');
    expect(
      (chatSpy.mock.calls[2][1] as any[]).some(
        msg => msg.role === 'assistant' && !msg.content?.trim() && !(msg.tool_calls?.length > 0),
      ),
    ).toBe(false);
    const askMessage = mockState.activeMessages.find(
      (msg: any) => msg.role === 'assistant' && msg.tool_calls?.[0]?.function?.name === 'ask_user',
    );
    expect(askMessage).toBeDefined();
    expect(onComplete).toHaveBeenCalledTimes(1);
  });
});

describe('ChatService BUG-06 and BUG-07 fixes', () => {
  afterEach(() => {
    jest.restoreAllMocks();
    (storeService.commitMessageToDB as jest.Mock).mockClear();
    mockState.activeConversationId = 'conv-1';
    mockState.activeMessages = [];
    mockState.isTemporaryChat = false;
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

  it('aborts the previously active workflow controller when starting a new executeWorkflow', async () => {
    mockState.activeMessages = [{ id: 'u1', conversationId: 'conv-1', role: 'user', content: 'hi', timestamp: 1 }];
    let firstSignal: AbortSignal | undefined;
    let resolveFirst!: (stream: ReadableStream<Uint8Array>) => void;
    const firstChatPromise = new Promise<ReadableStream<Uint8Array>>(resolve => {
      resolveFirst = resolve;
    });
    const secondStream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ message: { content: 'second' }, done: true })}\n\n`));
        controller.close();
      },
    });
    jest.spyOn(ollamaService, 'chat')
      .mockImplementationOnce((_m, _msgs, _think, _tools, signal) => {
        firstSignal = signal;
        return firstChatPromise;
      })
      .mockResolvedValueOnce(secondStream);

    const chatService = new ChatService();
    jest.spyOn(chatService, 'scrollToBottom').mockImplementation(() => {});
    const p1 = chatService.executeWorkflow(model, 'off', () => {});
    expect(firstSignal?.aborted).toBe(false);

    const p2 = chatService.executeWorkflow(model, 'off', () => {});
    expect(firstSignal?.aborted).toBe(true);

    resolveFirst(
      new ReadableStream<Uint8Array>({
        start(controller) {
          controller.close();
        },
      }),
    );
    await Promise.all([p1, p2]);
  });

  it('does not mutate the newly active conversation UI and commits errors to the original conversationId', async () => {
    mockState.activeConversationId = 'conv-1';
    mockState.activeMessages = [{ id: 'u1', conversationId: 'conv-1', role: 'user', content: 'hello', timestamp: 1 }];
    const commitSpy = jest.spyOn(storeService, 'commitMessageToDB').mockResolvedValue();
    jest.spyOn(Alert, 'error').mockImplementation(() => {});
    jest.spyOn(ollamaService, 'chat').mockImplementationOnce(async () => {
      // Simulate switching to conv-2 before the error fires
      mockState.activeConversationId = 'conv-2';
      mockState.activeMessages = [{ id: 'u2', conversationId: 'conv-2', role: 'user', content: 'other chat', timestamp: 2 }];
      throw new Error('Model crashed');
    });

    const chatService = new ChatService();
    jest.spyOn(chatService, 'scrollToBottom').mockImplementation(() => {});
    await chatService.executeWorkflow(model, 'off', () => {});

    expect(mockState.activeMessages).toEqual([{ id: 'u2', conversationId: 'conv-2', role: 'user', content: 'other chat', timestamp: 2 }]);
    expect(commitSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        conversationId: 'conv-1',
        role: 'assistant',
        content: 'Error: Model crashed',
      }),
    );
  });

  it('cancels the stream and releases the reader lock on abort and on parse error', async () => {
    const cancelAbort = jest.fn(async () => {});
    const controller = new AbortController();
    const abortableStream = new ReadableStream<Uint8Array>({
      pull() {
        return new Promise<void>(() => {});
      },
      cancel: cancelAbort,
    });

    const chatService = new ChatService();
    jest.spyOn(chatService, 'scrollToBottom').mockImplementation(() => {});
    const readPromise = chatService.readChatStream(abortableStream, 'assistant-1', controller.signal);
    controller.abort();
    await readPromise;

    expect(cancelAbort).toHaveBeenCalled();
    expect(abortableStream.locked).toBe(false);

    const cancelError = jest.fn(async () => {});
    const badStream = new ReadableStream<Uint8Array>({
      start(streamController) {
        streamController.enqueue(new TextEncoder().encode('data: {invalid json\n\n'));
      },
      cancel: cancelError,
    });
    await expect(chatService.readChatStream(badStream, 'assistant-2')).rejects.toThrow('Invalid response from the model service');
    expect(cancelError).toHaveBeenCalled();
    expect(badStream.locked).toBe(false);
  });

  it('awaits commitMessageToDB and catches errors in attachToLastMessage', async () => {
    const attachment = { type: 'diagram' as const, title: 'T', mermaidCode: 'graph TD; A-->B' };
    mockState.activeMessages = [{ id: 'a1', conversationId: 'conv-1', role: 'assistant', content: 'Done', timestamp: 1 }];
    let resolved = false;
    jest.spyOn(storeService, 'commitMessageToDB').mockImplementationOnce(async () => {
      await Promise.resolve();
      resolved = true;
    });
    const chatService = new ChatService();
    await chatService.attachToLastMessage(attachment);
    expect(resolved).toBe(true);
    expect(mockState.activeMessages[0].attachments).toEqual([attachment]);
    expect(mockState.activeMessages[0].attachment).toEqual(attachment);

    const alertSpy = jest.spyOn(Alert, 'error').mockImplementation(() => {});
    jest.spyOn(storeService, 'commitMessageToDB').mockRejectedValueOnce(new Error('DB write failed'));
    await expect(chatService.attachToLastMessage(attachment)).resolves.toBeUndefined();
    expect(alertSpy).toHaveBeenCalledWith('Could not save attachment: DB write failed');
  });

  it('persists attachments from every tool round without overwriting earlier ones', async () => {
    mockState.activeMessages = [{ id: 'u1', conversationId: 'conv-1', role: 'user', content: 'Make image and diagram', timestamp: 1 }];
    const img1 = { type: 'generated-image' as const, name: 'img1.png', url: 'http://localhost:5000/api/image-gen/images/img1.png' };
    const diag1 = { type: 'diagram' as const, title: 'Flow', mermaidCode: 'flowchart LR\nA-->B' };
    const img2 = { type: 'generated-image' as const, name: 'img2.png', url: 'http://localhost:5000/api/image-gen/images/img2.png' };

    const makeStream = (payload: any) =>
      new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(payload)}\n\n`));
          controller.close();
        },
      });

    jest.spyOn(ollamaService, 'chat')
      .mockResolvedValueOnce(makeStream({ message: { tool_calls: [{ function: { name: 'generate_image', arguments: {} } }] }, done: true }))
      .mockResolvedValueOnce(makeStream({ message: { tool_calls: [{ function: { name: 'generate_image', arguments: {} } }] }, done: true }))
      .mockResolvedValueOnce(makeStream({ message: { content: 'All set!' }, done: true }));

    jest.spyOn(toolService, 'executeToolCalls')
      .mockResolvedValueOnce([img1, diag1])
      .mockResolvedValueOnce([img2]);

    const commitSpy = jest.spyOn(storeService, 'commitMessageToDB').mockResolvedValue();
    commitSpy.mockClear();
    const chatService = new ChatService();
    jest.spyOn(chatService, 'scrollToBottom').mockImplementation(() => {});

    await chatService.executeWorkflow(model, 'off', () => {});

    const messagesById = new Map<string, any>();
    for (const [msg] of commitSpy.mock.calls) {
      messagesById.set(msg.id, msg);
    }
    const allCommittedAttachments = Array.from(messagesById.values())
      .map(msg => msg.attachments ?? [])
      .filter(list => list.length > 0);
    expect(allCommittedAttachments).toEqual([[img1, diag1], [img2]]);
  });

  it('executes more than five consecutive tool-call rounds without hitting a limit', async () => {
    mockState.activeMessages = [{ id: 'u1', conversationId: 'conv-1', role: 'user', content: 'Run many tools', timestamp: 1 }];
    const makeStream = (payload: any) =>
      new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(payload)}\n\n`));
          controller.close();
        },
      });

    const toolRounds = 7;
    const chatSpy = jest.spyOn(ollamaService, 'chat');
    for (let i = 0; i < toolRounds; i++) {
      chatSpy.mockResolvedValueOnce(
        makeStream({ message: { tool_calls: [{ function: { name: 'search_web', arguments: { query: `step-${i + 1}` } } }] }, done: true }),
      );
    }
    chatSpy.mockResolvedValueOnce(makeStream({ message: { content: 'Completed all 7 tool rounds.' }, done: true }));

    const toolSpy = jest.spyOn(toolService, 'executeToolCalls').mockResolvedValue([]);
    const chatService = new ChatService();
    jest.spyOn(chatService, 'scrollToBottom').mockImplementation(() => {});

    await chatService.executeWorkflow(model, 'off', () => {});

    expect(toolSpy).toHaveBeenCalledTimes(toolRounds);
    expect(chatSpy).toHaveBeenCalledTimes(toolRounds + 1);
    for (const call of chatSpy.mock.calls) {
      expect(call[3]).toBeDefined();
      expect(call[3]!.length).toBeGreaterThan(0);
    }
    const lastAssistant = [...mockState.activeMessages].reverse().find((m: any) => m.role === 'assistant');
    expect(lastAssistant?.content).toBe('Completed all 7 tool rounds.');
    expect(lastAssistant?.content).not.toContain('five-step tool execution limit');
  });
});

describe('ChatService.editAndRegenerate', () => {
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

  afterEach(() => {
    jest.restoreAllMocks();
    mockState.activeMessages = [];
  });

  it('removes trailing messages, updates the user message preserving attachments, and executes the workflow', async () => {
    const editedUser = {
      id: 'u1',
      conversationId: 'conv-1',
      role: 'user',
      content: 'Old prompt',
      timestamp: 1,
      attachedFiles: [{ name: 'notes.txt', size: 100, type: 'text/plain' }],
    };
    const oldAssistant = { id: 'a1', conversationId: 'conv-1', role: 'assistant', content: 'Old answer', timestamp: 2 };
    const laterUser = { id: 'u2', conversationId: 'conv-1', role: 'user', content: 'Follow-up', timestamp: 3 };
    const laterAssistant = { id: 'a2', conversationId: 'conv-1', role: 'assistant', content: 'Follow-up answer', timestamp: 4 };
    mockState.activeMessages = [editedUser, oldAssistant, laterUser, laterAssistant];

    const removeSpy = jest.spyOn(storeService, 'removeMessagesFrom').mockClear();
    const updateSpy = jest.spyOn(storeService, 'updateMessageInUI').mockClear();
    const commitSpy = jest.spyOn(storeService, 'commitMessageToDB').mockClear();

    const chatService = new ChatService();
    const workflowSpy = jest.spyOn(chatService, 'executeWorkflow').mockResolvedValue();
    const onComplete = jest.fn();

    await chatService.editAndRegenerate('u1', 'Edited prompt', model, 'off', onComplete);

    expect(removeSpy).toHaveBeenCalledWith(['a1', 'u2', 'a2']);
    expect(updateSpy).toHaveBeenCalledWith('u1', { content: 'Edited prompt' });
    expect(commitSpy).toHaveBeenCalledWith({
      ...editedUser,
      content: 'Edited prompt',
    });
    expect(mockState.activeMessages).toEqual([{ ...editedUser, content: 'Edited prompt' }]);
    expect(workflowSpy).toHaveBeenCalledWith(model, 'off', onComplete, []);
  });

  it('rejects editing a non-user message or missing message', async () => {
    mockState.activeMessages = [{ id: 'a1', conversationId: 'conv-1', role: 'assistant', content: 'Reply', timestamp: 1 }];
    const chatService = new ChatService();

    await expect(chatService.editAndRegenerate('missing', 'New', model, 'off', () => {})).rejects.toThrow(
      'The selected message could not be found.',
    );
    await expect(chatService.editAndRegenerate('a1', 'New', model, 'off', () => {})).rejects.toThrow(
      'Only user messages can be edited.',
    );
  });
});

describe('ChatService.executeWorkflow generation options payload', () => {
  const originalContextWindow = settingsState.contextWindow;
  const originalMaxTokens = settingsState.maxTokens;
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

  const makeDoneStream = () =>
    new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ message: { content: 'ok' }, done: true })}\n\n`));
        controller.close();
      },
    });

  afterEach(() => {
    jest.restoreAllMocks();
    mockState.activeMessages = [];
    settingsState.contextWindow = originalContextWindow;
    settingsState.maxTokens = originalMaxTokens;
  });

  it('keeps project sources active on follow-up turns and injects staged file catalog for tool models', async () => {
    const prevProjectId = mockState.activeProjectId;
    const prevSources = mockState.activeProjectSources;
    mockState.activeProjectId = 'proj-1';
    mockState.activeProjectSources = [
      { id: 'src-1', projectId: 'proj-1', type: 'text', title: 'Handbook', content: 'Key policy', createdAt: 1 },
    ];
    mockState.activeMessages = [
      {
        id: 'u1',
        conversationId: 'conv-1',
        role: 'user',
        content: 'Check the report',
        timestamp: 1,
        stagedFiles: [
          {
            fileId: 'f1',
            fileName: 'f1.pdf',
            originalName: 'report.pdf',
            fileUrl: 'http://localhost:5000/api/files/f1.pdf',
            extension: 'pdf',
            mimeType: 'application/pdf',
            category: 'document',
            sizeBytes: 2048,
            pageCount: 10,
          },
        ],
      },
      { id: 'a1', conversationId: 'conv-1', role: 'assistant', content: 'Sure.', timestamp: 2 },
      { id: 'u2', conversationId: 'conv-1', role: 'user', content: 'And what about page 3?', timestamp: 3 },
    ];

    try {
      const chatSpy = jest.spyOn(ollamaService, 'chat').mockResolvedValue(makeDoneStream());
      const chatService = new ChatService();
      jest.spyOn(chatService, 'scrollToBottom').mockImplementation(() => {});

      await chatService.executeWorkflow(model, 'off', () => {});

      const sentMessages = chatSpy.mock.calls[0][1];
      // Project sources must be placed in a nonce-delimited user context block (not role: 'system')
      const projectSourceMsg = sentMessages.find(msg => msg.role === 'user' && msg.content.includes('Key policy'));
      expect(projectSourceMsg).toBeDefined();
      expect(projectSourceMsg?.content).toMatch(/<untrusted_data_[a-f0-9]+>/i);
      expect(sentMessages.some(msg => msg.role === 'system' && msg.content.includes('Key policy'))).toBe(false);
      expect(sentMessages.some(msg => msg.role === 'system' && msg.content.includes('file_1: "report.pdf"'))).toBe(true);
      const firstUser = sentMessages.find(msg => msg.id === 'u1');
      expect(firstUser?.content).toContain('[Files in this message: file_1 (report.pdf)]');
    } finally {
      mockState.activeProjectId = prevProjectId;
      mockState.activeProjectSources = prevSources;
    }
  });

  it('omits num_ctx when Auto (null) and sends num_predict -1 for Unlimited', async () => {
    mockState.activeMessages = [{ id: 'u1', conversationId: 'conv-1', role: 'user', content: 'Hi', timestamp: 1 }];
    settingsState.contextWindow = null;
    settingsState.maxTokens = -1;

    const chatSpy = jest.spyOn(ollamaService, 'chat').mockResolvedValue(makeDoneStream());
    const chatService = new ChatService();
    jest.spyOn(chatService, 'scrollToBottom').mockImplementation(() => {});

    await chatService.executeWorkflow(model, 'off', () => {});

    expect(chatSpy).toHaveBeenCalledTimes(1);
    const sentOptions = chatSpy.mock.calls[0][5];
    expect(sentOptions).toBeDefined();
    expect('num_ctx' in sentOptions!).toBe(false);
    expect(sentOptions?.num_predict).toBe(-1);
  });

  it('omits num_predict when Unlimited (-1) for cloud models while keeping positive values', async () => {
    const cloudModel = {
      ...model,
      model: 'gpt-oss:120b-cloud',
      label: 'gpt-oss:120b-cloud',
      isCloud: true,
    };

    mockState.activeMessages = [{ id: 'u1', conversationId: 'conv-1', role: 'user', content: 'Hi', timestamp: 1 }];
    settingsState.contextWindow = null;
    settingsState.maxTokens = -1;

    let chatSpy = jest.spyOn(ollamaService, 'chat').mockResolvedValue(makeDoneStream());
    const chatService = new ChatService();
    jest.spyOn(chatService, 'scrollToBottom').mockImplementation(() => {});

    await chatService.executeWorkflow(cloudModel, 'off', () => {});

    expect(chatSpy).toHaveBeenCalledTimes(1);
    let sentOptions = chatSpy.mock.calls[0][5];
    expect(sentOptions).toBeDefined();
    expect('num_predict' in sentOptions!).toBe(false);
    chatSpy.mockRestore();

    mockState.activeMessages = [{ id: 'u2', conversationId: 'conv-1', role: 'user', content: 'Hi again', timestamp: 2 }];
    settingsState.maxTokens = 2048;
    chatSpy = jest.spyOn(ollamaService, 'chat').mockResolvedValue(makeDoneStream());

    await chatService.executeWorkflow(cloudModel, 'off', () => {});

    sentOptions = chatSpy.mock.calls[0][5];
    expect(sentOptions?.num_predict).toBe(2048);
  });

  it('omits invalid num_predict values instead of sending 0, decimals, or NaN', async () => {
    for (const badValue of [0, -5, 12.5, Number.NaN]) {
      mockState.activeMessages = [{ id: 'u1', conversationId: 'conv-1', role: 'user', content: 'Hi', timestamp: 1 }];
      settingsState.contextWindow = 4096;
      settingsState.maxTokens = badValue;

      const chatSpy = jest.spyOn(ollamaService, 'chat').mockResolvedValue(makeDoneStream());
      const chatService = new ChatService();
      jest.spyOn(chatService, 'scrollToBottom').mockImplementation(() => {});

      await chatService.executeWorkflow(model, 'off', () => {});

      const sentOptions = chatSpy.mock.calls[0][5];
      expect(sentOptions).toBeDefined();
      expect(sentOptions?.num_ctx).toBe(4096);
      expect('num_predict' in sentOptions!).toBe(false);
      chatSpy.mockRestore();
    }
  });
});

describe('ChatService compaction integration', () => {
  const localModel = {
    model: 'qwen3:8b',
    label: 'qwen3:8b | 5 GB',
    size: 5_000_000_000,
    formattedSize: '5 GB',
    digest: 'sha256:local',
    modified_at: '',
    details: {},
    capabilities: ['tools'],
    contextLength: 8192,
  };

  const makeReplyStream = (content: string) => {
    const encoder = new TextEncoder();
    return new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify({ message: { content }, done: true })}\n\n`));
        controller.close();
      },
    });
  };

  afterEach(() => {
    jest.restoreAllMocks();
    mockState.activeMessages = [];
    (settingsState as any).autoCompactEnabled = false;
    (settingsState as any).autoCompactCloudEnabled = false;
    (settingsState as any).autoCompactThreshold = 80;
    (settingsState as any).compactionModel = '';
    settingsState.contextWindow = 4096;
  });

  it('sends the compaction summary and post-compaction messages while preserving image IDs', async () => {
    mockState.activeMessages = [
      {
        id: 'u1',
        conversationId: 'conv-1',
        role: 'user',
        content: 'Old upload message',
        timestamp: 1,
        images: ['base64-img-1'],
        attachedFiles: [{ name: 'old.png', size: 100, type: 'image/png' }],
      },
      { id: 'a1', conversationId: 'conv-1', role: 'assistant', content: 'Old answer', timestamp: 2 },
      {
        id: 'u2',
        conversationId: 'conv-1',
        role: 'user',
        content: 'New upload message',
        timestamp: 3,
        images: ['base64-img-2'],
        attachedFiles: [{ name: 'new.png', size: 100, type: 'image/png' }],
      },
      {
        id: 'c1',
        conversationId: 'conv-1',
        role: 'system',
        content: 'Summary of old turn.',
        timestamp: 4,
        isCompactionSummary: true,
        compaction: {
          upToMessageId: 'a1',
          compactedMessageCount: 2,
          keptRecentMessageCount: 1,
          originalTokens: 500,
          summaryTokens: 60,
          model: 'qwen3:8b',
          createdAt: 4,
          trigger: 'manual',
        },
      },
    ];

    const chatSpy = jest.spyOn(ollamaService, 'chat').mockResolvedValue(makeReplyStream('Done!'));
    const chatService = new ChatService();
    jest.spyOn(chatService, 'scrollToBottom').mockImplementation(() => {});

    await chatService.executeWorkflow(localModel, 'off', () => {}, [localModel]);

    expect(chatSpy).toHaveBeenCalledTimes(1);
    const sentMessages = chatSpy.mock.calls[0][1];
    expect(sentMessages.some(m => m.role === 'system' && m.content.includes('Summary of old turn.'))).toBe(true);
    expect(sentMessages.some(m => m.content.includes('Old upload message'))).toBe(false);
    expect(sentMessages.some(m => m.content.includes('Old answer'))).toBe(false);
    // img_1 stays reserved for the compacted upload; the post-compaction upload remains img_2.
    expect(sentMessages.some(m => m.content.includes('img_2'))).toBe(true);
  });

  it('auto-compacts before sending when projected context crosses the threshold for local models', async () => {
    (settingsState as any).autoCompactEnabled = true;
    (settingsState as any).autoCompactThreshold = 75;
    settingsState.contextWindow = 4096;

    mockState.activeMessages = [
      { id: 'u1', conversationId: 'conv-1', role: 'user', content: 'x'.repeat(7000), timestamp: 1 },
      { id: 'a1', conversationId: 'conv-1', role: 'assistant', content: 'y'.repeat(7000), timestamp: 2 },
      { id: 'u2', conversationId: 'conv-1', role: 'user', content: 'Latest follow-up', timestamp: 3 },
    ];

    const chatSpy = jest
      .spyOn(ollamaService, 'chat')
      .mockResolvedValueOnce(makeReplyStream('Partial summary chunk 1.'))
      .mockResolvedValueOnce(makeReplyStream('Compacted summary text.'))
      .mockResolvedValueOnce(makeReplyStream('Final assistant answer.'));

    const chatService = new ChatService();
    jest.spyOn(chatService, 'scrollToBottom').mockImplementation(() => {});

    await chatService.executeWorkflow(localModel, 'off', () => {}, [localModel]);

    // 2 chunked summarization calls (exceeds safe 55% single-chunk budget) + 1 final reply call.
    expect(chatSpy).toHaveBeenCalledTimes(3);
    const replyMessages = chatSpy.mock.calls[2][1];
    expect(replyMessages.some(m => m.role === 'system' && m.content.includes('Compacted summary text.'))).toBe(true);
    expect(replyMessages.some(m => m.content.includes('x'.repeat(200)))).toBe(false);
    expect(replyMessages.some(m => m.content.includes('Latest follow-up'))).toBe(true);
  });

  it('preserves compaction marker when editing a user message after the boundary', async () => {
    mockState.activeMessages = [
      { id: 'u1', conversationId: 'conv-1', role: 'user', content: 'Old', timestamp: 1 },
      { id: 'a1', conversationId: 'conv-1', role: 'assistant', content: 'Old reply', timestamp: 2 },
      { id: 'u2', conversationId: 'conv-1', role: 'user', content: 'After', timestamp: 3 },
      { id: 'a2', conversationId: 'conv-1', role: 'assistant', content: 'After reply', timestamp: 4 },
      {
        id: 'c1',
        conversationId: 'conv-1',
        role: 'system',
        content: 'Old summary',
        timestamp: 5,
        isCompactionSummary: true,
        compaction: {
          upToMessageId: 'a1',
          compactedMessageCount: 2,
          keptRecentMessageCount: 2,
          originalTokens: 300,
          summaryTokens: 40,
          model: 'qwen3:8b',
          createdAt: 5,
          trigger: 'manual',
        },
      },
    ];

    jest.spyOn(ollamaService, 'chat').mockResolvedValue(makeReplyStream('Edited reply'));
    const chatService = new ChatService();
    jest.spyOn(chatService, 'scrollToBottom').mockImplementation(() => {});

    await chatService.editAndRegenerate('u2', 'Edited after', localModel, 'off', () => {}, [localModel]);

    expect(mockState.activeMessages.some((m: any) => m.id === 'c1')).toBe(true);
    expect(mockState.activeMessages.some((m: any) => m.id === 'a2')).toBe(false);
  });

  it('sets activeWorkflowId during executeWorkflow, writes workDurationMs, and clears it on completion', async () => {
    mockState.activeMessages = [{ id: 'u1', conversationId: 'conv-1', role: 'user', content: 'Hi', timestamp: 1 }];
    let activeDuringChat: string | null = null;
    jest.spyOn(ollamaService, 'chat').mockImplementation(async () => {
      activeDuringChat = mockState.activeWorkflowId;
      return makeReplyStream('Hello!');
    });

    const chatService = new ChatService();
    jest.spyOn(chatService, 'scrollToBottom').mockImplementation(() => {});
    const onComplete = jest.fn();

    await chatService.executeWorkflow(localModel, 'off', onComplete, [localModel]);

    expect(activeDuringChat).toEqual(expect.any(String));
    expect(mockState.activeWorkflowId).toBeNull();
    expect(onComplete).toHaveBeenCalledTimes(1);
    const assistantMsg = mockState.activeMessages.find((m: any) => m.role === 'assistant');
    expect(typeof assistantMsg?.workDurationMs).toBe('number');
    expect(assistantMsg.workDurationMs).toBeGreaterThanOrEqual(0);
  });

  it('executes remaining tools, reuses workflowId, and accumulates workDurationMs in Temporary Chat after ask_user and tool approval', async () => {
    mockState.isTemporaryChat = true;
    mockState.activeConversationId = null;

    const askCall = { function: { name: 'ask_user', arguments: { question: 'Color?', options: ['A', 'B'] } } };
    const calcCall = { function: { name: 'calculator', arguments: { expression: '1+1' } } };
    const execCall = { function: { name: 'execute_code', arguments: { language: 'python', code: 'print(2)' } } };

    const assistant1: any = {
      id: 'a-temp-1',
      conversationId: undefined,
      role: 'assistant',
      content: '',
      timestamp: 1,
      workflowId: 'wf-temp',
      workDurationMs: 4000,
      tool_calls: [askCall, calcCall, execCall],
    };
    mockState.activeMessages = [
      { id: 'u-temp-1', conversationId: undefined, role: 'user', content: 'Run tools', timestamp: 0 },
      assistant1,
    ];

    const executedTools: string[] = [];
    jest.spyOn(toolService, 'executeToolCalls').mockImplementation(async (calls, convId, wfId) => {
      for (const call of calls) {
        executedTools.push(call.function.name);
        storeService.pushMessageToUI({
          id: `temp-tool-${executedTools.length}`,
          conversationId: convId ?? undefined,
          role: 'tool',
          name: call.function.name,
          content: JSON.stringify({ ok: true }),
          timestamp: Date.now(),
          workflowId: wfId,
        });
      }
      return [];
    });

    const chatSpy = jest.spyOn(ollamaService, 'chat').mockResolvedValue(makeReplyStream('Temporary chat done!'));
    const chatService = new ChatService();
    jest.spyOn(chatService, 'scrollToBottom').mockImplementation(() => {});
    const onComplete = jest.fn();

    // 1. Answering ask_user in Temporary Chat (activeConversationId === null) must run calculator and pause at execute_code
    await chatService.submitUserAnswer('A', localModel, 'off', onComplete, assistant1.id, [localModel]);
    expect(executedTools).toEqual(['calculator']);
    expect(chatSpy).not.toHaveBeenCalled();

    // 2. Approving execute_code in Temporary Chat must execute it and resume with the SAME workflowId
    await chatService.resolveToolApproval(assistant1.id, 2, true, localModel, 'off', onComplete, [localModel]);
    expect(executedTools).toEqual(['calculator', 'execute_code']);
    expect(chatSpy).toHaveBeenCalledTimes(1);

    const assistants = mockState.activeMessages.filter((m: any) => m.role === 'assistant');
    expect(assistants).toHaveLength(2);
    expect(assistants[0].workflowId).toBe('wf-temp');
    expect(assistants[1].workflowId).toBe('wf-temp');
    expect(assistants[1].workDurationMs).toBeGreaterThanOrEqual(4000);

    mockState.isTemporaryChat = false;
    mockState.activeConversationId = 'conv-1';
  });

  it('dismisses pending tool approvals cleanly when the user sends a new message', async () => {
    const execCall = { function: { name: 'execute_code', arguments: { language: 'python', code: 'print(1)' } } };
    mockState.activeMessages = [
      { id: 'u1', conversationId: 'conv-1', role: 'user', content: 'Run python', timestamp: 1 },
      {
        id: 'a1',
        conversationId: 'conv-1',
        role: 'assistant',
        content: '',
        timestamp: 2,
        workflowId: 'wf-dismiss',
        tool_calls: [execCall],
      },
    ];

    const chatService = new ChatService();
    await chatService.dismissPendingToolApprovals(0);

    const deniedMsg = mockState.activeMessages.find((m: any) => m.role === 'tool' && m.name === 'execute_code');
    expect(deniedMsg).toBeDefined();
    expect(JSON.parse(deniedMsg.content).denied).toBe(true);
    expect(JSON.parse(deniedMsg.content).error).toMatch(/sent a new message/i);
  });

  it('pauses on ask_user when options is a JSON-stringified array and breaks consecutive identical tool-error loops', async () => {
    const makeStream = (chunk: Record<string, unknown>) =>
      new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(chunk)}\n\n`));
          controller.close();
        },
      });

    // 1. JSON-stringified options array pauses immediately instead of returning a validation error
    mockState.activeMessages = [{ id: 'u1', conversationId: 'conv-1', role: 'user', content: 'Plan trip', timestamp: 1 }];
    const chatSpy = jest.spyOn(ollamaService, 'chat').mockResolvedValueOnce(
      makeStream({
        message: {
          content: '',
          tool_calls: [
            {
              function: {
                name: 'ask_user',
                arguments: {
                  question: 'Which neighborhood?',
                  options: '["Alfama", "Baixa/Chiado"]',
                },
              },
            },
          ],
        },
        done: true,
      }),
    );

    const service = new ChatService();
    jest.spyOn(service, 'scrollToBottom').mockImplementation(() => {});
    await service.executeWorkflow(localModel, 'off', () => {});

    expect(chatSpy).toHaveBeenCalledTimes(1);
    expect(mockState.activeMessages.some((m: any) => m.role === 'tool' && m.name === 'ask_user')).toBe(false);

    // 2. Repeated identical validation errors stop looping after 3 rounds and force a no-tools final answer
    chatSpy.mockReset();
    mockState.activeMessages = [{ id: 'u2', conversationId: 'conv-1', role: 'user', content: 'Plan trip again', timestamp: 2 }];
    const invalidAskCall = {
      message: {
        content: '',
        tool_calls: [
          {
            function: {
              name: 'ask_user',
              arguments: { question: 'Which neighborhood?', options: 'not an array' },
            },
          },
        ],
      },
      done: true,
    };
    chatSpy
      .mockResolvedValueOnce(makeStream(invalidAskCall))
      .mockResolvedValueOnce(makeStream(invalidAskCall))
      .mockResolvedValueOnce(makeStream(invalidAskCall))
      .mockResolvedValueOnce(makeStream({ message: { content: 'Which neighborhood would you prefer?' }, done: true }));

    await service.executeWorkflow(localModel, 'off', () => {});

    expect(chatSpy).toHaveBeenCalledTimes(4);
    expect(chatSpy.mock.calls[2][3]).toBeDefined();
    expect(chatSpy.mock.calls[3][3]).toBeUndefined();
    const lastAssistant = [...mockState.activeMessages].reverse().find((m: any) => m.role === 'assistant');
    expect(lastAssistant?.content).toBe('Which neighborhood would you prefer?');
  });
});

describe('ChatService auto-scroll integration', () => {
  afterEach(() => {
    jest.restoreAllMocks();
    mockState.activeMessages = [];
    mockState.activeConversationId = 'conv-1';
  });

  it('updates UI state before triggering scrollToBottom while reading stream chunks', async () => {
    const callOrder: string[] = [];
    jest.spyOn(storeService, 'updateMessageInUI').mockImplementation(() => {
      callOrder.push('updateMessageInUI');
    });

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(
          new TextEncoder().encode(`data: ${JSON.stringify({ message: { content: 'Hello world' } })}\n\n`),
        );
        controller.close();
      },
    });

    const chatService = new ChatService();
    jest.spyOn(chatService, 'scrollToBottom').mockImplementation(() => {
      callOrder.push('scrollToBottom');
    });

    await chatService.readChatStream(stream, 'assistant-msg-1');
    expect(callOrder).toEqual(['updateMessageInUI', 'scrollToBottom']);
  });

  it('re-enables auto-scroll on retry, edit, ask_user answer, tool approval, continue, and user messages', async () => {
    const model: any = {
      model: 'qwen3:8b',
      label: 'qwen3:8b',
      size: 1,
      formattedSize: '1 GB',
      digest: 'd',
      modified_at: '',
      details: {},
      capabilities: ['tools'],
    };
    const fakeController: any = {
      enableAutoScroll: jest.fn(),
      scrollToBottom: jest.fn(),
    };

    const service = new ChatService();
    service.setScrollController(fakeController);
    jest.spyOn(service, 'executeWorkflow').mockResolvedValue();

    // User message
    await service.addMessage('Hello', true);
    expect(fakeController.enableAutoScroll).toHaveBeenCalledTimes(1);
    expect(fakeController.scrollToBottom).toHaveBeenCalledTimes(1);

    // Retry
    await service.retryAssistantResponse('a1', model, 'off', () => {});
    expect(fakeController.enableAutoScroll).toHaveBeenCalledTimes(2);

    // Edit and regenerate
    mockState.activeMessages = [
      { id: 'u1', conversationId: 'conv-1', role: 'user', content: 'Old', timestamp: 1 },
    ];
    await service.editAndRegenerate('u1', 'New', model, 'off', () => {});
    expect(fakeController.enableAutoScroll).toHaveBeenCalledTimes(3);

    // Submit ask_user answer
    mockState.activeMessages = [
      {
        id: 'a-ask',
        conversationId: 'conv-1',
        role: 'assistant',
        content: '',
        timestamp: 3,
        workflowId: 'wf-ask',
        tool_calls: [{ function: { name: 'ask_user', arguments: { question: 'Pick?', options: ['A'] } } }],
      },
    ];
    await service.submitUserAnswer('A', model, 'off', () => {}, 'a-ask');
    expect(fakeController.enableAutoScroll).toHaveBeenCalledTimes(4);

    // Resolve tool approval (denied)
    mockState.activeMessages = [
      {
        id: 'a-exec',
        conversationId: 'conv-1',
        role: 'assistant',
        content: '',
        timestamp: 4,
        workflowId: 'wf-exec',
        tool_calls: [{ function: { name: 'execute_code', arguments: { language: 'python', code: 'print(1)' } } }],
      },
    ];
    await service.resolveToolApproval('a-exec', 0, false, model, 'off', () => {});
    expect(fakeController.enableAutoScroll).toHaveBeenCalledTimes(5);

    service.setScrollController(null, fakeController);
  });

  it('includes above-reply artifact placement guidance in the system prompt for tool-capable models', async () => {
    const toolModel = {
      name: 'llama3.2',
      model: 'llama3.2',
      label: 'llama3.2',
      formattedSize: '4 GB',
      modified_at: '',
      size: 0,
      digest: '',
      details: { parent_model: '', format: '', family: '', families: [], parameter_size: '', quantization_level: '' },
      capabilities: ['tools'],
    };
    mockState.activeMessages = [{ id: 'u1', conversationId: 'conv-1', role: 'user', content: 'Plot a chart', timestamp: 1 }];
    const chatSpy = jest.spyOn(ollamaService, 'chat').mockResolvedValueOnce(
      new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ message: { content: 'Done.' }, done: true })}\n\n`));
          controller.close();
        },
      }),
    );

    const service = new ChatService();
    jest.spyOn(service, 'scrollToBottom').mockImplementation(() => {});
    await service.executeWorkflow(toolModel, 'off', () => {});

    const sentMessages = chatSpy.mock.calls[0]?.[1] as Array<{ role: string; content: string }>;
    const systemMsg = sentMessages?.find(msg => msg.role === 'system');
    expect(systemMsg?.content).toContain('directly above your final reply');
  });
});
