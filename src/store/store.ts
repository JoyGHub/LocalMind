import { createStore } from '@stencil/store';
import { dbService } from '../services/database.service';
import { fileCleanupService } from '../services/file-cleanup.service';
import { imageCleanupService } from '../services/image-cleanup.service';
import { Conversation, LocalMindState, Message, ProjectSource } from '../types/interfaces';
import { nanoid } from 'nanoid';
import type { MapWidgetData } from '../utils/utility';
import { appendMessagePart, getMessageAttachments, getMessageParts } from '../utils/message-parts';
import { sanitizeWidgetState } from '../utils/conversation-widgets';

const { state } = createStore<LocalMindState>({
  conversations: [],
  projects: [],
  activeProjectSources: [],
  projectConversations: [],
  activeProjectId: null,
  activeConversationId: null,
  activeMessages: [],
  activeWorkflowId: null,
  activeWorkflowStartedAt: null,
  isGenerating: false,
  isCompacting: false,
  isLoadingConversation: false,
  isTemporaryChat: false,
});

export class StoreService {
  conversationSelectionId = 0;
  projectSelectionId = 0;

  setActiveWorkflow(id: string | null) {
    state.activeWorkflowId = id;
    state.activeWorkflowStartedAt = id ? Date.now() : null;
  }

  async initApp() {
    await this.loadConversations();
    await this.loadProjects();
    void imageCleanupService.flushPendingDeletions();
    void fileCleanupService.flushPendingDeletions();
  }

  cleanupTemporaryChatImages(options?: { keepalive?: boolean }) {
    if (state.isTemporaryChat && state.activeMessages.length > 0) {
      const tempMessages = [...state.activeMessages];
      void imageCleanupService.deleteImagesForMessages(tempMessages, options);
      void fileCleanupService.deleteFilesForMessages(tempMessages, options);
    }
  }

  async loadConversations() {
    state.conversations = await dbService.getSavedConversations();
    if (state.activeProjectId) {
      await this.loadProjectConversations(state.activeProjectId);
    }
  }

  async loadProjects() {
    state.projects = await dbService.getProjects();
  }

  async selectProject(projectId: string) {
    this.cleanupTemporaryChatImages();
    const selectionId = ++this.projectSelectionId;
    this.conversationSelectionId++;
    state.activeProjectId = projectId;
    state.activeConversationId = null;
    state.activeMessages = [];
    state.activeWorkflowId = null;
    state.activeWorkflowStartedAt = null;
    state.isLoadingConversation = false;
    state.isTemporaryChat = false;
    state.projectConversations = [];
    state.activeProjectSources = [];
    const [conversations, sources] = await Promise.all([
      dbService.getProjectConversations(projectId),
      dbService.getProjectSources(projectId),
    ]);
    if (selectionId === this.projectSelectionId && state.activeProjectId === projectId) {
      state.projectConversations = conversations;
      state.activeProjectSources = sources;
    }
  }

  async createProject(name: string) {
    const project = await dbService.createProject(name);
    await this.loadProjects();
    await this.selectProject(project.id);
    return project;
  }

  async assignConversationToProject(conversationId: string, projectId: string | null) {
    await dbService.assignConversationToProject(conversationId, projectId);
    await this.loadConversations();
    if (state.activeConversationId === conversationId) {
      const selectionId = ++this.projectSelectionId;
      state.activeProjectId = projectId;
      state.projectConversations = [];
      state.activeProjectSources = [];
      if (projectId) {
        const [conversations, sources] = await Promise.all([
          dbService.getProjectConversations(projectId),
          dbService.getProjectSources(projectId),
        ]);
        if (selectionId === this.projectSelectionId && state.activeProjectId === projectId) {
          state.projectConversations = conversations;
          state.activeProjectSources = sources;
        }
      }
    } else if (state.activeProjectId) {
      await this.loadProjectConversations(state.activeProjectId);
    }
  }

  async loadProjectConversations(projectId: string) {
    const selectionId = this.projectSelectionId;
    const conversations = await dbService.getProjectConversations(projectId);
    if (selectionId === this.projectSelectionId && state.activeProjectId === projectId) {
      state.projectConversations = conversations;
    }
  }

