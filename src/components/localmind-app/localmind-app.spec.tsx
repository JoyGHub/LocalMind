import { afterEach, describe, expect, it, jest } from '@jest/globals';
import { newSpecPage } from '@stencil/core/testing';

jest.mock('nanoid', () => ({ nanoid: () => 'test-id' }));
jest.mock('../../services/tools', () => ({
  getOllamaToolsSchema: () => [],
  toolRegistry: new Map(),
}));

const mockState: any = {
  activeConversationId: 'conv-1',
  activeProjectId: null,
  activeProjectSources: [],
  projectConversations: [],
  projects: [],
  isTemporaryChat: false,
  activeMessages: [],
};

jest.mock('../../store/store', () => ({
  __esModule: true,
  default: mockState,
  storeService: {
    initApp: jest.fn(async () => {}),
    createNewConversation: jest.fn(async () => {}),
    appendMapWidgetToMessage: jest.fn(async () => {}),
    switchConversation: jest.fn(async (id: string, projectId: string | null) => {
      mockState.activeConversationId = id;
      mockState.activeProjectId = projectId;
      mockState.isTemporaryChat = false;
    }),
    startTempChat: jest.fn(),
    removeMessageFromUI: jest.fn(),
    removeMessageFromDB: jest.fn(async () => {}),
    pushMessageToUI: jest.fn((message: any) => {
      mockState.activeMessages = [...mockState.activeMessages, message];
    }),
    commitMessageToDB: jest.fn(async () => {}),
  },
}));

jest.mock('../../services/settings.service', () => ({
  settingsState: {
    thinkingLevel: 'off',
    defaultModel: 'llava:latest',
    keepWhisperLoaded: false,
    imageGenEnabled: true,
    upscalerEnabled: true,
    unloadLlmBeforeImageGen: false,
    defaultImageModel: 'sd-turbo',
  },
  settingsService: {
    updateSetting: jest.fn(),
    saveSettings: jest.fn(),
  },
}));

jest.mock('../../services/ollama.service', () => ({
  ollamaService: {
    getInstalledModels: jest.fn(async () => ({ models: [] })),
    getModelInfo: jest.fn(async () => null),
  },
}));

jest.mock('../../services/notification.service', () => ({
  NotificationService: {
    requestPermission: jest.fn(async () => {}),
  },
}));

jest.mock('../../services/speech-recognition.service', () => ({
  audioRecorderService: {
    getStatus: jest.fn(async () => ({
      backendOnline: true,
      activeModel: 'small',
      actualDevice: 'cpu',
      gpuName: null,
      computeType: 'int8',
      fallbackReason: null,
      isLoaded: false,
    })),
    getModels: jest.fn(async () => []),
    preloadModel: jest.fn(async () => {}),
  },
}));

jest.mock('../../services/attachment.service', () => ({
  attachmentService: {
    processAttachments: jest.fn(async () => ({ textContext: '', images: [] })),
  },
}));

jest.mock('../../services/alert.service', () => ({
  Alert: {
    error: jest.fn(),
    success: jest.fn(),
  },
}));

import { attachmentService } from '../../services/attachment.service';
import { chatService } from '../../services/chat.service';
import { imageGenService } from '../../services/image-gen.service';
import { upscalerService } from '../../services/upscaler.service';
import { LocalMindApp } from './localmind-app';
import { storeService } from '../../store/store';
import { settingsState } from '../../services/settings.service';
import { audioRecorderService } from '../../services/speech-recognition.service';

