import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { Message } from '../types/interfaces';

jest.mock('nanoid', () => ({ nanoid: () => 'test-id' }));

jest.mock('../services/database.service', () => ({
  dbService: {
    getSavedConversations: jest.fn(async () => []),
    getProjects: jest.fn(async () => []),
    getProjectConversations: jest.fn(async () => []),
    getProjectSources: jest.fn(async () => []),
    getMessagesForConversation: jest.fn(async () => []),
    addMessage: jest.fn(async () => {}),
    deleteConversation: jest.fn(async () => []),
    deleteProject: jest.fn(async () => []),
    deleteMessage: jest.fn(async () => undefined),
    deleteMessages: jest.fn(async () => []),
  },
}));

jest.mock('../services/image-cleanup.service', () => ({
  imageCleanupService: {
    deleteImagesForMessages: jest.fn(async () => {}),
    flushPendingDeletions: jest.fn(async () => {}),
  },
}));

jest.mock('../services/file-cleanup.service', () => ({
  fileCleanupService: {
    deleteFilesForMessages: jest.fn(async () => {}),
    flushPendingDeletions: jest.fn(async () => {}),
  },
}));

import { dbService } from '../services/database.service';
import { fileCleanupService } from '../services/file-cleanup.service';
import { imageCleanupService } from '../services/image-cleanup.service';
import state, { storeService } from './store';

