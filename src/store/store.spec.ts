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
    deleteConversation: jest.fn(async () => []),
    deleteProject: jest.fn(async () => []),
    deleteMessage: jest.fn(async () => undefined),
  },
}));

jest.mock('../services/image-cleanup.service', () => ({
  imageCleanupService: {
    deleteImagesForMessages: jest.fn(async () => {}),
    flushPendingDeletions: jest.fn(async () => {}),
  },
}));

import { dbService } from '../services/database.service';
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
    expect(state.activeConversationId).toBeNull();
    expect(state.activeMessages).toEqual([]);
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

    await storeService.deleteProject('proj-2', true);
    expect(imageCleanupService.deleteImagesForMessages).toHaveBeenCalledWith(projectMsgs);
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
  });
});
