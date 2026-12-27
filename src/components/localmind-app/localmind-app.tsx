import { Component, State, Element, Listen, h } from '@stencil/core';
import { bytesToGbMb } from '../../utils/utils';
import { ollamaService } from '../../services/ollama.service';
import { Alert } from '../../services/alert.service';
import { ChartAttachment, DiffAttachment, MathPlotAttachment, Message, OllamaModel, PdfAttachment, StagedFileInfo, StagedImageInfo, ThinkingLevel } from '../../types/interfaces';
import { appendMessagePart, getMessageAttachments, getMessageParts } from '../../utils/message-parts';
import { attachmentService } from '../../services/attachment.service';
import state, { storeService } from '../../store/store';
import { NotificationService } from '../../services/notification.service';
import { chatService } from '../../services/chat.service';
import { settingsService, settingsState } from '../../services/settings.service';
import type { MapWidgetEventDetail } from '../../utils/utility';
import { fileCleanupService } from '../../services/file-cleanup.service';
import { fileUploadService } from '../../services/file-upload.service';
import { imageCleanupService } from '../../services/image-cleanup.service';
import { upscalerService } from '../../services/upscaler.service';
import { getOllamaToolsSchema } from '../../services/tools';
import { hasFileAnalysisTools } from '../../utils/conversation-files';
import { findWidgetInMessages } from '../../utils/conversation-widgets';
import { audioRecorderService } from '../../services/speech-recognition.service';
import { getPendingAskUserMessage } from '../../utils/ask-user';
import {
  getActiveCompactionMessage,
  getDisplayAnchorMessageIdForCompaction,
  getTrailingMessageIdsForTruncation,
  isCompactionSummaryMessage,
} from '../../utils/compaction';
import { extractModelContextLength, formatCompactTokens } from '../../utils/context-window';
import { isCloudModelName, mergeCostBreakdowns } from '../../utils/cloud-cost';
import { cloudPricingService } from '../../services/cloud-pricing.service';
import { secretsService } from '../../services/secrets.service';
import { compactionService } from '../../services/compaction.service';
import type { SearchConversationSelection } from '../../services/conversation-search.service';
import { isHolidaySeason, isSnowfallActive } from '../../utils/holiday-season';
import { getWorkflowAnswerText } from '../../utils/workflow-view';
import { ChatAutoScrollController } from '../../utils/chat-auto-scroll';
import { buildChatTurns, ChatTurn, findActiveTurnId, TurnGeometry } from '../../utils/chat-turns';
import type { TurnSelectDetail } from '../localmind-chat-navigator/localmind-chat-navigator';

@Component({
  tag: 'localmind-app',
  styleUrl: 'localmind-app.css',
  shadow: true,
  assetsDirs: ['assets'],
})
export class LocalMindApp {
  @Element() el!: HTMLElement;

  @State() promptText: string = '';
  @State() models: OllamaModel[] = [];
  @State() selectedModel!: OllamaModel;
  @State() requestIsPending!: boolean;
  @State() isWritingAnswer!: boolean;
  @State() thinkingLevel: ThinkingLevel = 'off';
  @State() isAppReady: boolean = false;
  @State() showSplash: boolean = true;
  @State() sidebarCollapsed: boolean = false;
  @State() highlightedMessageId: string | null = null;
  @State() showDiscardTempChatModal: boolean = false;
  @State() isCurrentlyHolidaySeason: boolean = isHolidaySeason();
  @State() fullscreenImage: { src: string; alt: string; fileName?: string; originalDownloadLabel?: string } | null = null;
  @State() fullscreenDiagram: { svg: string; title: string; fileName?: string } | null = null;
  @State() fullscreenDiff: { diff: DiffAttachment; viewMode?: 'split' | 'unified' } | null = null;
  @State() fullscreenChart: ChartAttachment | null = null;
  @State() fullscreenMathPlot: MathPlotAttachment | null = null;
  @State() fullscreenPdf: PdfAttachment | null = null;
  @State() fullscreenWidgetId: string | null = null;
  @State() sourceWidgetId: string | null = null;
  @State() isAtBottom: boolean = true;
  @State() activeTurnId: string | null = null;
  private isDiscardModalMouseDownOnBackdrop: boolean = false;
  private seasonCheckInterval: ReturnType<typeof setInterval> | null = null;
  private conversationEpoch = 0;
  private latestChatTurns: ChatTurn[] = [];
  private latestDisplayMessageCount = 0;
  private pendingConversationBottomScroll = false;
  private observedMessagesContainer: HTMLElement | null = null;
  private observedMessagesContent: HTMLElement | null = null;
  private turnResizeObserver: ResizeObserver | null = null;
  private activeTurnFrameId: number | null = null;
  private pinnedTurnId: string | null = null;
  private isProgrammaticTurnScroll = false;
  private programmaticTurnScrollTimer: ReturnType<typeof setTimeout> | null = null;

  private boundSeasonCheck = () => {
    const inSeason = isHolidaySeason();
    if (inSeason !== this.isCurrentlyHolidaySeason) {
      this.isCurrentlyHolidaySeason = inSeason;
    }
  };

  requestId = 0;
  ollamaRunning!: boolean;
  pollInterval: any;
  listenCardEl: any;
  modelsCardEl: any;
  sidebarEl: any;
  private scrollToken = 0;
  private highlightTimer: ReturnType<typeof setTimeout> | null = null;
  private scrollFrameId: number | null = null;
  private pendingMessageScroll: { conversationId: string; targetMessageId: string; token: number; attempts: number } | null = null;
  private isSyncingAfterRender = false;
  private isDisconnected = false;
  private autoScroll = new ChatAutoScrollController({
    onAtBottomChange: isAtBottom => {
      if (this.isSyncingAfterRender) {
        queueMicrotask(() => {
          if (!this.isDisconnected) {
            this.isAtBottom = this.autoScroll.isAtBottom();
          }
        });
        return;
      }
      this.isAtBottom = isAtBottom;
    },
  });

