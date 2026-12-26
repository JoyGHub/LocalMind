import { afterEach, describe, expect, it, jest } from '@jest/globals';
import { forceUpdate } from '@stencil/core';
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
  activeWorkflowId: null,
  activeWorkflowStartedAt: null,
  isLoadingConversation: false,
  isTemporaryChat: false,
  activeMessages: [],
};

jest.mock('../../store/store', () => ({
  __esModule: true,
  default: mockState,
  storeService: {
    setActiveWorkflow: jest.fn((id: string | null) => {
      mockState.activeWorkflowId = id;
      mockState.activeWorkflowStartedAt = id ? Date.now() : null;
    }),
    initApp: jest.fn(async () => {}),
    createNewConversation: jest.fn(async () => {}),
    appendMapWidgetToMessage: jest.fn(async () => {}),
    switchConversation: jest.fn(async (id: string, projectId: string | null) => {
      mockState.activeConversationId = id;
      mockState.activeProjectId = projectId;
      mockState.isTemporaryChat = false;
    }),
    startNewChat: jest.fn(() => {
      mockState.isTemporaryChat = false;
      mockState.activeConversationId = null;
      mockState.activeMessages = [];
    }),
    startTempChat: jest.fn(() => {
      mockState.isTemporaryChat = true;
      mockState.activeConversationId = null;
      mockState.activeMessages = [];
    }),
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
    snowfallMode: 'seasonal',
    snowfallDensity: 100,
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
    isImageFile: jest.fn((file: Pick<File, 'name' | 'type'>) => Boolean(file.type?.startsWith('image/'))),
    isSmallInlineTextFile: jest.fn(() => false),
    getPdfPageCount: jest.fn(async () => undefined),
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
import { fileUploadService } from '../../services/file-upload.service';
import { imageGenService } from '../../services/image-gen.service';
import { upscalerService } from '../../services/upscaler.service';
import { LocalMindApp } from './localmind-app';
import { LocalMindFullscreenImage } from '../localmind-message/localmind-fullscreen-image/localmind-fullscreen-image';
import { LocalMindFullscreenDiagram } from '../localmind-message/localmind-fullscreen-diagram/localmind-fullscreen-diagram';
import { LocalMindComposer } from '../localmind-composer/localmind-composer';
import { LocalMindWelcome } from '../localmind-welcome/localmind-welcome';
import { storeService } from '../../store/store';
import { settingsService, settingsState } from '../../services/settings.service';
import { ollamaService } from '../../services/ollama.service';
import { audioRecorderService } from '../../services/speech-recognition.service';

describe('LocalMindApp tool-enabled prompts', () => {
  afterEach(() => {
    jest.restoreAllMocks();
    settingsState.keepWhisperLoaded = false;
    mockState.activeMessages = [];
    mockState.activeConversationId = 'conv-1';
    mockState.activeProjectId = null;
    mockState.isLoadingConversation = false;
    mockState.isTemporaryChat = false;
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
    (page.rootInstance as LocalMindApp).disconnectedCallback();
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
    app.disconnectedCallback();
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
    app.disconnectedCallback();
  });

  it('stages attached non-image files via fileUploadService.uploadFile and falls back to inline text if offline', async () => {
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

    const samplePdf = new File(['%PDF-1.4'], 'report.pdf', { type: 'application/pdf' });
    const stagedPdf = {
      fileId: 'pdf-1',
      fileName: 'pdf-1.pdf',
      originalName: 'report.pdf',
      fileUrl: 'http://localhost:5000/api/files/pdf-1.pdf',
      extension: 'pdf',
      mimeType: 'application/pdf',
      category: 'document' as const,
      sizeBytes: samplePdf.size,
    };
    jest.spyOn(fileUploadService, 'uploadFile').mockResolvedValueOnce(stagedPdf);
    jest.spyOn(attachmentService, 'getPdfPageCount').mockResolvedValueOnce(7);
    jest.spyOn(attachmentService, 'processAttachments').mockResolvedValueOnce({
      images: [],
      textContext: '\n--- START OF FILE: report.pdf ---\nHello\n--- END OF FILE: report.pdf ---\n',
    });
    const addMessageSpy = jest.spyOn(chatService, 'addMessage').mockResolvedValue();
    jest.spyOn(chatService, 'executeWorkflow').mockImplementation(async (_m, _t, onComplete) => {
      onComplete();
    });

    await app.handlePromptEvent(
      new CustomEvent('promptEvent', {
        detail: { text: 'summarize this', files: [samplePdf] },
      }),
    );

    expect(fileUploadService.uploadFile).toHaveBeenCalledWith(samplePdf);
    expect(addMessageSpy).toHaveBeenCalledWith('summarize this', true, undefined, {
      images: undefined,
      stagedImages: undefined,
      stagedFiles: [{ ...stagedPdf, pageCount: 7 }],
      attachedFiles: [{ name: 'report.pdf', size: samplePdf.size, type: 'application/pdf' }],
      hiddenContext: '\n--- START OF FILE: report.pdf ---\nHello\n--- END OF FILE: report.pdf ---\n',
    });
    app.disconnectedCallback();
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
    app.disconnectedCallback();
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
    app.disconnectedCallback();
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

  it('toggles temporary chat on and off immediately when empty', async () => {
    const page = await newSpecPage({
      components: [LocalMindApp],
      html: '<localmind-app></localmind-app>',
    });
    const app = page.rootInstance as LocalMindApp;
    const startTempMock = storeService.startTempChat as jest.Mock;
    const startNewMock = storeService.startNewChat as jest.Mock;
    startTempMock.mockClear();
    startNewMock.mockClear();

    app.toggleTemporaryChat();
    expect(startTempMock).toHaveBeenCalledTimes(1);
    expect(app.showDiscardTempChatModal).toBe(false);

    mockState.isTemporaryChat = true;
    mockState.activeMessages = [];
    app.toggleTemporaryChat();
    expect(startNewMock).toHaveBeenCalledTimes(1);
    expect(app.showDiscardTempChatModal).toBe(false);
    app.disconnectedCallback();
  });

  it('shows confirmation prompt before discarding a temporary chat with messages', async () => {
    const page = await newSpecPage({
      components: [LocalMindApp],
      html: '<localmind-app></localmind-app>',
    });
    const app = page.rootInstance as LocalMindApp;
    const startNewMock = storeService.startNewChat as jest.Mock;
    startNewMock.mockClear();

    mockState.isTemporaryChat = true;
    mockState.activeMessages = [
      { id: 'm1', conversationId: 'temp', role: 'user', content: 'Hello', timestamp: 1 },
    ];
    await page.waitForChanges();

    app.toggleTemporaryChat();
    await page.waitForChanges();

    expect(startNewMock).not.toHaveBeenCalled();
    expect(app.showDiscardTempChatModal).toBe(true);
    const modal = page.root!.shadowRoot!.querySelector('.temp-modal-card');
    expect(modal).not.toBeNull();

    const cancelButton = page.root!.shadowRoot!.querySelector('.temp-modal-cancel') as HTMLElement;
    cancelButton.click();
    await page.waitForChanges();
    expect(app.showDiscardTempChatModal).toBe(false);
    expect(startNewMock).not.toHaveBeenCalled();

    app.toggleTemporaryChat();
    await page.waitForChanges();
    const discardButton = page.root!.shadowRoot!.querySelector('.temp-modal-discard') as HTMLElement;
    discardButton.click();
    await page.waitForChanges();

    expect(app.showDiscardTempChatModal).toBe(false);
    expect(startNewMock).toHaveBeenCalledTimes(1);
    app.disconnectedCallback();
  });

  it('hides the temporary chat toggle on non-empty normal chats', async () => {
    const page = await newSpecPage({
      components: [LocalMindApp],
      html: '<localmind-app></localmind-app>',
    });
    const app = page.rootInstance as LocalMindApp;

    mockState.isTemporaryChat = false;
    mockState.activeMessages = [];
    forceUpdate(app);
    await page.waitForChanges();
    expect(page.root!.shadowRoot!.querySelector('.temp-chat-toggle')).not.toBeNull();

    mockState.activeMessages = [
      { id: 'm1', conversationId: 'conv-1', role: 'user', content: 'Hello', timestamp: 1 },
    ];
    forceUpdate(app);
    await page.waitForChanges();
    expect(page.root!.shadowRoot!.querySelector('.temp-chat-toggle')).toBeNull();

    mockState.isTemporaryChat = true;
    forceUpdate(app);
    await page.waitForChanges();
    expect(page.root!.shadowRoot!.querySelector('.temp-chat-toggle')).not.toBeNull();
    app.disconnectedCallback();
  });

  it('sets the first installed model as default and selected when previously none existed', async () => {
    jest.clearAllMocks();
    const page = await newSpecPage({
      components: [LocalMindApp],
      html: '<localmind-app></localmind-app>',
    });
    const app = page.rootInstance as LocalMindApp;
    app.models = [];
    app.selectedModel = undefined!;

    const installed = {
      model: 'qwen3:8b',
      size: 4_000_000_000,
      digest: 'abc',
      modified_at: '',
      details: {},
    };
    (ollamaService.getInstalledModels as jest.Mock<() => Promise<{ models: any[] }>>).mockResolvedValueOnce({ models: [installed] });

    await app.handleModelsUpdatedEvent();
    await page.waitForChanges();

    expect(settingsService.updateSetting).toHaveBeenCalledWith('defaultModel', 'qwen3:8b');
    expect(settingsService.saveSettings).toHaveBeenCalled();
    expect(app.selectedModel?.model).toBe('qwen3:8b');
    app.disconnectedCallback();
  });

  it('clears selectedModel when the last installed model is removed', async () => {
    jest.clearAllMocks();
    const page = await newSpecPage({
      components: [LocalMindApp],
      html: '<localmind-app></localmind-app>',
    });
    const app = page.rootInstance as LocalMindApp;
    app.models = [
      {
        model: 'qwen3:8b',
        label: 'qwen3:8b | 4 GB',
        size: 4_000_000_000,
        formattedSize: '4 GB',
        digest: 'abc',
        modified_at: '',
        details: {},
        capabilities: [],
      },
    ];
    app.selectedModel = app.models[0];

    (ollamaService.getInstalledModels as jest.Mock<() => Promise<{ models: any[] }>>).mockResolvedValueOnce({ models: [] });

    await app.handleModelsUpdatedEvent();
    await page.waitForChanges();

    expect(app.models).toEqual([]);
    expect(app.selectedModel).toBeUndefined();
    app.disconnectedCallback();
  });

  it('passes active state to localmind-snowfall according to snowfallMode and season', async () => {
    const page = await newSpecPage({
      components: [LocalMindApp],
      html: '<localmind-app></localmind-app>',
    });
    const app = page.rootInstance as LocalMindApp;

    settingsState.snowfallMode = 'off';
    forceUpdate(app);
    await page.waitForChanges();
    expect(page.root!.shadowRoot!.querySelector('localmind-snowfall')?.hasAttribute('active')).toBe(false);

    settingsState.snowfallMode = 'always';
    forceUpdate(app);
    await page.waitForChanges();
    expect(page.root!.shadowRoot!.querySelector('localmind-snowfall')?.hasAttribute('active')).toBe(true);

    app.isCurrentlyHolidaySeason = true;
    settingsState.snowfallMode = 'seasonal';
    forceUpdate(app);
    await page.waitForChanges();
    expect(page.root!.shadowRoot!.querySelector('localmind-snowfall')?.hasAttribute('active')).toBe(true);

    app.isCurrentlyHolidaySeason = false;
    forceUpdate(app);
    await page.waitForChanges();
    expect(page.root!.shadowRoot!.querySelector('localmind-snowfall')?.hasAttribute('active')).toBe(false);

    app.disconnectedCallback();
  });

  it('renders localmind-fullscreen-image at the app root level and closes it on closeFullscreen', async () => {
    const page = await newSpecPage({
      components: [LocalMindApp, LocalMindFullscreenImage],
      html: '<localmind-app></localmind-app>',
    });
    const app = page.rootInstance as LocalMindApp;

    page.root!.dispatchEvent(
      new CustomEvent('fullscreenImageRequested', {
        bubbles: true,
        composed: true,
        detail: { src: 'data:image/png;base64,AA==', alt: 'Preview', fileName: 'preview.png' },
      }),
    );
    await page.waitForChanges();

    const viewer = page.root!.shadowRoot!.querySelector('.wrapper > localmind-fullscreen-image') as (HTMLElement & {
      src: string;
      alt: string;
      fileName?: string;
    }) | null;
    expect(viewer).not.toBeNull();
    expect(viewer!.src).toBe('data:image/png;base64,AA==');
    expect(viewer!.alt).toBe('Preview');
    expect(viewer!.fileName).toBe('preview.png');

    viewer!.dispatchEvent(new CustomEvent('closeFullscreen'));
    await page.waitForChanges();
    expect(page.root!.shadowRoot!.querySelector('localmind-fullscreen-image')).toBeNull();

    app.disconnectedCallback();
  });

  it('renders localmind-fullscreen-diagram at the app root level and closes it on Escape or closeFullscreen', async () => {
    const page = await newSpecPage({
      components: [LocalMindApp, LocalMindFullscreenDiagram],
      html: '<localmind-app></localmind-app>',
    });
    const app = page.rootInstance as LocalMindApp;

    page.root!.dispatchEvent(
      new CustomEvent('fullscreenDiagramRequested', {
        bubbles: true,
        composed: true,
        detail: {
          svg: '<svg class="rendered-diagram"><rect width="10" height="10"></rect></svg>',
          title: 'Service architecture',
          fileName: 'Service architecture',
        },
      }),
    );
    await page.waitForChanges();

    const viewer = page.root!.shadowRoot!.querySelector('.wrapper > localmind-fullscreen-diagram') as (HTMLElement & {
      svg: string;
      diagramTitle: string;
      fileName?: string;
    }) | null;
    expect(viewer).not.toBeNull();
    expect(viewer!.svg).toContain('<svg class="rendered-diagram">');
    expect(viewer!.diagramTitle).toBe('Service architecture');
    expect(viewer!.fileName).toBe('Service architecture');
    expect(viewer!.shadowRoot!.querySelector('.fullscreen-diagram svg.rendered-diagram')).not.toBeNull();

    const escapeEvent = new KeyboardEvent('keydown', { key: 'Escape', cancelable: true });
    page.win.dispatchEvent(escapeEvent);
    await page.waitForChanges();
    expect(escapeEvent.defaultPrevented).toBe(true);
    expect(page.root!.shadowRoot!.querySelector('localmind-fullscreen-diagram')).toBeNull();

    app.disconnectedCallback();
  });

  it('hides bottom-fade when there are no messages and shows it when messages exist', async () => {
    const page = await newSpecPage({
      components: [LocalMindApp],
      html: '<localmind-app></localmind-app>',
    });
    const app = page.rootInstance as LocalMindApp;

    mockState.activeMessages = [];
    forceUpdate(app);
    await page.waitForChanges();
    expect(page.root!.shadowRoot!.querySelector('.bottom-fade')).toBeNull();

    mockState.activeMessages = [
      { id: 'm1', conversationId: 'conv-1', role: 'user', content: 'Hello', timestamp: 1 },
    ];
    forceUpdate(app);
    await page.waitForChanges();
    expect(page.root!.shadowRoot!.querySelector('.bottom-fade')).not.toBeNull();

    app.disconnectedCallback();
  });

  it('uses answer-only content for grouped messages with preamble and tool calls', async () => {
    const page = await newSpecPage({
      components: [LocalMindApp],
      html: '<localmind-app></localmind-app>',
    });
    const app = page.rootInstance as LocalMindApp;
    const searchCall = { function: { name: 'search_web', arguments: { query: 'tokyo' } } };
    mockState.activeMessages = [
      {
        id: 'a1',
        conversationId: 'conv-1',
        role: 'assistant',
        content: 'Let me search.',
        timestamp: 1,
        workflowId: 'wf-1',
        tool_calls: [searchCall],
        parts: [
          { type: 'text', content: 'Let me search.' },
          { type: 'tool_call', call: searchCall },
        ],
      },
      { id: 't1', conversationId: 'conv-1', role: 'tool', name: 'search_web', content: '{}', timestamp: 2, workflowId: 'wf-1' },
      {
        id: 'a2',
        conversationId: 'conv-1',
        role: 'assistant',
        content: 'Tokyo is sunny.',
        timestamp: 3,
        workflowId: 'wf-1',
        workDurationMs: 5400,
        parts: [{ type: 'text', content: 'Tokyo is sunny.' }],
      },
    ];

    const displayed = app.getDisplayMessages();
    expect(displayed).toHaveLength(1);
    expect(displayed[0].content).toBe('Tokyo is sunny.');
    expect(displayed[0].workDurationMs).toBe(5400);
    app.disconnectedCallback();
  });

  it('pauses auto-scroll on upward wheel over main and re-enables when wheeled back to bottom', async () => {
    const page = await newSpecPage({
      components: [LocalMindApp],
      html: '<localmind-app></localmind-app>',
    });
    const app = page.rootInstance as LocalMindApp;
    mockState.activeMessages = [
      { id: 'u1', conversationId: 'conv-1', role: 'user', content: 'Hello', timestamp: 1 },
      { id: 'a1', conversationId: 'conv-1', role: 'assistant', content: 'Long answer', timestamp: 2 },
    ];
    app.isWritingAnswer = true;
    forceUpdate(app);
    await page.waitForChanges();

    const messagesEl = page.root!.shadowRoot!.querySelector<HTMLElement>('.messages')!;
    let currentScrollTop = 1000;
    Object.defineProperty(messagesEl, 'scrollHeight', { configurable: true, get: () => 1500 });
    Object.defineProperty(messagesEl, 'clientHeight', { configurable: true, get: () => 500 });
    Object.defineProperty(messagesEl, 'scrollTop', {
      configurable: true,
      get: () => currentScrollTop,
      set: (value: number) => {
        currentScrollTop = Math.max(0, Math.min(1000, value));
      },
    });

    const autoScroll = (app as any).autoScroll;
    expect(autoScroll.isAutoScrollEnabled()).toBe(true);

    // Wheel UP over composer (forwarded by handleMainWheel) immediately disengages auto-scroll.
    app.handleMainWheel({
      deltaY: -120,
      currentTarget: page.root!.shadowRoot!.querySelector('main'),
      composedPath: () => [],
    } as unknown as WheelEvent);

    expect(autoScroll.isAutoScrollEnabled()).toBe(false);
    expect(currentScrollTop).toBe(880);

    // Wheel DOWN back to the bottom re-enables auto-scroll.
    app.handleMainWheel({
      deltaY: 120,
      currentTarget: page.root!.shadowRoot!.querySelector('main'),
      composedPath: () => [],
    } as unknown as WheelEvent);

    expect(currentScrollTop).toBe(1000);
    expect(autoScroll.isAutoScrollEnabled()).toBe(true);

    app.disconnectedCallback();
  });

  it('shows the bottom-right scroll-to-bottom button only when scrolled away from the bottom and smooth-scrolls on click', async () => {
    const page = await newSpecPage({
      components: [LocalMindApp],
      html: '<localmind-app></localmind-app>',
    });
    const app = page.rootInstance as LocalMindApp;

    // Empty chat: no scroll-to-bottom button rendered.
    mockState.activeMessages = [];
    forceUpdate(app);
    await page.waitForChanges();
    expect(page.root!.shadowRoot!.querySelector('.scroll-to-bottom-button')).toBeNull();

    // Active conversation at bottom: button exists in layer but is hidden and disabled.
    mockState.activeMessages = [
      { id: 'u1', conversationId: 'conv-1', role: 'user', content: 'Hello', timestamp: 1 },
      { id: 'a1', conversationId: 'conv-1', role: 'assistant', content: 'Long answer', timestamp: 2 },
    ];
    forceUpdate(app);
    await page.waitForChanges();

    const messagesEl = page.root!.shadowRoot!.querySelector<HTMLElement>('.messages')!;
    let currentScrollTop = 1000;
    Object.defineProperty(messagesEl, 'scrollHeight', { configurable: true, get: () => 1500 });
    Object.defineProperty(messagesEl, 'clientHeight', { configurable: true, get: () => 500 });
    Object.defineProperty(messagesEl, 'scrollTop', {
      configurable: true,
      get: () => currentScrollTop,
      set: (value: number) => {
        currentScrollTop = Math.max(0, Math.min(1000, value));
      },
    });
    const scrollToMock = jest.fn((options?: ScrollToOptions) => {
      if (typeof options?.top === 'number') {
        currentScrollTop = Math.max(0, Math.min(1000, options.top));
      }
    });
    (messagesEl as any).scrollTo = scrollToMock;

    (app as any).autoScroll.syncBottomState();
    await page.waitForChanges();

    let anchor = page.root!.shadowRoot!.querySelector<HTMLElement>('.scroll-to-bottom-anchor')!;
    let button = page.root!.shadowRoot!.querySelector<HTMLButtonElement>('.scroll-to-bottom-button')!;
    expect(anchor.classList.contains('visible')).toBe(false);
    expect(button.hasAttribute('disabled')).toBe(true);
    expect(button.getAttribute('tabindex')).toBe('-1');

    // Scroll upward away from bottom via main wheel -> button becomes visible & enabled.
    app.isWritingAnswer = true;
    forceUpdate(app);
    await page.waitForChanges();

    app.handleMainWheel({
      deltaY: -200,
      currentTarget: page.root!.shadowRoot!.querySelector('main'),
      composedPath: () => [],
    } as unknown as WheelEvent);
    await page.waitForChanges();

    anchor = page.root!.shadowRoot!.querySelector<HTMLElement>('.scroll-to-bottom-anchor')!;
    button = page.root!.shadowRoot!.querySelector<HTMLButtonElement>('.scroll-to-bottom-button')!;
    expect(currentScrollTop).toBe(800);
    expect(anchor.classList.contains('visible')).toBe(true);
    expect(button.hasAttribute('disabled')).toBe(false);
    expect(button.getAttribute('tabindex')).toBe('0');
    expect((app as any).autoScroll.isAutoScrollEnabled()).toBe(false);

    // Clicking the button smooth-scrolls to bottom, re-enables auto-follow, and hides the button.
    button.click();
    await page.waitForChanges();

    expect(scrollToMock).toHaveBeenCalledWith({ top: 1000, behavior: 'smooth' });
    expect(currentScrollTop).toBe(1000);
    expect((app as any).autoScroll.isAutoScrollEnabled()).toBe(true);
    anchor = page.root!.shadowRoot!.querySelector<HTMLElement>('.scroll-to-bottom-anchor')!;
    button = page.root!.shadowRoot!.querySelector<HTMLButtonElement>('.scroll-to-bottom-button')!;
    expect(anchor.classList.contains('visible')).toBe(false);
    expect(button.hasAttribute('disabled')).toBe(true);
    expect(button.getAttribute('tabindex')).toBe('-1');

    app.disconnectedCallback();
  });

  it('opens an existing conversation scrolled to the bottom once its messages load', async () => {
    const page = await newSpecPage({
      components: [LocalMindApp],
      html: '<localmind-app></localmind-app>',
    });
    const app = page.rootInstance as LocalMindApp;

    const messagesEl = page.root!.shadowRoot!.querySelector<HTMLElement>('.messages')!;
    let currentScrollTop = 0;
    let currentScrollHeight = 500;
    Object.defineProperty(messagesEl, 'scrollHeight', { configurable: true, get: () => currentScrollHeight });
    Object.defineProperty(messagesEl, 'clientHeight', { configurable: true, get: () => 500 });
    Object.defineProperty(messagesEl, 'scrollTop', {
      configurable: true,
      get: () => currentScrollTop,
      set: (value: number) => {
        const max = Math.max(0, currentScrollHeight - 500);
        currentScrollTop = Math.max(0, Math.min(max, value));
      },
    });

    // Simulate entering another conversation: conversationChangeEvent fires before messages load asynchronously.
    app.handleConversationChangeEvent();
    mockState.activeConversationId = 'conv-2';
    mockState.activeMessages = [];
    forceUpdate(app);
    await page.waitForChanges();
    expect(currentScrollTop).toBe(0);

    // Messages finish loading from DB and expand scrollHeight -> view snaps immediately to bottom.
    currentScrollHeight = 2200;
    mockState.activeMessages = [
      { id: 'u1', conversationId: 'conv-2', role: 'user', content: 'First prompt', timestamp: 1 },
      { id: 'a1', conversationId: 'conv-2', role: 'assistant', content: 'First answer', timestamp: 2 },
      { id: 'u2', conversationId: 'conv-2', role: 'user', content: 'Latest prompt', timestamp: 3 },
      { id: 'a2', conversationId: 'conv-2', role: 'assistant', content: 'Latest answer', timestamp: 4 },
    ];
    forceUpdate(app);
    await page.waitForChanges();

    expect(currentScrollTop).toBe(1700);
    expect(app.isAtBottom).toBe(true);
    app.disconnectedCallback();
  });

  it('opens a conversation at the bottom on title-only searchConversationSelected (no target message)', async () => {
    const page = await newSpecPage({
      components: [LocalMindApp],
      html: '<localmind-app></localmind-app>',
    });
    const app = page.rootInstance as LocalMindApp;

    const messagesEl = page.root!.shadowRoot!.querySelector<HTMLElement>('.messages')!;
    let currentScrollTop = 0;
    let currentScrollHeight = 2000;
    Object.defineProperty(messagesEl, 'scrollHeight', { configurable: true, get: () => currentScrollHeight });
    Object.defineProperty(messagesEl, 'clientHeight', { configurable: true, get: () => 500 });
    Object.defineProperty(messagesEl, 'scrollTop', {
      configurable: true,
      get: () => currentScrollTop,
      set: (value: number) => {
        const max = Math.max(0, currentScrollHeight - 500);
        currentScrollTop = Math.max(0, Math.min(max, value));
      },
    });

    mockState.activeConversationId = 'conv-old';
    mockState.activeMessages = [
      { id: 'u1', conversationId: 'conv-new', role: 'user', content: 'Hello', timestamp: 1 },
      { id: 'a1', conversationId: 'conv-new', role: 'assistant', content: 'Hi there', timestamp: 2 },
    ];

    await app.handleSearchConversationSelected(
      new CustomEvent('searchConversationSelected', {
        detail: {
          conversationId: 'conv-new',
          projectId: null,
          messageId: null,
          displayMessageId: null,
          query: 'conv-new',
        },
      }),
    );
    forceUpdate(app);
    await page.waitForChanges();

    expect(currentScrollTop).toBe(1500);
    expect(app.isAtBottom).toBe(true);
    await new Promise(resolve => setTimeout(resolve, 10));
    app.disconnectedCallback();
  });

  it('keeps composer anchored at bottom and hides temporary chat toggle and welcome text while switching conversations', async () => {
    const page = await newSpecPage({
      components: [LocalMindApp, LocalMindComposer, LocalMindWelcome],
      html: '<localmind-app></localmind-app>',
    });
    const app = page.rootInstance as LocalMindApp;

    mockState.activeConversationId = 'conv-2';
    mockState.isTemporaryChat = false;
    mockState.isLoadingConversation = true;
    mockState.activeMessages = [];
    forceUpdate(app);
    await page.waitForChanges();

    expect(page.root!.shadowRoot!.querySelector('.temp-chat-toggle')).toBeNull();
    const composer = page.root!.shadowRoot!.querySelector('localmind-composer')!;
    expect(composer.shadowRoot!.querySelector('.wrapper')!.classList.contains('at-bottom')).toBe(true);
    const welcome = composer.shadowRoot!.querySelector('localmind-welcome')!;
    expect(welcome.shadowRoot!.querySelector('.animated-text')).toBeNull();

    // Returning to an empty new chat restores the temporary chat toggle, centered composer, and welcome text.
    mockState.activeConversationId = null;
    mockState.isLoadingConversation = false;
    mockState.activeMessages = [];
    forceUpdate(app);
    await page.waitForChanges();

    expect(page.root!.shadowRoot!.querySelector('.temp-chat-toggle')).not.toBeNull();
    expect(composer.shadowRoot!.querySelector('.wrapper')!.classList.contains('at-bottom')).toBe(false);
    expect(welcome.shadowRoot!.querySelector('.animated-text')).not.toBeNull();

    await new Promise(resolve => setTimeout(resolve, 10));
    app.disconnectedCallback();
  });
});
