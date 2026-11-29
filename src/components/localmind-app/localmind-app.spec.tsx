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
    startTempChat: jest.fn(),
    removeMessageFromUI: jest.fn(),
    removeMessageFromDB: jest.fn(async () => {}),
  },
}));

jest.mock('../../services/settings.service', () => ({
  settingsState: {
    thinkingLevel: 'off',
    defaultModel: 'llava:latest',
    keepWhisperLoaded: false,
    imageGenEnabled: true,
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

import { Alert } from '../../services/alert.service';
import { chatService } from '../../services/chat.service';
import { imageGenService } from '../../services/image-gen.service';
import { LocalMindApp } from './localmind-app';

describe('LocalMindApp image generation cancellation', () => {
  afterEach(() => {
    jest.restoreAllMocks();
    mockState.activeMessages = [];
  });

  it('aborts direct imageMode generateImage request and skips adding assistant message on cancelGenerationEvent', async () => {
    const page = await newSpecPage({
      components: [LocalMindApp],
      html: '<localmind-app></localmind-app>',
    });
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
    const alertSpy = jest.spyOn(Alert, 'error').mockImplementation(() => {});

    let capturedSignal: AbortSignal | undefined;
    let genStarted!: () => void;
    const genStartedPromise = new Promise<void>(resolve => {
      genStarted = resolve;
    });

    const generateSpy = jest.spyOn(imageGenService, 'generateImage').mockImplementation(async (_req, signal) => {
      capturedSignal = signal;
      genStarted();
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

    const promptPromise = app.handlePromptEvent(
      new CustomEvent('promptEvent', {
        detail: { text: 'draw a lighthouse', files: [], imageMode: true },
      }),
    );

    await genStartedPromise;
    expect(generateSpy).toHaveBeenCalledTimes(1);
    expect(capturedSignal?.aborted).toBe(false);
    expect(app.isWritingAnswer).toBe(true);

    app.handleCancelGenerationEvent();
    await promptPromise;

    expect(capturedSignal?.aborted).toBe(true);
    expect(app.isWritingAnswer).toBe(false);
    expect(app.requestIsPending).toBe(false);
    expect(addMessageSpy).toHaveBeenCalledTimes(1); // Only the user prompt message
    expect(alertSpy).not.toHaveBeenCalled();
  });
});