  @Listen('promptEvent')
  async handlePromptEvent(event: CustomEvent<{ text: string; files: File[] }>) {
    if (!this.selectedModel) {
      Alert.error('Please select a model first.');
      return;
    }

    const finalPrompt = event.detail.text;
    const files = event.detail.files;
    const pendingAskUserMessage = getPendingAskUserMessage(state.activeMessages);
    const requestId = ++this.requestId;
    let attachedImages: string[] = [];
    let attachedFilesData: { name: string; size: number; type: string }[] = [];
    let stagedImages: StagedImageInfo[] = [];
    let stagedFiles: StagedFileInfo[] = [];
    let hiddenContext: string | undefined = undefined;
    let messageCommitted = false;

    this.requestIsPending = true;
    try {
      if (!state.activeConversationId && !state.isTemporaryChat) {
        // Fallback name for new chats if the user sent files without text
        await storeService.createNewConversation(finalPrompt || 'File Analysis');
      }
      if (requestId !== this.requestId) return;

      if (files && files.length > 0) {
        attachedFilesData = files.map(f => ({ name: f.name, size: f.size, type: f.type }));

        const imageFiles = files.filter(file => attachmentService.isImageFile(file));
        const nonImageFiles = files.filter(file => !attachmentService.isImageFile(file));
        const supportsTools = Boolean(this.selectedModel.capabilities?.includes('tools'));
        const fileToolsActive = supportsTools && hasFileAnalysisTools(getOllamaToolsSchema());

        let fallbackNonImageFiles: File[] = [];
        if (nonImageFiles.length > 0) {
          const uploadResults = await Promise.all(
            nonImageFiles.map(async file => {
              try {
                const staged = await fileUploadService.uploadFile(file);
                if (staged.extension === 'pdf') {
                  const pageCount = await attachmentService.getPdfPageCount(file);
                  if (pageCount !== undefined) {
                    return { file, staged: { ...staged, pageCount }, offline: false, error: null as unknown };
                  }
                }
                return { file, staged, offline: false, error: null as unknown };
              } catch (err) {
                if (err instanceof TypeError) {
                  console.warn(`Failed to stage file "${file.name}" (backend unreachable):`, err);
                  return { file, staged: null, offline: true, error: null as unknown };
                }
                return { file, staged: null, offline: false, error: err };
              }
            }),
          );
          const succeededFiles = uploadResults
            .map(item => item.staged)
            .filter((item): item is StagedFileInfo => item !== null);
          const firstError = uploadResults.find(item => item.error !== null)?.error;
          if (requestId !== this.requestId) {
            if (succeededFiles.length > 0) {
              void fileCleanupService.deleteFileRefs(succeededFiles.map(item => item.fileUrl));
            }
            return;
          }
          if (firstError !== undefined) {
            if (succeededFiles.length > 0) {
              void fileCleanupService.deleteFileRefs(succeededFiles.map(item => item.fileUrl));
            }
            throw firstError;
          }
          stagedFiles = succeededFiles;
          fallbackNonImageFiles = uploadResults.filter(item => item.offline).map(item => item.file);
        }

        const filesForInlineExtraction =
          nonImageFiles.length === 0
            ? files
            : [
                ...imageFiles,
                ...nonImageFiles.filter(
                  file => !fileToolsActive || attachmentService.isSmallInlineTextFile(file) || fallbackNonImageFiles.includes(file),
                ),
              ];

        if (filesForInlineExtraction.length > 0) {
          const processed = await attachmentService.processAttachments(filesForInlineExtraction);
          if (requestId !== this.requestId) {
            if (stagedFiles.length > 0) {
              void fileCleanupService.deleteFileRefs(stagedFiles.map(item => item.fileUrl));
            }
            return;
          }

          if (processed.textContext) {
            hiddenContext = processed.textContext;
          }
          attachedImages = processed.images;
        }

        if (imageFiles.length > 0) {
          const uploadedResults = await Promise.all(
            imageFiles.map(async file => {
              try {
                return await upscalerService.uploadImage(file);
              } catch (err) {
                console.warn(`Failed to stage image "${file.name}" for backend processing:`, err);
                return null;
              }
            }),
          );
          if (requestId !== this.requestId) {
            const orphanedUrls = uploadedResults
              .filter((item): item is NonNullable<typeof item> => item !== null)
              .map(item => item.imageUrl);
            if (orphanedUrls.length > 0) {
              void imageCleanupService.deleteImageRefs(orphanedUrls);
            }
            if (stagedFiles.length > 0) {
              void fileCleanupService.deleteFileRefs(stagedFiles.map(item => item.fileUrl));
            }
            return;
          }
          stagedImages = uploadedResults
            .filter((item): item is NonNullable<typeof item> => item !== null)
            .map(({ imageId, fileName, imageUrl, width, height }) => ({
              imageId,
              fileName,
              imageUrl,
              width,
              height,
            }));
        }
      }

      if (pendingAskUserMessage) {
        await chatService.recordAskUserAnswer(finalPrompt, true, pendingAskUserMessage.id);
        if (requestId !== this.requestId) return;
      }

      const projectSourcesCount = !state.isTemporaryChat && state.activeProjectId ? state.activeProjectSources.length : 0;
      await chatService.dismissPendingToolApprovals(projectSourcesCount);
      if (requestId !== this.requestId) return;

      await chatService.addMessage(finalPrompt, true, undefined, {
        images: attachedImages.length > 0 ? attachedImages : undefined,
        stagedImages: stagedImages.length > 0 ? stagedImages : undefined,
        ...(stagedFiles.length > 0 ? { stagedFiles } : {}),
        attachedFiles: attachedFilesData.length > 0 ? attachedFilesData : undefined,
        hiddenContext: hiddenContext
      });
      messageCommitted = true;
      this.pendingConversationBottomScroll = false;
      this.clearTurnScrollPin();
      if (requestId !== this.requestId) return;

      this.isWritingAnswer = true;

      await chatService.executeWorkflow(
        this.selectedModel,
        this.thinkingLevel,
        () => {
          if (requestId !== this.requestId) return;
          this.requestIsPending = false;
          this.isWritingAnswer = false;
        },
        this.models,
      );
    } catch (error) {
      if (!messageCommitted) {
        const orphanedImageUrls = stagedImages
          .map(item => item.imageUrl)
          .filter((url): url is string => Boolean(url));
        if (orphanedImageUrls.length > 0) {
          void imageCleanupService.deleteImageRefs(orphanedImageUrls);
        }
        if (stagedFiles.length > 0) {
          void fileCleanupService.deleteFileRefs(stagedFiles.map(item => item.fileUrl));
        }
      }
      if (requestId === this.requestId) {
        Alert.error(error instanceof Error ? error.message : String(error));
      }
    } finally {
      if (requestId === this.requestId) {
        this.requestIsPending = false;
        this.isWritingAnswer = false;
      }
    }
  }

  @Listen('userQuestionAnswered')
  async handleUserQuestionAnswered(event: CustomEvent<{ answer: string; assistantMessageId: string }>) {
    if (!this.selectedModel) {
      Alert.error('Please select a model first.');
      return;
    }
    if (chatService.isStreamingAssistantMessage(event.detail.assistantMessageId)) {
      return;
    }

    const requestId = ++this.requestId;
    this.requestIsPending = true;
    this.isWritingAnswer = true;
    try {
      await chatService.submitUserAnswer(
        event.detail.answer,
        this.selectedModel,
        this.thinkingLevel,
        () => {
          if (requestId !== this.requestId) return;
          this.requestIsPending = false;
          this.isWritingAnswer = false;
        },
        event.detail.assistantMessageId,
        this.models,
      );
    } catch (error) {
      if (requestId === this.requestId) {
        Alert.error(error instanceof Error ? error.message : String(error));
      }
    } finally {
      if (requestId === this.requestId) {
        this.requestIsPending = false;
        this.isWritingAnswer = false;
      }
    }
  }

  @Listen('toolApprovalDecided')
  async handleToolApprovalDecided(
    event: CustomEvent<{ assistantMessageId: string; callIndex: number; toolName: string; approved: boolean }>,
  ) {
    if (!this.selectedModel) {
      Alert.error('Please select a model first.');
      return;
    }
    if (chatService.isStreamingAssistantMessage(event.detail.assistantMessageId)) {
      return;
    }

    const requestId = ++this.requestId;
    this.requestIsPending = true;
    this.isWritingAnswer = true;
    try {
      await chatService.resolveToolApproval(
        event.detail.assistantMessageId,
        event.detail.callIndex,
        event.detail.approved,
        this.selectedModel,
        this.thinkingLevel,
        () => {
          if (requestId !== this.requestId) return;
          this.requestIsPending = false;
          this.isWritingAnswer = false;
        },
        this.models,
      );
    } catch (error) {
      if (requestId === this.requestId) {
        Alert.error(error instanceof Error ? error.message : String(error));
      }
    } finally {
      if (requestId === this.requestId) {
        this.requestIsPending = false;
        this.isWritingAnswer = false;
      }
    }
  }

  @Listen('messageContentRevealed')
  handleMessageContentRevealed() {
    this.autoScroll.scrollToBottom();
  }

  @Listen('continueWorkflowRequested')
  async handleContinueWorkflowRequested(event: CustomEvent<{ assistantMessageId: string }>) {
    if (!this.selectedModel) {
      Alert.error('Please select a model first.');
      return;
    }

    const requestId = ++this.requestId;
    this.requestIsPending = true;
    this.isWritingAnswer = true;
    try {
      await chatService.continueWorkflow(
        event.detail.assistantMessageId,
        this.selectedModel,
        this.thinkingLevel,
        () => {
          if (requestId !== this.requestId) return;
          this.requestIsPending = false;
          this.isWritingAnswer = false;
        },
        this.models,
      );
    } catch (error) {
      if (requestId === this.requestId) {
        Alert.error(error instanceof Error ? error.message : String(error));
      }
    } finally {
      if (requestId === this.requestId) {
        this.requestIsPending = false;
        this.isWritingAnswer = false;
      }
    }
  }

  @Listen('cancelGenerationEvent')
  handleCancelGenerationEvent() {
    this.cancelActiveRequest();
  }