  startNewChat() {
    this.cleanupTemporaryChatImages();
    this.conversationSelectionId++;
    this.projectSelectionId++;
    state.activeProjectId = null;
    state.activeProjectSources = [];
    state.activeConversationId = null;
    state.activeMessages = [];
    state.activeWorkflowId = null;
    state.activeWorkflowStartedAt = null;
    state.projectConversations = [];
    state.isLoadingConversation = false;
    state.isTemporaryChat = false;
  }

  startTempChat() {
    this.cleanupTemporaryChatImages();
    this.conversationSelectionId++;
    this.projectSelectionId++;
    state.activeProjectId = null;
    state.projectConversations = [];
    state.activeProjectSources = [];
    state.activeConversationId = null;
    state.activeMessages = [];
    state.activeWorkflowId = null;
    state.activeWorkflowStartedAt = null;
    state.isLoadingConversation = false;
    state.isTemporaryChat = true;
  }

  async switchConversation(id: string, projectId: string | null) {
    this.cleanupTemporaryChatImages();
    const selectionId = ++this.conversationSelectionId;
    state.isLoadingConversation = true;
    state.activeConversationId = id;
    state.isTemporaryChat = false;
    state.activeMessages = [];
    state.activeWorkflowId = null;
    state.activeWorkflowStartedAt = null;
    try {
      if (state.activeProjectId !== projectId) {
        const projectSelectionId = ++this.projectSelectionId;
        state.activeProjectId = projectId;
        state.projectConversations = [];
        state.activeProjectSources = [];
        if (projectId) {
          const [conversations, sources] = await Promise.all([
            dbService.getProjectConversations(projectId),
            dbService.getProjectSources(projectId),
          ]);
          if (projectSelectionId === this.projectSelectionId && state.activeProjectId === projectId) {
            state.projectConversations = conversations;
            state.activeProjectSources = sources;
          }
        }
      }
      const messages = await dbService.getMessagesForConversation(id);
      if (selectionId === this.conversationSelectionId && state.activeConversationId === id) {
        state.activeMessages = messages;
        state.isLoadingConversation = false;
      }
    } catch (error) {
      if (selectionId === this.conversationSelectionId) {
        state.isLoadingConversation = false;
      }
      throw error;
    }
  }

  async renameConversation(id: string, newName: string) {
    await dbService.updateConversationName(id, newName);
    await this.loadConversations();
  }

  async renameProject(id: string, newName: string) {
    await dbService.renameProject(id, newName);
    await this.loadProjects();
  }

  async deleteProject(id: string, deleteConversations: boolean = false) {
    const wasActiveProject = state.activeProjectId === id;
    const activeConversationId = wasActiveProject ? state.activeConversationId : null;
    const activeMessagesSnapshot = deleteConversations && wasActiveProject && activeConversationId ? [...state.activeMessages] : [];

    const deletedMessages = await dbService.deleteProject(id, deleteConversations);

    if (state.activeProjectId === id) {
      this.projectSelectionId++;
      state.activeProjectId = null;
      state.projectConversations = [];
      state.activeProjectSources = [];
      if (deleteConversations && activeConversationId && state.activeConversationId === activeConversationId) {
        this.conversationSelectionId++;
        state.activeConversationId = null;
        state.activeMessages = [];
        state.activeWorkflowId = null;
        state.activeWorkflowStartedAt = null;
        state.isLoadingConversation = false;
        state.isTemporaryChat = false;
      }
    }

    await this.loadProjects();
    await this.loadConversations();

    if (deleteConversations) {
      const removed = [...deletedMessages, ...activeMessagesSnapshot];
      await Promise.all([
        imageCleanupService.deleteImagesForMessages(removed),
        fileCleanupService.deleteFilesForMessages(removed),
      ]);
    }
  }

  async addProjectSource(source: ProjectSource) {
    await dbService.addProjectSource(source);
    if (state.activeProjectId === source.projectId) {
      state.activeProjectSources = [...state.activeProjectSources, source].sort((a, b) => a.createdAt - b.createdAt);
    }
  }

