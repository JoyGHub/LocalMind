import { afterEach, describe, expect, it, jest } from '@jest/globals';

const mockState: any = {
  activeConversationId: 'conv-1',
  activeMessages: [],
};

let idCounter = 0;
jest.mock('nanoid', () => ({ nanoid: () => `tool-msg-${++idCounter}` }));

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

const mockToolRegistry = new Map<string, any>();
jest.mock('./tools', () => ({
  toolRegistry: mockToolRegistry,
}));

jest.mock('./llm-attachment.service', () => ({
  llmAttachmentService: {
    processGeneratedAttachment: jest.fn(async (attachment: any) => attachment),
  },
}));

jest.mock('./image-cleanup.service', () => ({
  imageCleanupService: {
    deleteImageRefs: jest.fn(async () => {}),
  },
}));

import { storeService } from '../store/store';
import { ToolService } from './tool.service';

describe('ToolService.executeToolCalls', () => {
  afterEach(() => {
    jest.clearAllMocks();
    mockToolRegistry.clear();
    mockState.activeMessages = [];
    idCounter = 0;
  });

  it('updates an existing progress message with running: false when a tool throws and continues with remaining calls', async () => {
    mockToolRegistry.set('execute_code', {
      name: 'execute_code',
      execute: jest.fn(async (_args: any, context: any) => {
        context.onProgress({ running: true, stdout: 'starting...' });
        throw new Error('Backend crashed');
      }),
    });
    mockToolRegistry.set('calculator', {
      name: 'calculator',
      execute: jest.fn(async () => ({ result: 4 })),
    });

    const service = new ToolService();
    await service.executeToolCalls(
      [
        { function: { name: 'execute_code', arguments: { language: 'python', code: 'print(1)' } } },
        { function: { name: 'calculator', arguments: { expression: '2+2' } } },
      ],
      'conv-1',
      'wf-1',
    );

    expect(mockState.activeMessages).toHaveLength(2);
    expect(mockState.activeMessages[0]).toMatchObject({
      role: 'tool',
      name: 'execute_code',
      conversationId: 'conv-1',
      workflowId: 'wf-1',
      content: JSON.stringify({ error: 'Backend crashed', running: false }),
    });
    expect(mockState.activeMessages[1]).toMatchObject({
      role: 'tool',
      name: 'calculator',
      content: JSON.stringify({ result: 4 }),
    });
    expect(storeService.commitMessageToDB).toHaveBeenCalledTimes(2);
    expect(storeService.commitMessageToDB).toHaveBeenNthCalledWith(1, mockState.activeMessages[0]);
    expect(storeService.commitMessageToDB).toHaveBeenNthCalledWith(2, mockState.activeMessages[1]);
  });

  it('pushes and commits an error tool message when a tool throws without prior progress', async () => {
    mockToolRegistry.set('get_system_info', {
      name: 'get_system_info',
      execute: jest.fn(async () => {
        throw 'Permission denied';
      }),
    });

    const service = new ToolService();
    await service.executeToolCalls(
      [{ function: { name: 'get_system_info', arguments: {} } }],
      'conv-1',
      'wf-1',
    );

    expect(mockState.activeMessages).toHaveLength(1);
    expect(mockState.activeMessages[0]).toMatchObject({
      role: 'tool',
      name: 'get_system_info',
      conversationId: 'conv-1',
      workflowId: 'wf-1',
      content: JSON.stringify({ error: 'Permission denied', running: false }),
    });
    expect(storeService.commitMessageToDB).toHaveBeenCalledTimes(1);
    expect(storeService.commitMessageToDB).toHaveBeenCalledWith(mockState.activeMessages[0]);
  });

  it('re-throws AbortError without persisting an error tool message', async () => {
    const abortError = new Error('The operation was aborted.');
    abortError.name = 'AbortError';
    mockToolRegistry.set('fetch_web_page', {
      name: 'fetch_web_page',
      execute: jest.fn(async (_args: any, context: any) => {
        context.onProgress({ running: true });
        throw abortError;
      }),
    });

    const service = new ToolService();
    await expect(
      service.executeToolCalls(
        [{ function: { name: 'fetch_web_page', arguments: { url: 'https://example.com' } } }],
        'conv-1',
        'wf-1',
      ),
    ).rejects.toThrow('The operation was aborted.');

    expect(storeService.commitMessageToDB).not.toHaveBeenCalled();
  });

  it('re-throws any error when signal is already aborted', async () => {
    const controller = new AbortController();
    mockToolRegistry.set('fetch_web_page', {
      name: 'fetch_web_page',
      execute: jest.fn(async () => {
        controller.abort();
        throw new Error('Network interrupted');
      }),
    });

    const service = new ToolService();
    await expect(
      service.executeToolCalls(
        [{ function: { name: 'fetch_web_page', arguments: { url: 'https://example.com' } } }],
        'conv-1',
        'wf-1',
        controller.signal,
      ),
    ).rejects.toThrow('Network interrupted');

    expect(storeService.commitMessageToDB).not.toHaveBeenCalled();
  });

  it('emits and commits a tool error message for an unknown tool name', async () => {
    mockToolRegistry.set('calculator', {
      name: 'calculator',
      execute: jest.fn(async () => ({ result: 42 })),
    });

    const service = new ToolService();
    await service.executeToolCalls(
      [
        { function: { name: 'nonexistent_tool', arguments: {} } },
        { function: { name: 'calculator', arguments: { expression: '6*7' } } },
      ],
      'conv-1',
      'wf-1',
    );

    expect(mockState.activeMessages).toHaveLength(2);
    expect(mockState.activeMessages[0]).toMatchObject({
      role: 'tool',
      name: 'nonexistent_tool',
      conversationId: 'conv-1',
      workflowId: 'wf-1',
      content: JSON.stringify({ error: 'Unknown tool "nonexistent_tool"' }),
    });
    expect(mockState.activeMessages[1]).toMatchObject({
      role: 'tool',
      name: 'calculator',
      content: JSON.stringify({ result: 42 }),
    });
    expect(storeService.commitMessageToDB).toHaveBeenCalledTimes(2);
    expect(storeService.commitMessageToDB).toHaveBeenNthCalledWith(1, mockState.activeMessages[0]);
  });

  it('passes the latest workflow assistant messageId (not the first) to tools', async () => {
    mockState.activeMessages = [
      { id: 'assistant-round-1', conversationId: 'conv-1', role: 'assistant', content: 'round 1', timestamp: 1, workflowId: 'wf-1' },
      { id: 'tool-round-1', conversationId: 'conv-1', role: 'tool', name: 'search_web', content: '{}', timestamp: 2, workflowId: 'wf-1' },
      { id: 'assistant-round-2', conversationId: 'conv-1', role: 'assistant', content: 'round 2', timestamp: 3, workflowId: 'wf-1' },
    ];
    let capturedMessageId: string | undefined;
    mockToolRegistry.set('search_nearby_places', {
      name: 'search_nearby_places',
      execute: jest.fn(async (_args: any, context: any) => {
        capturedMessageId = context.messageId;
        return { places: [] };
      }),
    });

    const service = new ToolService();
    await service.executeToolCalls(
      [{ function: { name: 'search_nearby_places', arguments: { category: 'cafe' } } }],
      'conv-1',
      'wf-1',
    );

    expect(capturedMessageId).toBe('assistant-round-2');
  });

  it('passes conversationFiles and activeFileId from staged message files to tool execute context', async () => {
    mockState.activeMessages = [
      {
        id: 'u1',
        conversationId: 'conv-1',
        role: 'user',
        content: 'check files',
        timestamp: 1,
        stagedFiles: [
          {
            fileId: 'file-a',
            fileName: 'file-a.pdf',
            originalName: 'first.pdf',
            fileUrl: 'http://localhost:5000/api/files/file-a.pdf',
            extension: 'pdf',
            mimeType: 'application/pdf',
            category: 'document',
            sizeBytes: 120,
          },
          {
            fileId: 'file-b',
            fileName: 'file-b.csv',
            originalName: 'second.csv',
            fileUrl: 'http://localhost:5000/api/files/file-b.csv',
            extension: 'csv',
            mimeType: 'text/csv',
            category: 'text',
            sizeBytes: 80,
          },
        ],
      },
    ];
    let capturedFiles: any;
    let capturedActiveFileId: string | undefined;
    mockToolRegistry.set('calculator', {
      name: 'calculator',
      execute: jest.fn(async (_args: any, context: any) => {
        capturedFiles = context.conversationFiles;
        capturedActiveFileId = context.activeFileId;
        return { ok: true };
      }),
    });

    const service = new ToolService();
    await service.executeToolCalls([{ function: { name: 'calculator', arguments: {} } }], 'conv-1', 'wf-1');

    expect(capturedFiles.map((f: any) => f.id)).toEqual(['file_1', 'file_2']);
    expect(capturedActiveFileId).toBe('file-b');
  });

  it('returns all attachments produced within a single tool round', async () => {
    const imgAttachment = { type: 'generated-image', name: 'a.png', url: 'http://localhost:5000/api/image-gen/images/a.png' };
    const diagramAttachment = { type: 'diagram', title: 'Arch', mermaidCode: 'flowchart LR; A-->B' };
    mockToolRegistry.set('generate_image', {
      name: 'generate_image',
      execute: jest.fn(async () => ({ status: 'ok', attachment: imgAttachment })),
    });
    mockToolRegistry.set('render_diagram', {
      name: 'render_diagram',
      execute: jest.fn(async () => ({ status: 'ok', attachment: diagramAttachment })),
    });

    const service = new ToolService();
    const attachments = await service.executeToolCalls(
      [
        { function: { name: 'generate_image', arguments: {} } },
        { function: { name: 'render_diagram', arguments: {} } },
      ],
      'conv-1',
      'wf-1',
    );

    expect(attachments).toEqual([imgAttachment, diagramAttachment]);
  });

  it('collects map attachments chronologically and omits mapData payload from serialized tool log', async () => {
    const mapAttachment = {
      type: 'map' as const,
      mapData: {
        center: [2.3522, 48.8566] as [number, number],
        userLocation: null,
        places: [{ name: 'Cafe Paris', lat: 48.8566, lon: 2.3522 }],
      },
    };
    mockToolRegistry.set('search_place_by_query', {
      name: 'search_place_by_query',
      execute: jest.fn(async () => ({
        places: [{ name: 'Cafe Paris' }],
        message: 'The interactive map card will be displayed above your reply in the chat UI.',
        attachment: mapAttachment,
      })),
    });

    const service = new ToolService();
    const attachments = await service.executeToolCalls(
      [{ function: { name: 'search_place_by_query', arguments: { query: 'Cafe Paris' } } }],
      'conv-1',
      'wf-map',
    );

    expect(attachments).toEqual([mapAttachment]);
    const toolMessage = mockState.activeMessages.find(msg => msg.role === 'tool' && msg.name === 'search_place_by_query');
    expect(toolMessage).toBeDefined();
    const parsed = JSON.parse(toolMessage!.content);
    expect(parsed.attachment).toBeUndefined();
    expect(parsed.places).toEqual([{ name: 'Cafe Paris' }]);
  });

  it('does not push or update tool messages in UI after switching conversations mid-execution', async () => {
    mockState.activeConversationId = 'conv-1';
    mockToolRegistry.set('slow_tool', {
      name: 'slow_tool',
      execute: jest.fn(async (_args: any, context: any) => {
        context.onProgress({ running: true });
        mockState.activeConversationId = 'conv-2';
        mockState.activeMessages = [{ id: 'other-msg', conversationId: 'conv-2', role: 'user', content: 'hi', timestamp: 1 }];
        return { ok: true };
      }),
    });

    const service = new ToolService();
    await service.executeToolCalls([{ function: { name: 'slow_tool', arguments: {} } }], 'conv-1', 'wf-1');

    expect(mockState.activeMessages).toEqual([{ id: 'other-msg', conversationId: 'conv-2', role: 'user', content: 'hi', timestamp: 1 }]);
    expect(storeService.commitMessageToDB).toHaveBeenCalledWith(
      expect.objectContaining({
        conversationId: 'conv-1',
        role: 'tool',
        name: 'slow_tool',
        content: JSON.stringify({ ok: true }),
      }),
    );
    mockState.activeConversationId = 'conv-1';
  });
});