describe('StoreService image cleanup on chat & project deletion', () => {
  beforeEach(() => {
    state.conversations = [];
    state.projects = [];
    state.activeProjectSources = [];
    state.projectConversations = [];
    state.activeProjectId = null;
    state.activeConversationId = null;
    state.activeMessages = [];
    state.isGenerating = false;
    state.isLoadingConversation = false;
    state.isTemporaryChat = false;
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  it('deletes generated/edited/uploaded images when deleting a conversation', async () => {
    const deletedMsgs: Message[] = [
      {
        id: 'm1',
        conversationId: 'conv-1',
        role: 'assistant',
        content: 'Created',
        timestamp: 1,
        attachment: { type: 'generated-image', name: 'img.png', url: 'http://localhost:5000/api/image-gen/images/img.png' },
      },
    ];
    (dbService.deleteConversation as jest.MockedFunction<typeof dbService.deleteConversation>).mockResolvedValueOnce(deletedMsgs);

    state.activeConversationId = 'conv-1';
    state.activeMessages = deletedMsgs;

    await storeService.deleteConversation('conv-1');

    expect(dbService.deleteConversation).toHaveBeenCalledWith('conv-1');
    expect(imageCleanupService.deleteImagesForMessages).toHaveBeenCalledWith([...deletedMsgs, ...deletedMsgs]);
    expect(fileCleanupService.deleteFilesForMessages).toHaveBeenCalledWith([...deletedMsgs, ...deletedMsgs]);
    expect(state.activeConversationId).toBeNull();
    expect(state.activeMessages).toEqual([]);
    expect(state.isLoadingConversation).toBe(false);
  });

  it('tracks isLoadingConversation across rapid switchConversation calls and resets on failure', async () => {
    let resolveConv1!: (msgs: Message[]) => void;
    let resolveConv2!: (msgs: Message[]) => void;
    (dbService.getMessagesForConversation as jest.MockedFunction<typeof dbService.getMessagesForConversation>)
      .mockImplementationOnce(() => new Promise(resolve => { resolveConv1 = resolve; }))
      .mockImplementationOnce(() => new Promise(resolve => { resolveConv2 = resolve; }));

    const p1 = storeService.switchConversation('conv-1', null);
    expect(state.isLoadingConversation).toBe(true);
    expect(state.activeConversationId).toBe('conv-1');

    const p2 = storeService.switchConversation('conv-2', null);
    expect(state.isLoadingConversation).toBe(true);
    expect(state.activeConversationId).toBe('conv-2');

    // Stale conv-1 resolves first -> ignored, still loading conv-2
    resolveConv1([{ id: 'm1', conversationId: 'conv-1', role: 'user', content: 'Old', timestamp: 1 }]);
    await p1;
    expect(state.isLoadingConversation).toBe(true);
    expect(state.activeMessages).toEqual([]);

    // Active conv-2 resolves -> populates messages and clears loading flag
    const conv2Msgs: Message[] = [{ id: 'm2', conversationId: 'conv-2', role: 'user', content: 'New', timestamp: 2 }];
    resolveConv2(conv2Msgs);
    await p2;
    expect(state.isLoadingConversation).toBe(false);
    expect(state.activeMessages).toEqual(conv2Msgs);

    // DB failure clears loading flag cleanly
    (dbService.getMessagesForConversation as jest.MockedFunction<typeof dbService.getMessagesForConversation>)
      .mockRejectedValueOnce(new Error('DB error'));
    await expect(storeService.switchConversation('conv-3', null)).rejects.toThrow('DB error');
    expect(state.isLoadingConversation).toBe(false);
  });

  it('deletes project chat images only when deleteConversations is true', async () => {
    const projectMsgs: Message[] = [
      {
        id: 'pm1',
        conversationId: 'pconv-1',
        role: 'assistant',
        content: 'Upscaled',
        timestamp: 1,
        attachment: { type: 'generated-image', name: 'up.png', url: 'http://localhost:5000/api/upscale/images/up.png' },
      },
    ];
    (dbService.deleteProject as jest.MockedFunction<typeof dbService.deleteProject>)
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce(projectMsgs);

    await storeService.deleteProject('proj-1', false);
    expect(imageCleanupService.deleteImagesForMessages).not.toHaveBeenCalled();
    expect(fileCleanupService.deleteFilesForMessages).not.toHaveBeenCalled();

    await storeService.deleteProject('proj-2', true);
    expect(imageCleanupService.deleteImagesForMessages).toHaveBeenCalledWith(projectMsgs);
    expect(fileCleanupService.deleteFilesForMessages).toHaveBeenCalledWith(projectMsgs);
  });

  it('cleans up temporary chat images when starting a new chat or switching conversations', async () => {
    const tempMsgs: Message[] = [
      {
        id: 'tm1',
        role: 'assistant',
        content: 'Temp image',
        timestamp: 1,
        attachment: { type: 'generated-image', name: 'temp.png', url: 'http://localhost:5000/api/image-gen/images/temp.png' },
      },
    ];
    state.isTemporaryChat = true;
    state.activeMessages = tempMsgs;

    storeService.startNewChat();
    expect(imageCleanupService.deleteImagesForMessages).toHaveBeenCalledWith(tempMsgs, undefined);
    expect(fileCleanupService.deleteFilesForMessages).toHaveBeenCalledWith(tempMsgs, undefined);
    expect(state.isTemporaryChat).toBe(false);
    expect(state.activeMessages).toEqual([]);
  });

  it('deletes orphaned images when removing a message on retry while preserving active references', async () => {
    const removedMsg: Message = {
      id: 'old-a',
      conversationId: 'conv-1',
      role: 'assistant',
      content: 'Old',
      timestamp: 2,
      attachment: { type: 'generated-image', name: 'old.png', url: 'http://localhost:5000/api/image-gen/images/old.png' },
    };
    const remainingUserMsg: Message = {
      id: 'u1',
      conversationId: 'conv-1',
      role: 'user',
      content: 'Prompt',
      timestamp: 1,
      stagedImages: [{ imageId: 's1', fileName: 's1.png', imageUrl: 'http://localhost:5000/api/upscale/uploads/s1.png', width: 100, height: 100 }],
    };
    state.activeConversationId = 'conv-1';
    state.activeMessages = [remainingUserMsg];
    (dbService.deleteMessage as jest.MockedFunction<typeof dbService.deleteMessage>).mockResolvedValueOnce(removedMsg);

    await storeService.removeMessageFromDB('old-a');

    expect(imageCleanupService.deleteImagesForMessages).toHaveBeenCalledWith([removedMsg], {
      excludeMessages: [remainingUserMsg],
    });
    expect(fileCleanupService.deleteFilesForMessages).toHaveBeenCalledWith([removedMsg], {
      excludeMessages: [remainingUserMsg],
    });
  });
});

describe('StoreService BUG-08 race-condition fixes', () => {
  beforeEach(() => {
    state.conversations = [];
    state.projects = [];
    state.activeProjectSources = [];
    state.projectConversations = [];
    state.activeProjectId = null;
    state.activeConversationId = null;
    state.activeMessages = [];
    state.isGenerating = false;
    state.isLoadingConversation = false;
    state.isTemporaryChat = false;
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  it('clears project state and increments projectSelectionId on startTempChat', () => {
    state.activeProjectId = 'proj-1';
    state.projectConversations = [{ id: 'c1', name: 'Chat', createdAt: 1, updatedAt: 1, isTemporary: false, projectId: 'proj-1' }];
    state.activeProjectSources = [{ id: 's1', projectId: 'proj-1', type: 'text', title: 'Doc', content: 'abc', createdAt: 1 }];
    const prevProjectSelectionId = storeService.projectSelectionId;
    const prevConversationSelectionId = storeService.conversationSelectionId;

    storeService.startTempChat();

    expect(state.isTemporaryChat).toBe(true);
    expect(state.activeProjectId).toBeNull();
    expect(state.projectConversations).toEqual([]);
    expect(state.activeProjectSources).toEqual([]);
    expect(state.activeConversationId).toBeNull();
    expect(state.activeMessages).toEqual([]);
    expect(storeService.projectSelectionId).toBe(prevProjectSelectionId + 1);
    expect(storeService.conversationSelectionId).toBe(prevConversationSelectionId + 1);
  });

  it('increments conversationSelectionId when deleting the active conversation so in-flight switchConversation is ignored', async () => {
    let resolveMessages!: (msgs: Message[]) => void;
    (dbService.getMessagesForConversation as jest.MockedFunction<typeof dbService.getMessagesForConversation>).mockImplementationOnce(
      () => new Promise(resolve => { resolveMessages = resolve; }),
    );
    const switchPromise = storeService.switchConversation('conv-1', null);
    await storeService.deleteConversation('conv-1');

    resolveMessages([{ id: 'stale', conversationId: 'conv-1', role: 'user', content: 'stale', timestamp: 1 }]);
    await switchPromise;

    expect(state.activeConversationId).toBeNull();
    expect(state.activeMessages).toEqual([]);
    expect(state.isLoadingConversation).toBe(false);
  });

  it('tracks isLoadingConversation across rapid switchConversation calls and resets on failure', async () => {
    let resolveConv1!: (msgs: Message[]) => void;
    let resolveConv2!: (msgs: Message[]) => void;
    (dbService.getMessagesForConversation as jest.MockedFunction<typeof dbService.getMessagesForConversation>)
      .mockImplementationOnce(() => new Promise(resolve => { resolveConv1 = resolve; }))
      .mockImplementationOnce(() => new Promise(resolve => { resolveConv2 = resolve; }));

    const p1 = storeService.switchConversation('conv-1', null);
    expect(state.isLoadingConversation).toBe(true);
    expect(state.activeConversationId).toBe('conv-1');

    const p2 = storeService.switchConversation('conv-2', null);
    expect(state.isLoadingConversation).toBe(true);
    expect(state.activeConversationId).toBe('conv-2');

    // Stale conv-1 resolves first -> ignored, still loading conv-2
    resolveConv1([{ id: 'm1', conversationId: 'conv-1', role: 'user', content: 'Old', timestamp: 1 }]);
    await p1;
    expect(state.isLoadingConversation).toBe(true);
    expect(state.activeMessages).toEqual([]);

    // Active conv-2 resolves -> populates messages and clears loading flag
    const conv2Msgs: Message[] = [{ id: 'm2', conversationId: 'conv-2', role: 'user', content: 'New', timestamp: 2 }];
    resolveConv2(conv2Msgs);
    await p2;
    expect(state.isLoadingConversation).toBe(false);
    expect(state.activeMessages).toEqual(conv2Msgs);

    // DB failure clears loading flag cleanly
    (dbService.getMessagesForConversation as jest.MockedFunction<typeof dbService.getMessagesForConversation>)
      .mockRejectedValueOnce(new Error('DB error'));
    await expect(storeService.switchConversation('conv-3', null)).rejects.toThrow('DB error');
    expect(state.isLoadingConversation).toBe(false);
  });

  it('tracks and resets activeWorkflowId on conversation transitions', () => {
    storeService.setActiveWorkflow('wf-123');
    expect(state.activeWorkflowId).toBe('wf-123');
    expect(typeof state.activeWorkflowStartedAt).toBe('number');

    storeService.startNewChat();
    expect(state.activeWorkflowId).toBeNull();
    expect(state.activeWorkflowStartedAt).toBeNull();

    storeService.setActiveWorkflow('wf-456');
    storeService.startTempChat();
    expect(state.activeWorkflowId).toBeNull();
    expect(state.activeWorkflowStartedAt).toBeNull();
  });

  it('commits based on message.conversationId and updates conversation ordering in memory without reloading DB', async () => {
    state.conversations = [
      { id: 'conv-2', name: 'Newer', createdAt: 10, updatedAt: 20, isTemporary: false },
      { id: 'conv-1', name: 'Older', createdAt: 5, updatedAt: 10, isTemporary: false },
    ];
    state.isTemporaryChat = true; // Simulate user opening a temp chat while conv-1 finishes persisting

    const regularMsg: Message = { id: 'm1', conversationId: 'conv-1', role: 'assistant', content: 'Saved', timestamp: 50 };
    await storeService.commitMessageToDB(regularMsg);

    expect(dbService.addMessage).toHaveBeenCalledWith(regularMsg);
    expect(dbService.getSavedConversations).not.toHaveBeenCalled();
    expect(state.conversations.map(c => c.id)).toEqual(['conv-1', 'conv-2']);
    expect(state.conversations[0].updatedAt).toBe(50);

    (dbService.addMessage as jest.Mock).mockClear();
    state.isTemporaryChat = false;
    await storeService.commitMessageToDB({ id: 'tm1', role: 'assistant', content: 'Temp', timestamp: 60 });
    expect(dbService.addMessage).not.toHaveBeenCalled();
  });
});

describe('StoreService.removeMessagesFrom', () => {
  beforeEach(() => {
    state.conversations = [];
    state.projects = [];
    state.activeProjectSources = [];
    state.projectConversations = [];
    state.activeProjectId = null;
    state.activeConversationId = null;
    state.activeMessages = [];
    state.isGenerating = false;
    state.isLoadingConversation = false;
    state.isTemporaryChat = false;
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  it('removes trailing messages from UI and DB and cleans up their generated and staged images', async () => {
    const keptUser: Message = {
      id: 'u1',
      conversationId: 'conv-1',
      role: 'user',
      content: 'First prompt',
      timestamp: 1,
      stagedImages: [{ imageId: 'keep-1', fileName: 'keep-1.png', imageUrl: 'http://localhost:5000/api/upscale/uploads/keep-1.png', width: 100, height: 100 }],
    };
    const trailingAssistant: Message = {
      id: 'a1',
      conversationId: 'conv-1',
      role: 'assistant',
      content: 'First answer',
      timestamp: 2,
      attachment: { type: 'generated-image', name: 'gen.png', url: 'http://localhost:5000/api/image-gen/images/gen.png' },
    };
    const trailingUser: Message = {
      id: 'u2',
      conversationId: 'conv-1',
      role: 'user',
      content: 'Second prompt',
      timestamp: 3,
      stagedImages: [{ imageId: 'drop-1', fileName: 'drop-1.png', imageUrl: 'http://localhost:5000/api/upscale/uploads/drop-1.png', width: 200, height: 200 }],
    };

    state.activeConversationId = 'conv-1';
    state.activeMessages = [keptUser, trailingAssistant, trailingUser];
    (dbService.deleteMessages as jest.MockedFunction<typeof dbService.deleteMessages>).mockResolvedValueOnce([
      trailingAssistant,
      trailingUser,
    ]);

    await storeService.removeMessagesFrom(['a1', 'u2']);

    expect(state.activeMessages).toEqual([keptUser]);
    expect(dbService.deleteMessages).toHaveBeenCalledWith(['a1', 'u2']);
    expect(dbService.getSavedConversations).toHaveBeenCalled();
    expect(imageCleanupService.deleteImagesForMessages).toHaveBeenCalledWith(
      [trailingAssistant, trailingUser],
      { excludeMessages: [keptUser] },
    );
    expect(fileCleanupService.deleteFilesForMessages).toHaveBeenCalledWith(
      [trailingAssistant, trailingUser],
      { excludeMessages: [keptUser] },
    );
  });

  it('skips DB deletion in temporary chats while still cleaning up server image refs', async () => {
    const keptUser: Message = { id: 'u1', role: 'user', content: 'Hello', timestamp: 1 };
    const trailingAssistant: Message = {
      id: 'a1',
      role: 'assistant',
      content: 'Image',
      timestamp: 2,
      attachment: { type: 'generated-image', name: 'temp.png', url: 'http://localhost:5000/api/image-gen/images/temp.png' },
    };

    state.isTemporaryChat = true;
    state.activeMessages = [keptUser, trailingAssistant];

    await storeService.removeMessagesFrom(['a1']);

    expect(state.activeMessages).toEqual([keptUser]);
    expect(dbService.deleteMessages).not.toHaveBeenCalled();
    expect(imageCleanupService.deleteImagesForMessages).toHaveBeenCalledWith([trailingAssistant], {
      excludeMessages: [keptUser],
    });
    expect(fileCleanupService.deleteFilesForMessages).toHaveBeenCalledWith([trailingAssistant], {
      excludeMessages: [keptUser],
    });
  });
});