  async updateProjectSource(source: ProjectSource) {
    await dbService.updateProjectSource(source);
    if (state.activeProjectId === source.projectId) {
      state.activeProjectSources = state.activeProjectSources.map(existing => (existing.id === source.id ? source : existing));
    }
  }

  async removeProjectSource(sourceId: string) {
    await dbService.deleteProjectSource(sourceId);
    state.activeProjectSources = state.activeProjectSources.filter(source => source.id !== sourceId);
  }

  async deleteConversation(id: string) {
    const wasActive = state.activeConversationId === id;
    const activeMessagesSnapshot = wasActive ? [...state.activeMessages] : [];
    if (wasActive) {
      this.conversationSelectionId++;
    }
    const deletedMessages = await dbService.deleteConversation(id);
    await this.loadConversations();

    if (state.activeConversationId === id) {
      this.conversationSelectionId++;
      state.activeConversationId = null;
      state.activeMessages = [];
      state.activeWorkflowId = null;
      state.activeWorkflowStartedAt = null;
      state.isLoadingConversation = false;
    }

    const removed = [...deletedMessages, ...activeMessagesSnapshot];
    await Promise.all([
      imageCleanupService.deleteImagesForMessages(removed),
      fileCleanupService.deleteFilesForMessages(removed),
    ]);
  }

  // --- NEW WORKFLOW METHODS ---

  async createNewConversation(firstPrompt: string): Promise<string> {
    const selectionId = ++this.conversationSelectionId;
    const id = nanoid();
    const name = firstPrompt.length > 30 ? `${firstPrompt.substring(0, 30)}...` : firstPrompt;

    await dbService.createConversation(id, name, false, state.activeProjectId);
    await this.loadConversations();

    if (selectionId === this.conversationSelectionId) {
      state.activeConversationId = id;
      state.activeMessages = [];
      state.isLoadingConversation = false;
    }

    return id;
  }

  pushMessageToUI(message: Message) {
    state.activeMessages = [...state.activeMessages, message];
  }

  updateMessageInUI(id: string, updates: Partial<Message>) {
    state.activeMessages = state.activeMessages.map(msg => (msg.id === id ? { ...msg, ...updates } : msg));
  }

  async appendMapWidgetToMessage(messageId: string, mapData: MapWidgetData): Promise<void> {
    const persistedMessage = await dbService.appendMapWidgetToMessage(messageId, mapData);
    if (persistedMessage) {
      this.updateMessageInUI(messageId, { mapWidgets: persistedMessage.mapWidgets, parts: persistedMessage.parts });
      return;
    }

    const activeMessage = state.activeMessages.find(message => message.id === messageId);
    if (!activeMessage) {
      throw new Error('Could not find the assistant message for the map results.');
    }

    this.updateMessageInUI(messageId, {
      mapWidgets: [...(activeMessage.mapWidgets ?? []), mapData],
      parts: appendMessagePart(getMessageParts(activeMessage), { type: 'map', mapData }),
    });
  }

  async updateWidgetState(widgetId: string, rawState: Record<string, unknown> | undefined): Promise<void> {
    if (!widgetId) return;
    const nextState = rawState === undefined ? undefined : sanitizeWidgetState(rawState);

    let ownerMessage: Message | undefined;
    for (let i = state.activeMessages.length - 1; i >= 0; i--) {
      const msg = state.activeMessages[i];
      if (getMessageAttachments(msg).some(att => att.type === 'widget' && att.id === widgetId)) {
        ownerMessage = msg;
        break;
      }
    }
    if (!ownerMessage) return;

    const updatedAttachments = ownerMessage.attachments?.map(att =>
      att.type === 'widget' && att.id === widgetId ? { ...att, state: nextState } : att,
    );
    const updatedSingleAttachment =
      ownerMessage.attachment?.type === 'widget' && ownerMessage.attachment.id === widgetId
        ? { ...ownerMessage.attachment, state: nextState }
        : ownerMessage.attachment;

    this.updateMessageInUI(ownerMessage.id, {
      ...(updatedAttachments ? { attachments: updatedAttachments } : {}),
      ...(updatedSingleAttachment ? { attachment: updatedSingleAttachment } : {}),
    });

    if (!state.isTemporaryChat && ownerMessage.conversationId) {
      await dbService.updateWidgetState(ownerMessage.id, widgetId, nextState);
    }
  }