  @Listen('mapWidgetEvent', { target: 'window' })
  async handleMapWidgetEvent(event: CustomEvent<MapWidgetEventDetail>) {
    try {
      await storeService.appendMapWidgetToMessage(event.detail.messageId, event.detail.mapData);
      this.autoScroll.scrollToBottom();
    } catch (error) {
      Alert.error(`Could not save map results: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  @Listen('compactConversationRequested')
  async handleCompactConversationRequested() {
    await this.compactActiveConversation();
  }

  @Listen('undoCompactionRequested')
  async handleUndoCompactionRequested(event: CustomEvent<string>) {
    await this.undoCompaction(event.detail);
  }

  async compactActiveConversation() {
    if (!this.selectedModel) {
      Alert.error('Please select a model first.');
      return;
    }
    if (this.requestIsPending || this.isWritingAnswer || state.isCompacting) {
      return;
    }

    const requestId = ++this.requestId;
    this.requestIsPending = true;
    try {
      const result = await compactionService.compactConversation({
        trigger: 'manual',
        activeModel: this.selectedModel,
        availableModels: this.models,
      });
      if (!result || requestId !== this.requestId) return;

      const meta = result.compactionMessage.compaction!;
      const summary = `Compacted ${meta.compactedMessageCount} message${meta.compactedMessageCount === 1 ? '' : 's'} (~${formatCompactTokens(meta.originalTokens)} → ~${formatCompactTokens(meta.summaryTokens)} tokens).`;
      const fallbackNote = result.fellBackToActiveModel && result.configuredModelName
        ? ` Configured model "${result.configuredModelName}" was unavailable, so ${result.modelUsed.model} was used.`
        : '';
      Alert.success(`${summary}${fallbackNote}`);
    } catch (error) {
      if (requestId === this.requestId) {
        Alert.error(error instanceof Error ? error.message : String(error));
      }
    } finally {
      if (requestId === this.requestId) {
        this.requestIsPending = false;
      }
    }
  }

  async undoCompaction(compactionMessageId: string) {
    if (!compactionMessageId || this.requestIsPending || this.isWritingAnswer || state.isCompacting) {
      return;
    }
    try {
      await compactionService.undoCompaction(compactionMessageId);
      Alert.success('Compaction removed. Full conversation history will be used again.');
    } catch (error) {
      Alert.error(`Could not undo compaction: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  cancelActiveRequest() {
    this.requestId++;
    compactionService.cancel();
    chatService.cancelWorkflow();
    this.requestIsPending = false;
    this.isWritingAnswer = false;
  }

  handleMainWheel(event: WheelEvent) {
    const scrollableTarget = event.composedPath().find(target => {
      if (!(target instanceof HTMLElement) || target === event.currentTarget) return false;
      const overflowY = getComputedStyle(target).overflowY;
      if (overflowY !== 'auto' && overflowY !== 'scroll' && overflowY !== 'overlay') return false;
      if (target.scrollHeight <= target.clientHeight + 1) return false;
      return event.deltaY < 0
        ? target.scrollTop > 0
        : target.scrollTop + target.clientHeight < target.scrollHeight - 1;
    });
    if (scrollableTarget) return;

    const messages = this.el.shadowRoot?.querySelector<HTMLElement>('.messages');
    if (messages) {
      if (event.deltaY !== 0) {
        this.clearTurnScrollPin();
      }
      if (event.deltaY < 0) {
        this.autoScroll.handleWheelIntent(event.deltaY);
        messages.scrollTop += event.deltaY;
        this.autoScroll.syncBottomState();
      } else if (event.deltaY > 0) {
        messages.scrollTop += event.deltaY;
        this.autoScroll.handleWheelIntent(event.deltaY);
      }
    }
  }

  @Listen('modelSelectedEvent')
  handleModelSelectedEvent(event: CustomEvent<OllamaModel>) {
    this.selectedModel = event.detail;
  }

  @Listen('modelsUpdatedEvent')
  async handleModelsUpdatedEvent() {
    const hadNoModels = !this.models || this.models.length === 0;
    await this.getInstalledModels();

    if (this.models.length === 0) {
      this.selectedModel = undefined!;
      return;
    }

    if (hadNoModels) {
      const firstModel = this.models[0];
      settingsService.updateSetting('defaultModel', firstModel.model);
      settingsService.saveSettings();
      this.selectedModel = firstModel;
      return;
    }

    const selectedStillInstalled = this.models.some(m => m.model === this.selectedModel?.model);
    if (!selectedStillInstalled) {
      this.applyDefaultModel();
    }
  }

  @Listen('ollamaStatusChangeEvent')
  async handleOllamaStatusChangeEvent(event: CustomEvent<{ running: boolean }>) {
    const isRunning = Boolean(event.detail?.running);
    if (isRunning) {
      const wasRunning = this.ollamaRunning;
      this.ollamaRunning = true;
      if (!wasRunning || !this.models || this.models.length === 0) {
        await this.getInstalledModels();
        if (!this.selectedModel || !this.models.some(m => m.model === this.selectedModel?.model)) {
          this.applyDefaultModel();
        }
      }
    } else {
      this.ollamaRunning = false;
      this.models = [];
    }
  }

  @Listen('listenRequestedEvent')
  handleListenRequested(event: CustomEvent<{ text: string }>) {
    this.listenCardEl.show(event.detail?.text ?? '');
  }

  @Listen('fullscreenImageRequested')
  handleFullscreenImageRequested(event: CustomEvent<{ src: string; alt: string; fileName?: string; originalDownloadLabel?: string }>) {
    this.fullscreenImage = event.detail;
  }

  @Listen('fullscreenDiagramRequested')
  handleFullscreenDiagramRequested(event: CustomEvent<{ svg: string; title: string; fileName?: string }>) {
    this.fullscreenDiagram = event.detail;
  }

  @Listen('fullscreenDiffRequested')
  handleFullscreenDiffRequested(event: CustomEvent<{ diff: DiffAttachment; viewMode?: 'split' | 'unified' }>) {
    if (!event.detail?.diff) return;
    this.fullscreenDiff = event.detail;
  }

  @Listen('fullscreenChartRequested')
  handleFullscreenChartRequested(event: CustomEvent<{ chart: ChartAttachment }>) {
    if (!event.detail?.chart) return;
    this.fullscreenChart = event.detail.chart;
  }

  @Listen('fullscreenMathPlotRequested')
  handleFullscreenMathPlotRequested(event: CustomEvent<{ plot: MathPlotAttachment }>) {
    if (!event.detail?.plot) return;
    this.fullscreenMathPlot = event.detail.plot;
  }

  @Listen('fullscreenPdfRequested')
  handleFullscreenPdfRequested(event: CustomEvent<{ pdf: PdfAttachment }>) {
    if (!event.detail?.pdf) return;
    this.fullscreenPdf = event.detail.pdf;
  }

  @Listen('widgetStateChange')
  handleWidgetStateChange(event: CustomEvent<{ widgetId: string; state: Record<string, unknown> | undefined }>) {
    if (!event.detail?.widgetId) return;
    void storeService.updateWidgetState(event.detail.widgetId, event.detail.state);
  }

  @Listen('fullscreenWidgetRequested')
  handleFullscreenWidgetRequested(event: CustomEvent<{ widgetId: string }>) {
    if (!event.detail?.widgetId) return;
    this.fullscreenWidgetId = event.detail.widgetId;
  }

  @Listen('viewWidgetSourceRequested')
  handleViewWidgetSourceRequested(event: CustomEvent<{ widgetId: string }>) {
    if (!event.detail?.widgetId) return;
    this.sourceWidgetId = event.detail.widgetId;
  }

  @Listen('retryRequestedEvent')
  async handleRetryRequested(event: CustomEvent<string>) {
    await this.retryMessage(event.detail);
  }

  @Listen('editUserMessageEvent')
  async handleEditUserMessage(event: CustomEvent<{ messageId: string; content: string }>) {
    await this.editUserMessage(event.detail.messageId, event.detail.content);
  }

  @Listen('modelsCardEvent')
  handleModelsCardEvent() {
    this.modelsCardEl.show();
  }

  @Listen('thinkLevelEvent')
  handleThinkLevelEvent(event: CustomEvent<ThinkingLevel>) {
    this.thinkingLevel = event.detail;
    settingsService.updateSetting('thinkingLevel', event.detail);
    settingsService.saveSettings();
  }

  @Listen('newChatEvent')
  handleNewChatEvent() {
    this.conversationEpoch++;
    this.fullscreenDiff = null;
    this.fullscreenChart = null;
    this.fullscreenMathPlot = null;
    this.fullscreenPdf = null;
    this.fullscreenWidgetId = null;
    this.sourceWidgetId = null;
    this.activeTurnId = null;
    this.pendingConversationBottomScroll = false;
    this.clearPendingScrollAndHighlight();
    this.autoScroll.resetForConversationChange();
    this.cancelActiveRequest();
    this.applyDefaultModel();
  }

  @Listen('newChatRequested')
  handleNewChatRequested() {
    storeService.startNewChat();
    this.handleNewChatEvent();
  }

  @Listen('openModelSettingsRequested')
  handleOpenModelSettingsRequested() {
    this.sidebarEl?.openSettingsTab?.('model');
  }

  @Listen('openCloudSettingsRequested')
  handleOpenCloudSettingsRequested() {
    this.sidebarEl?.openSettingsTab?.('cloud');
  }

  @Listen('projectChangeEvent')
  handleProjectChangeEvent() {
    this.conversationEpoch++;
    this.activeTurnId = null;
    this.pendingConversationBottomScroll = false;
    this.clearPendingScrollAndHighlight();
    this.autoScroll.resetForConversationChange();
    this.cancelActiveRequest();
  }

  @Listen('sidebarToggleEvent')
  handleSidebarToggleEvent() {
    this.sidebarCollapsed = !this.sidebarCollapsed;
  }

  toggleTemporaryChat() {
    if (state.isTemporaryChat) {
      if (state.activeMessages.length > 0) {
        this.showDiscardTempChatModal = true;
        return;
      }
      this.exitTemporaryChat();
      return;
    }

    this.conversationEpoch++;
    this.activeTurnId = null;
    this.pendingConversationBottomScroll = false;
    this.clearPendingScrollAndHighlight();
    this.autoScroll.resetForConversationChange();
    storeService.startTempChat();
    this.cancelActiveRequest();
    this.applyDefaultModel();
  }

  private exitTemporaryChat() {
    this.showDiscardTempChatModal = false;
    this.conversationEpoch++;
    this.activeTurnId = null;
    this.pendingConversationBottomScroll = false;
    this.clearPendingScrollAndHighlight();
    this.autoScroll.resetForConversationChange();
    storeService.startNewChat();
    this.cancelActiveRequest();
    this.applyDefaultModel();
  }

  private cancelExitTemporaryChat() {
    this.showDiscardTempChatModal = false;
  }

  @Listen('keydown', { target: 'window' })
  handleWindowKeyDown(event: KeyboardEvent) {
    if (this.showDiscardTempChatModal && event.key === 'Escape') {
      event.preventDefault();
      this.cancelExitTemporaryChat();
    }
  }

  private handleDiscardModalMouseDown(e: MouseEvent) {
    this.isDiscardModalMouseDownOnBackdrop = (e.target as HTMLElement).classList.contains('temp-modal-backdrop');
  }

  private handleDiscardModalMouseUp(e: MouseEvent) {
    if (this.isDiscardModalMouseDownOnBackdrop && (e.target as HTMLElement).classList.contains('temp-modal-backdrop')) {
      this.cancelExitTemporaryChat();
    }
    this.isDiscardModalMouseDownOnBackdrop = false;
  }

  @Listen('conversationChangeEvent')
  handleConversationChangeEvent() {
    this.conversationEpoch++;
    this.fullscreenDiff = null;
    this.fullscreenChart = null;
    this.fullscreenMathPlot = null;
    this.fullscreenPdf = null;
    this.fullscreenWidgetId = null;
    this.sourceWidgetId = null;
    this.activeTurnId = null;
    this.clearPendingScrollAndHighlight();
    this.autoScroll.resetForConversationChange();
    this.cancelActiveRequest();
    this.pendingConversationBottomScroll = true;
  }

  @Listen('turnSelectEvent')
  handleTurnSelectEvent(event: CustomEvent<TurnSelectDetail>) {
    const detail = event.detail;
    if (!detail?.messageId) return;
    this.pendingConversationBottomScroll = false;
    this.scrollToTurn(detail);
  }

  @Listen('searchConversationSelected')
  async handleSearchConversationSelected(event: CustomEvent<SearchConversationSelection>) {
    const detail = event.detail;
    if (!detail?.conversationId) return;

    const targetMessageId = detail.displayMessageId || detail.messageId || null;
    this.clearPendingScrollAndHighlight();
    this.pendingConversationBottomScroll = !targetMessageId;
    const token = this.scrollToken;

    const needsSwitch = state.activeConversationId !== detail.conversationId || state.isTemporaryChat;
    if (needsSwitch) {
      this.conversationEpoch++;
      this.activeTurnId = null;
      this.cancelActiveRequest();
      try {
        await storeService.switchConversation(detail.conversationId, detail.projectId ?? null);
      } catch (error) {
        if (token === this.scrollToken) {
          Alert.error(`Error loading conversation: ${error instanceof Error ? error.message : String(error)}`);
        }
        return;
      }
      if (token !== this.scrollToken) return;
    }

    if (!targetMessageId) return;

    this.autoScroll.pauseAutoScroll();
    this.pendingMessageScroll = {
      conversationId: detail.conversationId,
      targetMessageId,
      token,
      attempts: 0,
    };
    this.attemptPendingMessageScroll();
  }

  private clearPendingScrollAndHighlight() {
    this.scrollToken++;
    this.pendingMessageScroll = null;
    this.highlightedMessageId = null;
    this.clearTurnScrollPin();
    if (this.highlightTimer !== null) {
      clearTimeout(this.highlightTimer);
      this.highlightTimer = null;
    }
    if (this.scrollFrameId !== null) {
      cancelAnimationFrame(this.scrollFrameId);
      this.scrollFrameId = null;
    }
  }

  private clearProgrammaticTurnScroll() {
    this.isProgrammaticTurnScroll = false;
    if (this.programmaticTurnScrollTimer !== null) {
      clearTimeout(this.programmaticTurnScrollTimer);
      this.programmaticTurnScrollTimer = null;
    }
  }

  private clearTurnScrollPin() {
    this.pinnedTurnId = null;
    this.clearProgrammaticTurnScroll();
  }

  private armProgrammaticTurnScrollFallback(timeoutMs: number) {
    if (this.programmaticTurnScrollTimer !== null) {
      clearTimeout(this.programmaticTurnScrollTimer);
    }
    this.programmaticTurnScrollTimer = setTimeout(() => {
      this.programmaticTurnScrollTimer = null;
      this.isProgrammaticTurnScroll = false;
    }, timeoutMs);
  }

  private startProgrammaticTurnScroll() {
    this.isProgrammaticTurnScroll = true;
    this.armProgrammaticTurnScrollFallback(800);
  }

  private scrollToTurn(detail: TurnSelectDetail) {
    this.clearPendingScrollAndHighlight();
    this.autoScroll.pauseAutoScroll();

    const messageElements = Array.from(this.el.shadowRoot?.querySelectorAll<HTMLElement>('localmind-message') ?? []);
    const targetEl = messageElements.find(el => el.getAttribute('data-message-id') === detail.messageId);
    const container = this.el.shadowRoot?.querySelector<HTMLElement>('.messages');

    this.activeTurnId = detail.turnId;
    this.pinnedTurnId = detail.turnId;

    if (!targetEl || !container) {
      return;
    }

    const prefersReducedMotion =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const behavior: ScrollBehavior = prefersReducedMotion ? 'auto' : 'smooth';

    const containerRect = container.getBoundingClientRect();
    const targetRect = targetEl.getBoundingClientRect();

    if (containerRect.height > 0 && targetRect.height > 0) {
      const desiredOffset = 72;
      const maxScrollTop = Math.max(0, container.scrollHeight - container.clientHeight);
      const rawNextTop = container.scrollTop + (targetRect.top - containerRect.top) - desiredOffset;
      const nextTop = Math.max(0, Math.min(maxScrollTop, rawNextTop));

      if (Math.abs(container.scrollTop - nextTop) <= 1) {
        this.clearProgrammaticTurnScroll();
      } else if (typeof container.scrollTo === 'function' && behavior === 'smooth') {
        this.startProgrammaticTurnScroll();
        container.scrollTo({ top: nextTop, behavior: 'smooth' });
      } else {
        this.clearProgrammaticTurnScroll();
        container.scrollTop = nextTop;
      }
    } else {
      if (behavior === 'smooth') {
        this.startProgrammaticTurnScroll();
      }
      targetEl.scrollIntoView?.({ behavior, block: 'start' });
    }
  }

  private handleMessagesScrollForTurns = () => {
    if (this.isProgrammaticTurnScroll) {
      this.armProgrammaticTurnScrollFallback(180);
      return;
    }
    this.pinnedTurnId = null;
    this.scheduleActiveTurnUpdate();
  };

  private handleMessagesScrollEndForTurns = () => {
    if (this.isProgrammaticTurnScroll) {
      this.clearProgrammaticTurnScroll();
      return;
    }
    this.scheduleActiveTurnUpdate();
  };

  private handleMessagesUserScrollIntent = () => {
    if (this.pinnedTurnId !== null || this.isProgrammaticTurnScroll) {
      this.clearTurnScrollPin();
      this.scheduleActiveTurnUpdate();
    }
  };

  private attachTurnTracking(container: HTMLElement | null, content: HTMLElement | null) {
    if (container === this.observedMessagesContainer && content === this.observedMessagesContent) {
      return;
    }

    this.detachTurnTracking();
    this.observedMessagesContainer = container;
    this.observedMessagesContent = content;

    if (!container) return;

    container.addEventListener('scroll', this.handleMessagesScrollForTurns, { passive: true });
    container.addEventListener('scrollend', this.handleMessagesScrollEndForTurns, { passive: true });
    container.addEventListener('wheel', this.handleMessagesUserScrollIntent, { passive: true });
    container.addEventListener('touchstart', this.handleMessagesUserScrollIntent, { passive: true });
    container.addEventListener('pointerdown', this.handleMessagesUserScrollIntent, { passive: true });

    if (typeof ResizeObserver !== 'undefined') {
      this.turnResizeObserver = new ResizeObserver(() => {
        if (!this.isProgrammaticTurnScroll && !this.pinnedTurnId) {
          this.scheduleActiveTurnUpdate();
        }
      });
      this.turnResizeObserver.observe(container);
      if (content && content !== container) {
        this.turnResizeObserver.observe(content);
      }
    }
  }

  private detachTurnTracking() {
    if (this.activeTurnFrameId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(this.activeTurnFrameId);
      this.activeTurnFrameId = null;
    }
    if (this.turnResizeObserver) {
      this.turnResizeObserver.disconnect();
      this.turnResizeObserver = null;
    }
    if (this.observedMessagesContainer) {
      this.observedMessagesContainer.removeEventListener('scroll', this.handleMessagesScrollForTurns);
      this.observedMessagesContainer.removeEventListener('scrollend', this.handleMessagesScrollEndForTurns);
      this.observedMessagesContainer.removeEventListener('wheel', this.handleMessagesUserScrollIntent);
      this.observedMessagesContainer.removeEventListener('touchstart', this.handleMessagesUserScrollIntent);
      this.observedMessagesContainer.removeEventListener('pointerdown', this.handleMessagesUserScrollIntent);
    }
    this.observedMessagesContainer = null;
    this.observedMessagesContent = null;
  }

  private scheduleActiveTurnUpdate() {
    if (this.isDisconnected) return;
    if (typeof requestAnimationFrame !== 'function') {
      this.updateActiveTurn();
      return;
    }
    if (this.activeTurnFrameId !== null) return;
    this.activeTurnFrameId = requestAnimationFrame(() => {
      this.activeTurnFrameId = null;
      this.updateActiveTurn();
    });
  }

  private updateActiveTurn() {
    if (this.isDisconnected) return;

    const turns = this.latestChatTurns;
    if (turns.length < 2) {
      if (this.activeTurnId !== null) {
        this.activeTurnId = null;
      }
      return;
    }

    if (this.pinnedTurnId) {
      const pinExists = turns.some(turn => turn.id === this.pinnedTurnId);
      if (pinExists) {
        if (this.activeTurnId !== this.pinnedTurnId) {
          this.activeTurnId = this.pinnedTurnId;
        }
        return;
      }
      this.clearTurnScrollPin();
    }

    if (this.isProgrammaticTurnScroll) {
      return;
    }

    const container = this.observedMessagesContainer ?? this.el.shadowRoot?.querySelector<HTMLElement>('.messages') ?? null;
    if (!container) return;

    const containerRect = container.getBoundingClientRect();
    const messageElements = Array.from(this.el.shadowRoot?.querySelectorAll<HTMLElement>('localmind-message') ?? []);
    const elementById = new Map<string, HTMLElement>();
    for (const el of messageElements) {
      const id = el.getAttribute('data-message-id');
      if (id) elementById.set(id, el);
    }

    const geometries: TurnGeometry[] = [];
    for (const turn of turns) {
      let minTop = Number.POSITIVE_INFINITY;
      let maxBottom = Number.NEGATIVE_INFINITY;
      for (const messageId of turn.messageIds) {
        const el = elementById.get(messageId);
        if (!el) continue;
        const rect = el.getBoundingClientRect();
        if (rect.top < minTop) minTop = rect.top;
        if (rect.bottom > maxBottom) maxBottom = rect.bottom;
      }
      if (Number.isFinite(minTop) && Number.isFinite(maxBottom)) {
        geometries.push({ id: turn.id, top: minTop, bottom: maxBottom });
      }
    }

    const nextActiveId = findActiveTurnId(geometries, {
      containerTop: containerRect.top,
      containerHeight: containerRect.height,
      scrollTop: container.scrollTop,
      scrollHeight: container.scrollHeight,
      clientHeight: container.clientHeight,
    });

    if (nextActiveId !== this.activeTurnId) {
      this.activeTurnId = nextActiveId;
    }
  }

  private attemptPendingMessageScroll() {
    const pending = this.pendingMessageScroll;
    if (!pending || pending.token !== this.scrollToken) {
      return;
    }

    if (state.activeConversationId !== pending.conversationId || state.isTemporaryChat) {
      this.pendingMessageScroll = null;
      return;
    }

    const messageElements = Array.from(this.el.shadowRoot?.querySelectorAll<HTMLElement>('localmind-message') ?? []);
    const targetEl = messageElements.find(el => el.getAttribute('data-message-id') === pending.targetMessageId);
    const container = this.el.shadowRoot?.querySelector<HTMLElement>('.messages');

    if (targetEl && container) {
      this.pendingMessageScroll = null;
      if (this.scrollFrameId !== null) {
        cancelAnimationFrame(this.scrollFrameId);
        this.scrollFrameId = null;
      }
      const containerRect = container.getBoundingClientRect();
      const targetRect = targetEl.getBoundingClientRect();
      if (containerRect.height > 0 && targetRect.height > 0) {
        const desiredOffset = Math.max(76, Math.min(180, (container.clientHeight - Math.min(targetRect.height, container.clientHeight * 0.5)) / 2));
        const nextTop = Math.max(0, container.scrollTop + (targetRect.top - containerRect.top) - desiredOffset);
        if (typeof container.scrollTo === 'function') {
          container.scrollTo({ top: nextTop, behavior: 'smooth' });
        } else {
          container.scrollTop = nextTop;
        }
      } else {
        targetEl.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
      }

      this.highlightedMessageId = pending.targetMessageId;
      this.highlightTimer = setTimeout(() => {
        if (pending.token === this.scrollToken) {
          this.highlightedMessageId = null;
        }
        this.highlightTimer = null;
      }, 2400);
      return;
    }

    if (pending.attempts >= 20) {
      this.pendingMessageScroll = null;
      return;
    }

    pending.attempts++;
    if (this.scrollFrameId !== null) {
      cancelAnimationFrame(this.scrollFrameId);
    }
    this.scrollFrameId = requestAnimationFrame(() => {
      this.scrollFrameId = null;
      this.attemptPendingMessageScroll();
    });
  }

  private handleScrollToBottomClick() {
    this.clearPendingScrollAndHighlight();
    this.autoScroll.scrollToBottom({ force: true, behavior: 'smooth' });
  }

  private syncAutoScroll() {
    this.isSyncingAfterRender = true;
    try {
      const container = this.el.shadowRoot?.querySelector<HTMLElement>('.messages') ?? null;
      const content = container?.querySelector<HTMLElement>('.messages-content') ?? null;
      this.autoScroll.attach(container, content);
      this.autoScroll.setActive(
        Boolean(this.requestIsPending || this.isWritingAnswer || state.activeWorkflowId || state.isCompacting),
      );
      if (
        this.pendingConversationBottomScroll &&
        container &&
        state.activeConversationId &&
        !state.isTemporaryChat &&
        !state.isLoadingConversation &&
        this.latestDisplayMessageCount > 0 &&
        !this.pendingMessageScroll
      ) {
        this.pendingConversationBottomScroll = false;
        this.autoScroll.snapToBottomForConversationOpen();
      } else {
        this.autoScroll.syncBottomState();
      }
      this.attachTurnTracking(container, content);
    } finally {
      this.isSyncingAfterRender = false;
    }
  }

  componentDidRender() {
    this.syncAutoScroll();
    if (this.pendingMessageScroll) {
      this.attemptPendingMessageScroll();
    }
    if (!this.isProgrammaticTurnScroll) {
      this.scheduleActiveTurnUpdate();
    }
  }

  @Listen('pagehide', { target: 'window' })
  handlePageHide() {
    storeService.cleanupTemporaryChatImages?.({ keepalive: true });
  }

  componentWillLoad() {
    this.isDisconnected = false;
    chatService.setScrollController(this.autoScroll);
    this.isCurrentlyHolidaySeason = isHolidaySeason();
    this.seasonCheckInterval = setInterval(this.boundSeasonCheck, 60 * 60 * 1000);
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', this.boundSeasonCheck);
    }
    this.initializeLocalMind();
  }

  async editUserMessage(messageId: string, content: string) {
    if (!this.selectedModel) {
      Alert.error('Please select a model first.');
      return;
    }

    if (!state.activeConversationId && !state.isTemporaryChat) {
      Alert.error('Start a conversation before editing.');
      return;
    }

    const requestId = ++this.requestId;
    this.clearTurnScrollPin();
    if (this.requestIsPending || this.isWritingAnswer) {
      chatService.cancelWorkflow();
    }

    this.requestIsPending = true;
    this.isWritingAnswer = true;
    try {
      await chatService.editAndRegenerate(
        messageId,
        content,
        this.selectedModel,
        this.thinkingLevel,
        () => {
          if (requestId !== this.requestId) return;
          this.requestIsPending = false;
          this.isWritingAnswer = false;
        },
        this.models,
      );
    } catch (error) {
      if (requestId === this.requestId) {
        Alert.error(error instanceof Error ? error.message : String(error));
      }
    } finally {
      if (requestId === this.requestId) {
        this.requestIsPending = false;
        this.isWritingAnswer = false;
      }
    }
  }

  async retryMessage(messageId: string) {
    if (!this.selectedModel) {
      Alert.error('Please select a model first.');
      return;
    }

    if (!state.activeConversationId && !state.isTemporaryChat) {
      Alert.error('Start a conversation before retrying.');
      return;
    }

    const targetIndex = state.activeMessages.findIndex(msg => msg.id === messageId);
    const targetMessage = targetIndex >= 0 ? state.activeMessages[targetIndex] : undefined;
    if (!targetMessage) {
      Alert.error('The selected response could not be found.');
      return;
    }

    if (targetMessage.role !== 'assistant') {
      Alert.error('Only assistant replies can be retried.');
      return;
    }

    const requestId = ++this.requestId;
    this.clearTurnScrollPin();
    if (this.requestIsPending || this.isWritingAnswer) {
      chatService.cancelWorkflow();
    }

    const startIndex = targetMessage.workflowId
      ? state.activeMessages.findIndex(message => message.workflowId === targetMessage.workflowId)
      : targetIndex;
    const removalStartIndex = startIndex >= 0 ? startIndex : targetIndex;
    const messageIdsToRemove = getTrailingMessageIdsForTruncation(state.activeMessages, removalStartIndex, { includeTarget: true });

    await storeService.removeMessagesFrom(messageIdsToRemove);
    if (requestId !== this.requestId) return;

    this.requestIsPending = true;
    this.isWritingAnswer = true;

    try {
      await chatService.retryAssistantResponse(
        messageId,
        this.selectedModel,
        this.thinkingLevel,
        () => {
          if (requestId !== this.requestId) return;
          this.requestIsPending = false;
          this.isWritingAnswer = false;
        },
        this.models,
      );
    } catch (error) {
      if (requestId === this.requestId) {
        Alert.error(error instanceof Error ? error.message : String(error));
      }
    } finally {
      if (requestId === this.requestId) {
        this.requestIsPending = false;
        this.isWritingAnswer = false;
      }
    }
  }

  async initializeLocalMind() {
    this.thinkingLevel = settingsState.thinkingLevel;
    await storeService.initApp();
    await this.getInstalledModels();
    if (settingsState.desktopNotificationsEnabled) {
      await NotificationService.requestPermission();
    }

    this.applyDefaultModel();

    await secretsService.loadStatus();
    if (this.isDisconnected) return;

    if (
      settingsState.ollamaCloudApiKey ||
      secretsService.isConfigured('ollama_cloud_api_key') ||
      this.models.some(m => m.isCloud)
    ) {
      void cloudPricingService.refreshBalance();
    }

    if (settingsState.keepWhisperLoaded) {
      void this.preloadInstalledWhisperModel();
    }

    setTimeout(() => {
      if (this.isDisconnected) return;
      this.isAppReady = true;

      setTimeout(() => {
        if (this.isDisconnected) return;
        this.showSplash = false;
      }, 0);
    }, 0);
  }

  disconnectedCallback() {
    this.isDisconnected = true;
    if (this.pollInterval) {
      clearInterval(this.pollInterval);
    }
    if (this.seasonCheckInterval !== null) {
      clearInterval(this.seasonCheckInterval);
      this.seasonCheckInterval = null;
    }
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this.boundSeasonCheck);
    }
    this.clearPendingScrollAndHighlight();
    this.detachTurnTracking();
    this.autoScroll.destroy();
    chatService.setScrollController(null, this.autoScroll);
  }