describe('LocalMindApp tool-enabled prompts', () => {
  afterEach(() => {
    jest.restoreAllMocks();
    settingsState.keepWhisperLoaded = false;
    mockState.activeMessages = [];
    mockState.activeConversationId = 'conv-1';
    mockState.activeProjectId = null;
  });

  it('does not download a Whisper model on startup when none is installed', async () => {
    jest.clearAllMocks();
    settingsState.keepWhisperLoaded = true;

    const page = await newSpecPage({
      components: [LocalMindApp],
      html: '<localmind-app></localmind-app>',
    });
    await new Promise(resolve => setTimeout(resolve, 50));
    await page.waitForChanges();

    expect(audioRecorderService.getModels).toHaveBeenCalledTimes(1);
    expect(audioRecorderService.preloadModel).not.toHaveBeenCalled();
  });

  it('submits image requests through the regular tool-capable workflow', async () => {
    const page = await newSpecPage({
      components: [LocalMindApp],
      html: '<localmind-app></localmind-app>',
    });
    await new Promise(resolve => setTimeout(resolve, 50));
    await page.waitForChanges();
    const app = page.rootInstance as LocalMindApp;
    app.selectedModel = {
      model: 'llava:latest',
      label: 'llava:latest | 4 GB',
      size: 1,
      formattedSize: '4 GB',
      digest: 'd',
      modified_at: '',
      details: {},
      capabilities: ['vision'],
    };

    const addMessageSpy = jest.spyOn(chatService, 'addMessage').mockResolvedValue();
    const execSpy = jest.spyOn(chatService, 'executeWorkflow').mockResolvedValue();
    const generateSpy = jest.spyOn(imageGenService, 'generateImage');

    await app.handlePromptEvent(
      new CustomEvent('promptEvent', {
        detail: { text: 'draw a lighthouse', files: [] },
      }),
    );

    expect(execSpy).toHaveBeenCalledTimes(1);
    expect(execSpy).toHaveBeenCalledWith(app.selectedModel, app.thinkingLevel, expect.any(Function), app.models);
    expect(generateSpy).not.toHaveBeenCalled();
    expect(app.isWritingAnswer).toBe(false);
    expect(app.requestIsPending).toBe(false);
    expect(addMessageSpy).toHaveBeenCalledTimes(1);
  });

  it('stages attached image files via upscalerService.uploadImage when sending a message', async () => {
    const page = await newSpecPage({
      components: [LocalMindApp],
      html: '<localmind-app></localmind-app>',
    });
    await new Promise(resolve => setTimeout(resolve, 50));
    await page.waitForChanges();
    const app = page.rootInstance as LocalMindApp;
    app.selectedModel = {
      model: 'qwen3:8b',
      label: 'qwen3:8b | 5 GB',
      size: 1,
      formattedSize: '5 GB',
      digest: 'd',
      modified_at: '',
      details: {},
      capabilities: ['tools'],
    };

    const sampleFile = new File(['png-data'], 'portrait.png', { type: 'image/png' });
    jest.spyOn(attachmentService, 'processAttachments').mockResolvedValue({
      images: ['iVBORw0KGgo='],
      textContext: '',
    });
    const uploadSpy = jest.spyOn(upscalerService, 'uploadImage').mockResolvedValue({
      imageId: 'staged-img-99',
      fileName: 'staged-img-99.png',
      imageUrl: 'http://localhost:5000/api/upscale/uploads/staged-img-99.png',
      width: 512,
      height: 512,
    });
    const addMessageSpy = jest.spyOn(chatService, 'addMessage').mockResolvedValue();
    const execSpy = jest.spyOn(chatService, 'executeWorkflow').mockImplementation(async (_m, _t, onComplete) => {
      onComplete();
    });

    await app.handlePromptEvent(
      new CustomEvent('promptEvent', {
        detail: { text: 'upscale 2x', files: [sampleFile] },
      }),
    );

    expect(uploadSpy).toHaveBeenCalledWith(sampleFile);
    expect(addMessageSpy).toHaveBeenCalledWith('upscale 2x', true, undefined, {
      images: ['iVBORw0KGgo='],
      stagedImages: [
        {
          imageId: 'staged-img-99',
          fileName: 'staged-img-99.png',
          imageUrl: 'http://localhost:5000/api/upscale/uploads/staged-img-99.png',
          width: 512,
          height: 512,
        },
      ],
      attachedFiles: [{ name: 'portrait.png', size: sampleFile.size, type: 'image/png' }],
      hiddenContext: undefined,
    });
    expect(execSpy).toHaveBeenCalledTimes(1);
  });

  it('records a pending clarifying answer before adding direct composer input', async () => {
    const page = await newSpecPage({
      components: [LocalMindApp],
      html: '<localmind-app></localmind-app>',
    });
    await new Promise(resolve => setTimeout(resolve, 50));
    await page.waitForChanges();
    const app = page.rootInstance as LocalMindApp;
    app.selectedModel = {
      model: 'qwen3:8b',
      label: 'qwen3:8b',
      size: 1,
      formattedSize: '1 GB',
      digest: 'd',
      modified_at: '',
      details: {},
      capabilities: ['tools'],
    };
    mockState.activeMessages = [
      {
        id: 'assistant-question',
        conversationId: 'conv-1',
        role: 'assistant',
        content: '',
        timestamp: 1,
        workflowId: 'workflow-question',
        tool_calls: [{ function: { name: 'ask_user', arguments: { question: 'Which framework?', options: ['React'] } } }],
      },
    ];
    const messageOrder: string[] = [];
    jest.spyOn(chatService, 'addMessage').mockImplementation(async () => {
      messageOrder.push('user');
    });
    jest.spyOn(chatService, 'executeWorkflow').mockResolvedValue();
    jest.spyOn(storeService, 'pushMessageToUI').mockImplementation((message: any) => {
      mockState.activeMessages = [...mockState.activeMessages, message];
      if (message.role === 'tool') messageOrder.push('tool');
    });

    await app.handlePromptEvent(new CustomEvent('promptEvent', { detail: { text: 'Actually use Vue', files: [] } }));

    expect(messageOrder).toEqual(['tool', 'user']);
    expect(mockState.activeMessages[1]).toMatchObject({
      role: 'tool',
      name: 'ask_user',
      content: JSON.stringify({ answer: 'Actually use Vue', bypassed_card: true }),
      workflowId: 'workflow-question',
    });
  });

  it('merges attachments across multiple workflow assistant messages in getDisplayMessages', async () => {
    const page = await newSpecPage({
      components: [LocalMindApp],
      html: '<localmind-app></localmind-app>',
    });
    const app = page.rootInstance as LocalMindApp;
    const img1 = { type: 'generated-image' as const, name: 'one.png', url: 'http://localhost:5000/api/image-gen/images/one.png' };
    const img2 = { type: 'generated-image' as const, name: 'two.png', url: 'http://localhost:5000/api/image-gen/images/two.png' };
    mockState.activeMessages = [
      { id: 'a1', conversationId: 'conv-1', role: 'assistant', content: 'First', timestamp: 1, workflowId: 'wf-1', attachment: img1, attachments: [img1] },
      { id: 'a2', conversationId: 'conv-1', role: 'assistant', content: 'Second', timestamp: 2, workflowId: 'wf-1', attachment: img2, attachments: [img2] },
    ];

    const displayed = app.getDisplayMessages();
    expect(displayed).toHaveLength(1);
    expect(displayed[0].attachments).toEqual([img1, img2]);
    expect(displayed[0].attachment).toEqual(img2);
  });

  it('switches conversation, scrolls to, and briefly highlights the matched message on searchConversationSelected', async () => {
    const page = await newSpecPage({
      components: [LocalMindApp],
      html: '<localmind-app></localmind-app>',
    });
    const app = page.rootInstance as LocalMindApp;
    mockState.activeConversationId = 'conv-old';
    mockState.activeMessages = [
      { id: 'm-target', conversationId: 'conv-new', role: 'assistant', content: 'Found match', timestamp: 1 },
    ];
    const switchMock = storeService.switchConversation as jest.Mock;
    switchMock.mockClear();

    await app.handleSearchConversationSelected(
      new CustomEvent('searchConversationSelected', {
        detail: {
          conversationId: 'conv-new',
          projectId: 'proj-1',
          messageId: 'm-target-round-2',
          displayMessageId: 'm-target',
          query: 'match',
        },
      }),
    );
    await page.waitForChanges();
    await page.waitForChanges();

    expect(switchMock).toHaveBeenCalledWith('conv-new', 'proj-1');
    expect(app.highlightedMessageId).toBe('m-target');
    const msgEl = page.root!.shadowRoot!.querySelector('localmind-message[data-message-id="m-target"]');
    expect(msgEl).not.toBeNull();
    expect(msgEl!.hasAttribute('highlighted')).toBe(true);
    app.disconnectedCallback();
  });
});