  removeMessageFromUI(id: string) {
    state.activeMessages = state.activeMessages.filter(msg => msg.id !== id);
  }

  async removeMessageFromDB(id: string) {
    const deletedMessage = await dbService.deleteMessage(id);
    await this.loadConversations();
    if (deletedMessage) {
      const remainingMessages =
        deletedMessage.conversationId && deletedMessage.conversationId !== state.activeConversationId
          ? await dbService.getMessagesForConversation(deletedMessage.conversationId)
          : state.activeMessages;
      await Promise.all([
        imageCleanupService.deleteImagesForMessages([deletedMessage], {
          excludeMessages: remainingMessages,
        }),
        fileCleanupService.deleteFilesForMessages([deletedMessage], {
          excludeMessages: remainingMessages,
        }),
      ]);
    }
  }

  async removeMessagesFrom(ids: string[]) {
    if (ids.length === 0) return;

    const idSet = new Set(ids);
    const uiRemoved = state.activeMessages.filter(msg => idSet.has(msg.id));
    state.activeMessages = state.activeMessages.filter(msg => !idSet.has(msg.id));

    if (state.isTemporaryChat) {
      await Promise.all([
        imageCleanupService.deleteImagesForMessages(uiRemoved, {
          excludeMessages: state.activeMessages,
        }),
        fileCleanupService.deleteFilesForMessages(uiRemoved, {
          excludeMessages: state.activeMessages,
        }),
      ]);
      return;
    }

    const dbRemoved = await dbService.deleteMessages(ids);
    await this.loadConversations();

    const deletedById = new Map<string, Message>();
    for (const msg of [...uiRemoved, ...dbRemoved]) {
      deletedById.set(msg.id, msg);
    }
    const deletedMessages = Array.from(deletedById.values());
    if (deletedMessages.length > 0) {
      const targetConversationId = deletedMessages[0].conversationId;
      const remainingMessages =
        targetConversationId && targetConversationId !== state.activeConversationId
          ? await dbService.getMessagesForConversation(targetConversationId)
          : state.activeMessages;
      await Promise.all([
        imageCleanupService.deleteImagesForMessages(deletedMessages, {
          excludeMessages: remainingMessages,
        }),
        fileCleanupService.deleteFilesForMessages(deletedMessages, {
          excludeMessages: remainingMessages,
        }),
      ]);
    }
  }

  async commitMessageToDB(message: Message) {
    const conversationId = message.conversationId;
    if (!conversationId) {
      return;
    }

    const existingConv = state.conversations.find(conv => conv.id === conversationId);
    if (existingConv?.isTemporary) {
      return;
    }

    await dbService.addMessage(message);

    const updateConversationList = (list: Conversation[]): Conversation[] => {
      const index = list.findIndex(conv => conv.id === conversationId);
      if (index === -1) return list;
      const current = list[index];
      const nextUpdatedAt = Math.max(current.updatedAt, message.timestamp);
      if (nextUpdatedAt === current.updatedAt && index === 0) return list;
      const updated: Conversation = { ...current, updatedAt: nextUpdatedAt };
      return [updated, ...list.slice(0, index), ...list.slice(index + 1)].sort((a, b) => b.updatedAt - a.updatedAt);
    };

    const nextConversations = updateConversationList(state.conversations);
    if (nextConversations !== state.conversations) {
      state.conversations = nextConversations;
    }
    const nextProjectConversations = updateConversationList(state.projectConversations);
    if (nextProjectConversations !== state.projectConversations) {
      state.projectConversations = nextProjectConversations;
    }
  }
}

export const storeService = new StoreService();
export default state;