  private async preloadInstalledWhisperModel() {
    try {
      const status = await audioRecorderService.getStatus();
      if (!status.backendOnline) return;

      const models = await audioRecorderService.getModels();
      const selectedModelIsInstalled = models.some(model => model.id === settingsState.transcriptionModel && model.installed);
      if (selectedModelIsInstalled) {
        await audioRecorderService.preloadModel();
      }
    } catch (error) {
      console.error('Failed to preload the installed Whisper model:', error);
    }
  }

  applyDefaultModel() {
    if (settingsState.defaultModel && this.models) {
      const defaultM = this.models.find(m => m.model === settingsState.defaultModel);
      if (defaultM) {
        this.selectedModel = defaultM;
        return;
      }
    }

    if (this.models && this.models.length > 0) {
      this.selectedModel = this.models[0];
    }
  }

  async getInstalledModels() {
    try {
      const modelsResponse = await ollamaService.getInstalledModels();
      this.ollamaRunning = true;

      this.models = await Promise.all(
        modelsResponse.models.map(async (model: OllamaModel) => {
          const info = await ollamaService.getModelInfo(model.model);
          const isCloud = isCloudModelName(model.model, model);
          const size = isCloud ? 'Cloud' : bytesToGbMb(model.size);

          return {
            ...model,
            isCloud,
            capabilities: info?.capabilities ?? [],
            contextLength: extractModelContextLength(info),
            formattedSize: size,
            label: `${model.model} | ${size}`,
          };
        }),
      );

      const cloudModelNames = this.models.filter(m => m.isCloud).map(m => m.model);
      void cloudPricingService.loadPricing({ models: cloudModelNames });
    } catch (error: any) {
      this.ollamaRunning = false;
      this.models = [];
      console.warn('Unable to fetch installed Ollama models:', error);
    }
  }

  private buildWorkflowMessagesMap(): Map<string, Message[]> {
    const workflowMessagesById = new Map<string, Message[]>();
    for (const message of state.activeMessages) {
      if (!message.workflowId || (message.role !== 'assistant' && message.role !== 'tool')) {
        continue;
      }
      const existing = workflowMessagesById.get(message.workflowId);
      if (existing) {
        existing.push(message);
      } else {
        workflowMessagesById.set(message.workflowId, [message]);
      }
    }
    return workflowMessagesById;
  }

  getDisplayMessages(workflowMessagesById?: Map<string, Message[]>): Message[] {
    const displayMessages: Message[] = [];
    const workflowMap = workflowMessagesById ?? this.buildWorkflowMessagesMap();

    for (const message of state.activeMessages) {
      if (message.role === 'tool' || isCompactionSummaryMessage(message)) {
        continue;
      }

      if (message.role === 'assistant' && message.workflowId) {
        const groupedMessage = displayMessages.find(item => item.workflowId === message.workflowId);
        if (groupedMessage) {
          let groupedParts = getMessageParts(groupedMessage);
          const incomingParts = getMessageParts(message);
          const previousPart = groupedParts[groupedParts.length - 1];
          const incomingPart = incomingParts[0];
          if (
            previousPart &&
            incomingPart &&
            (previousPart.type === 'text' || previousPart.type === 'thinking') &&
            previousPart.type === incomingPart.type
          ) {
            groupedParts = appendMessagePart(groupedParts, { type: previousPart.type, content: '\n\n' });
          }

          if (message.content) {
            groupedMessage.content += groupedMessage.content ? `\n\n${message.content}` : message.content;
          }
          if (message.thinking) {
            groupedMessage.thinking = groupedMessage.thinking ? `${groupedMessage.thinking}\n\n${message.thinking}` : message.thinking;
          }
          if (message.tool_calls?.length) {
            groupedMessage.tool_calls = [...(groupedMessage.tool_calls ?? []), ...message.tool_calls];
          }
          groupedMessage.parts = incomingParts.reduce((parts, part) => appendMessagePart(parts, part), groupedParts);
          if (message.workDurationMs !== undefined) {
            groupedMessage.workDurationMs = message.workDurationMs;
          }
          if (message.generationStats) {
            const previousWorkflowCost = groupedMessage.generationStats?.workflowCost ?? groupedMessage.generationStats?.cost;
            const incomingCost = message.generationStats.cost;
            const workflowCost =
              previousWorkflowCost && incomingCost
                ? mergeCostBreakdowns(previousWorkflowCost, incomingCost)
                : (incomingCost ?? previousWorkflowCost);
            groupedMessage.generationStats = {
              ...message.generationStats,
              ...(workflowCost ? { workflowCost } : {}),
            };
          }
          const incomingAttachments = getMessageAttachments(message);
          if (incomingAttachments.length > 0) {
            const mergedAttachments = [...getMessageAttachments(groupedMessage), ...incomingAttachments];
            groupedMessage.attachments = mergedAttachments;
            groupedMessage.attachment = mergedAttachments[mergedAttachments.length - 1];
          }
          groupedMessage.timestamp = message.timestamp;
          continue;
        }
      }

      if (
        message.content.trim() !== '' ||
        message.thinking ||
        message.parts?.length ||
        message.attachment ||
        (message.attachments && message.attachments.length > 0) ||
        (message.tool_calls && message.tool_calls.length > 0) ||
        (message.attachedFiles && message.attachedFiles.length > 0) ||
        (message.images && message.images.length > 0)
      ) {
        displayMessages.push({ ...message });
      }
    }

    for (const message of displayMessages) {
      if (message.role !== 'assistant') continue;
      if (message.workflowId || message.tool_calls?.length || message.parts?.some(part => part.type === 'tool_call')) {
        const wfMessages = message.workflowId ? (workflowMap.get(message.workflowId) ?? [message]) : [message];
        message.content = getWorkflowAnswerText(wfMessages);
      }
    }

    return displayMessages;
  }

  render() {
    const workflowMessagesById = this.buildWorkflowMessagesMap();
    const displayableMessages = this.getDisplayMessages(workflowMessagesById);
    const activeCompaction = getActiveCompactionMessage(state.activeMessages);
    const compactionAnchorId = activeCompaction
      ? getDisplayAnchorMessageIdForCompaction(state.activeMessages, displayableMessages, activeCompaction)
      : null;
    const isCompacting = Boolean(state.isCompacting);
    const hasActiveWorkflowDisplay =
      Boolean(state.activeWorkflowId) && displayableMessages.some(message => message.workflowId === state.activeWorkflowId);
    const showPendingPlaceholder = isCompacting || (this.requestIsPending && !hasActiveWorkflowDisplay);
    const showScrollToBottom = !this.isAtBottom && displayableMessages.length > 0;
    const controlsDisabled = this.requestIsPending || this.isWritingAnswer || isCompacting;
    const chatTurns = buildChatTurns(displayableMessages, {
      isGenerating: Boolean(this.requestIsPending || this.isWritingAnswer || state.activeWorkflowId),
    });
    this.latestChatTurns = chatTurns;
    this.latestDisplayMessageCount = displayableMessages.length;
    const navigatorConversationKey = `${state.isTemporaryChat ? 'temp' : (state.activeConversationId ?? 'new')}:${this.conversationEpoch}`;
    const snowfallActive =
      settingsState.snowfallMode === 'always'
        ? true
        : settingsState.snowfallMode === 'off'
          ? false
          : this.isCurrentlyHolidaySeason && isSnowfallActive(settingsState.snowfallMode);

    const fullscreenWidget = this.fullscreenWidgetId
      ? findWidgetInMessages(state.activeMessages, this.fullscreenWidgetId)?.widget ?? null
      : null;
    const sourceWidget = this.sourceWidgetId
      ? findWidgetInMessages(state.activeMessages, this.sourceWidgetId)?.widget ?? null
      : null;

    return (
      <div class="wrapper">
        {this.showSplash && <localmind-splash isReady={this.isAppReady}></localmind-splash>}
        <localmind-attachment-overlay></localmind-attachment-overlay>
        <localmind-sidebar
          ref={el => (this.sidebarEl = el)}
          class={{ collapsed: this.sidebarCollapsed }}
          collapsed={this.sidebarCollapsed}
          models={this.models}
          ollamaRunning={this.ollamaRunning}
        ></localmind-sidebar>
        <main class="content" onWheel={event => this.handleMainWheel(event)}>
          <localmind-snowfall active={snowfallActive} density={settingsState.snowfallDensity}></localmind-snowfall>
          {state.activeProjectId && !state.activeConversationId && !state.isTemporaryChat ? (
            <localmind-project-view
              models={this.models}
              selectedModel={this.selectedModel}
              requestIsPending={this.requestIsPending}
              isWritingAnswer={this.isWritingAnswer}
              ollamaRunning={this.ollamaRunning}
              thinkingLevel={this.thinkingLevel}
            ></localmind-project-view>
          ) : (
            <div class="chat-layout">
              {(state.isTemporaryChat || (!state.isLoadingConversation && displayableMessages.length === 0)) && (
                <div key="chat-toolbar" class="chat-toolbar">
                  <sl-tooltip content={state.isTemporaryChat ? 'Turn off temporary chat' : 'Turn on temporary chat'} placement="bottom-end">
                    <button
                      type="button"
                      class={{ 'temp-chat-toggle': true, active: state.isTemporaryChat }}
                      onClick={() => this.toggleTemporaryChat()}
                      aria-label={state.isTemporaryChat ? 'Turn off temporary chat' : 'Turn on temporary chat'}
                      aria-pressed={state.isTemporaryChat ? 'true' : 'false'}
                    >
                      <svg class="temp-chat-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                        <path
                          d="M21 12a9 9 0 0 1-9 9 8.96 8.96 0 0 1-4.1-1L3 21l1-4.9A8.96 8.96 0 0 1 3 12a9 9 0 1 1 18 0Z"
                          stroke-dasharray="3.2 2.8"
                        />
                      </svg>
                    </button>
                  </sl-tooltip>
                </div>
              )}
              <div key="current-chat" class="current-chat">
                <div class="messages">
                  <div class="messages-content">
                    {activeCompaction && !compactionAnchorId && (
                      <localmind-compaction-divider
                        key={`compaction-${activeCompaction.id}`}
                        message={activeCompaction}
                        disabled={controlsDisabled}
                      ></localmind-compaction-divider>
                    )}
                    {displayableMessages.map((message, index) => [
                      <localmind-message
                        key={message.id}
                        data-message-id={message.id}
                        message={message}
                        history={state.activeMessages}
                        workflowMessages={message.workflowId ? (workflowMessagesById.get(message.workflowId) ?? [message]) : [message]}
                        isWorkflowLive={Boolean(message.workflowId) && message.workflowId === state.activeWorkflowId}
                        isWritingAnswer={this.isWritingAnswer && index === displayableMessages.length - 1 && message.role === 'assistant'}
                        isLastMessage={index === displayableMessages.length - 1}
                        projectSourcesCount={state.activeProjectSources?.length ?? 0}
                        codeExecutionSandboxMode={settingsState.codeExecutionSandboxMode}
                        highlighted={this.highlightedMessageId === message.id}
                        isTemporary={state.isTemporaryChat}
                      />,
                      activeCompaction && compactionAnchorId === message.id ? (
                        <localmind-compaction-divider
                          key={`compaction-${activeCompaction.id}`}
                          message={activeCompaction}
                          disabled={controlsDisabled}
                        ></localmind-compaction-divider>
                      ) : null,
                    ])}
                    {showPendingPlaceholder && (
                      <div class="agent-status-placeholder">
                        <localmind-agent-status
                          label={[{ text: isCompacting ? 'Compacting context…' : 'Thinking…' }]}
                          labelKey={isCompacting ? 'compacting' : 'thinking'}
                          shimmer={true}
                        ></localmind-agent-status>
                      </div>
                    )}
                  </div>
                  {displayableMessages.length > 0 && <div class="bottom-fade"></div>}
                </div>
              </div>
              {chatTurns.length >= 2 && (
                <div key="chat-navigator-layer" class="chat-navigator-layer">
                  <localmind-chat-navigator
                    turns={chatTurns}
                    activeTurnId={this.activeTurnId}
                    conversationKey={navigatorConversationKey}
                  ></localmind-chat-navigator>
                </div>
              )}
              {displayableMessages.length > 0 && (
                <div key="scroll-to-bottom-layer" class="scroll-to-bottom-layer">
                  <div
                    class={{ 'scroll-to-bottom-anchor': true, visible: showScrollToBottom }}
                    aria-hidden={showScrollToBottom ? undefined : 'true'}
                  >
                    <sl-tooltip content="Scroll to bottom" placement="top-end" disabled={!showScrollToBottom}>
                      <button
                        type="button"
                        class="scroll-to-bottom-button"
                        tabIndex={showScrollToBottom ? 0 : -1}
                        disabled={!showScrollToBottom}
                        aria-label="Scroll to bottom"
                        onClick={() => this.handleScrollToBottomClick()}
                      >
                        <svg
                          class="scroll-to-bottom-icon"
                          viewBox="0 0 24 24"
                          fill="none"
                          stroke="currentColor"
                          stroke-width="2"
                          stroke-linecap="round"
                          stroke-linejoin="round"
                          aria-hidden="true"
                        >
                          <path d="M12 5v14" />
                          <path d="m19 12-7 7-7-7" />
                        </svg>
                      </button>
                    </sl-tooltip>
                  </div>
                </div>
              )}
              <localmind-composer
                key="composer"
                models={this.models}
                selectedModel={this.selectedModel}
                chatHistory={state.activeMessages}
                requestIsPending={this.requestIsPending}
                isWritingAnswer={this.isWritingAnswer}
                isCompacting={isCompacting}
                ollamaRunning={this.ollamaRunning}
                thinkingLevel={this.thinkingLevel}
                projectSources={state.activeProjectId ? state.activeProjectSources : []}
                isTemporary={state.isTemporaryChat}
                isLoadingConversation={Boolean(state.isLoadingConversation)}
              ></localmind-composer>
            </div>
          )}
        </main>
        <localmind-listen-card ref={el => (this.listenCardEl = el)}></localmind-listen-card>
        <localmind-models ref={el => (this.modelsCardEl = el)} models={this.models}></localmind-models>
        {this.showDiscardTempChatModal && (
          <div
            class="temp-modal-backdrop modal-backdrop-enter"
            onMouseDown={e => this.handleDiscardModalMouseDown(e)}
            onMouseUp={e => this.handleDiscardModalMouseUp(e)}
          >
            <div
              class="temp-modal-card modal-surface-enter"
              role="dialog"
              aria-modal="true"
              aria-labelledby="discard-temp-chat-title"
            >
              <div class="temp-modal-header">
                <h3 id="discard-temp-chat-title">Turn off temporary chat?</h3>
                <sl-icon-button name="x-lg" label="Close" onClick={() => this.cancelExitTemporaryChat()} />
              </div>
              <div class="temp-modal-body">
                <p>This temporary chat contains messages that will be permanently discarded when you switch back to a regular chat.</p>
              </div>
              <div class="temp-modal-footer">
                <sl-button class="temp-modal-cancel" onClick={() => this.cancelExitTemporaryChat()}>
                  Cancel
                </sl-button>
                <sl-button class="temp-modal-discard" variant="danger" onClick={() => this.exitTemporaryChat()}>
                  Discard
                </sl-button>
              </div>
            </div>
          </div>
        )}
        {this.fullscreenImage && (
          <localmind-fullscreen-image
            src={this.fullscreenImage.src}
            alt={this.fullscreenImage.alt}
            fileName={this.fullscreenImage.fileName}
            originalDownloadLabel={this.fullscreenImage.originalDownloadLabel}
            onCloseFullscreen={() => (this.fullscreenImage = null)}
          ></localmind-fullscreen-image>
        )}
        {this.fullscreenDiagram && (
          <localmind-fullscreen-diagram
            svg={this.fullscreenDiagram.svg}
            diagramTitle={this.fullscreenDiagram.title}
            fileName={this.fullscreenDiagram.fileName}
            onCloseFullscreen={() => (this.fullscreenDiagram = null)}
          ></localmind-fullscreen-diagram>
        )}
        {this.fullscreenDiff && (
          <localmind-fullscreen-diff
            diff={this.fullscreenDiff.diff}
            initialViewMode={this.fullscreenDiff.viewMode}
            onCloseFullscreen={() => (this.fullscreenDiff = null)}
          ></localmind-fullscreen-diff>
        )}
        {this.fullscreenChart && (
          <localmind-fullscreen-chart
            chart={this.fullscreenChart}
            onCloseFullscreen={() => (this.fullscreenChart = null)}
          ></localmind-fullscreen-chart>
        )}
        {this.fullscreenMathPlot && (
          <localmind-fullscreen-math-plot
            plot={this.fullscreenMathPlot}
            onCloseFullscreen={() => (this.fullscreenMathPlot = null)}
          ></localmind-fullscreen-math-plot>
        )}
        {this.fullscreenPdf && (
          <localmind-fullscreen-pdf
            pdf={this.fullscreenPdf}
            onCloseFullscreen={() => (this.fullscreenPdf = null)}
          ></localmind-fullscreen-pdf>
        )}
        {fullscreenWidget && (
          <localmind-fullscreen-widget
            widget={fullscreenWidget}
            suppressEscape={Boolean(sourceWidget)}
            onCloseFullscreen={() => (this.fullscreenWidgetId = null)}
          ></localmind-fullscreen-widget>
        )}
        {sourceWidget && (
          <localmind-widget-source-modal
            widget={sourceWidget}
            onCloseSourceModal={() => (this.sourceWidgetId = null)}
          ></localmind-widget-source-modal>
        )}
      </div>
    );
  }
}
