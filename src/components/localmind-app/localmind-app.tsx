import { Component, State, Element, Listen, h } from '@stencil/core';
import { bytesToGbMb } from '../../utils/utils';
import { ollamaService } from '../../services/ollama.service';
import { Alert } from '../../services/alert.service';
import { Message, OllamaModel, StagedImageInfo, ThinkingLevel } from '../../types/interfaces';
import { appendMessagePart, getMessageParts } from '../../utils/message-parts';
import { attachmentService } from '../../services/attachment.service';
import state, { storeService } from '../../store/store';
import { NotificationService } from '../../services/notification.service';
import { chatService } from '../../services/chat.service';
import { settingsService, settingsState } from '../../services/settings.service';
import type { MapWidgetEventDetail } from '../../utils/utility';
import { imageGenService } from '../../services/image-gen.service';
import { imageCleanupService } from '../../services/image-cleanup.service';
import { upscalerService } from '../../services/upscaler.service';
import { audioRecorderService } from '../../services/speech-recognition.service';
import { toImageDataUri } from '../../utils/conversation-images';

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
  @State() useWebSearch: boolean = settingsState.webSearchEnabledByDefault;
  @State() useImageGeneration: boolean = false;
  @State() isAppReady: boolean = false;
  @State() showSplash: boolean = true;
  @State() sidebarCollapsed: boolean = false;

  requestId = 0;
  directImageController: AbortController | null = null;
  ollamaRunning!: boolean;
  pollInterval: any;
  listenCardEl: any;
  modelsCardEl: any;

  @Listen('promptEvent')
  async handlePromptEvent(event: CustomEvent<{ text: string; files: File[]; imageMode: boolean }>) {
    if (!this.selectedModel) {
      Alert.error('Please select a model first.');
      return;
    }

    const finalPrompt = event.detail.text;
    const files = event.detail.files;
    const imageMode = event.detail.imageMode && settingsState.imageGenEnabled;
    const requestId = ++this.requestId;
    let attachedImages: string[] = [];
    let attachedFilesData: { name: string; size: number; type: string }[] = [];
    let stagedImages: StagedImageInfo[] = [];
    let hiddenContext: string | undefined = undefined;

    this.requestIsPending = true;
    try {
      if (!state.activeConversationId && !state.isTemporaryChat) {
        // Fallback name for new chats if the user sent files without text
        await storeService.createNewConversation(finalPrompt || 'File Analysis');
      }
      if (requestId !== this.requestId) return;

      if (files && files.length > 0) {
        attachedFilesData = files.map(f => ({ name: f.name, size: f.size, type: f.type }));

        const processed = await attachmentService.processAttachments(files);
        if (requestId !== this.requestId) return;

        if (processed.textContext) {
          hiddenContext = processed.textContext;
        }
        attachedImages = processed.images;

        const imageFiles = files.filter(file => file.type.startsWith('image/'));
        if (imageFiles.length > 0 && settingsState.upscalerEnabled) {
          const uploadedResults = await Promise.all(
            imageFiles.map(async file => {
              try {
                return await upscalerService.uploadImage(file);
              } catch (err) {
                console.warn(`Failed to stage image "${file.name}" for upscaling:`, err);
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

      await chatService.addMessage(finalPrompt, true, undefined, {
        images: attachedImages.length > 0 ? attachedImages : undefined,
        stagedImages: stagedImages.length > 0 ? stagedImages : undefined,
        attachedFiles: attachedFilesData.length > 0 ? attachedFilesData : undefined,
        hiddenContext: hiddenContext
      });
      if (requestId !== this.requestId) return;

      this.isWritingAnswer = true;

      if (imageMode && !this.selectedModel.capabilities?.includes('tools')) {
        const imageController = new AbortController();
        this.directImageController = imageController;
        try {
          const attachedImageFiles = attachedFilesData.filter(file => file.type?.startsWith('image/'));
          const attachedImageUris = attachedImages.map((img, index) => toImageDataUri(img, attachedImageFiles[index]?.type));
          const result = await imageGenService.generateImage(
            {
              prompt: finalPrompt,
              ollama_model: this.selectedModel.model,
              ...(attachedImageUris.length > 0
                ? {
                    input_image: attachedImageUris[0],
                    ...(attachedImageUris.length > 1 ? { reference_images: attachedImageUris.slice(1) } : {}),
                  }
                : {}),
            },
            imageController.signal,
          );
          if (requestId !== this.requestId || imageController.signal.aborted) {
            void imageCleanupService.deleteImageRefs([result.imageUrl]);
            return;
          }
          await chatService.addMessage(
            `Created with ${result.modelName} (${result.width}x${result.height}).`,
            false,
            this.selectedModel,
            {
              attachment: {
                type: 'generated-image',
                url: result.imageUrl,
                name: result.fileName,
                prompt: result.prompt,
                modelName: result.modelName,
                width: result.width,
                height: result.height,
                seed: result.seed,
                ...(result.mode ? { mode: result.mode } : {}),
                ...(result.strength !== undefined ? { strength: result.strength } : {}),
              },
            },
          );
        } catch (error: any) {
          if (imageController.signal.aborted || error?.name === 'AbortError') {
            return;
          }
          throw error;
        } finally {
          if (this.directImageController === imageController) {
            this.directImageController = null;
          }
        }
        if (requestId === this.requestId) {
          this.requestIsPending = false;
          this.isWritingAnswer = false;
        }
        return;
      }

      await chatService.executeWorkflow(this.selectedModel, this.thinkingLevel, this.useWebSearch, () => {
        if (requestId !== this.requestId) return;
        this.requestIsPending = false;
        this.isWritingAnswer = false;
      }, imageMode);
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
    } catch (error) {
      Alert.error(`Could not save map results: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  cancelDirectImageRequest() {
    const imageController = this.directImageController;
    this.directImageController = null;
    imageController?.abort();
  }

  cancelActiveRequest() {
    this.requestId++;
    this.cancelDirectImageRequest();
    chatService.cancelWorkflow();
    this.requestIsPending = false;
    this.isWritingAnswer = false;
  }

  handleMainWheel(event: WheelEvent) {
    const scrollableTarget = event.composedPath().find(
      target =>
        target instanceof HTMLElement &&
        target !== event.currentTarget &&
        getComputedStyle(target).overflowY !== 'visible' &&
        target.scrollHeight > target.clientHeight &&
        (event.deltaY < 0 ? target.scrollTop > 0 : target.scrollTop + target.clientHeight < target.scrollHeight),
    );
    if (scrollableTarget) return;

    const messages = this.el.shadowRoot?.querySelector<HTMLElement>('.messages');
    if (messages) {
      messages.scrollTop += event.deltaY;
    }
  }

  @Listen('modelSelectedEvent')
  handleModelSelectedEvent(event: CustomEvent<OllamaModel>) {
    this.selectedModel = event.detail;
  }

  @Listen('modelsUpdatedEvent')
  handleModelsUpdatedEvent() {
    this.getInstalledModels();
  }

  @Listen('listenRequestedEvent')
  handleListenRequested(event: CustomEvent<{ text: string }>) {
    this.listenCardEl.show(event.detail?.text ?? '');
  }

  @Listen('retryRequestedEvent')
  async handleRetryRequested(event: CustomEvent<string>) {
    await this.retryMessage(event.detail);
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

  @Listen('webSearchToggleEvent')
  handleWebSearchToggleEvent(event: CustomEvent<boolean>) {
    this.useWebSearch = event.detail;
  }

  @Listen('imageToggleEvent')
  handleImageToggleEvent(event: CustomEvent<boolean>) {
    this.useImageGeneration = event.detail;
  }

  @Listen('newChatEvent')
  handleNewChatEvent() {
    this.cancelActiveRequest();
    this.applyDefaultModel();
    this.useWebSearch = settingsState.webSearchEnabledByDefault;
  }

  @Listen('projectChangeEvent')
  handleProjectChangeEvent() {
    this.cancelActiveRequest();
  }

  @Listen('sidebarToggleEvent')
  handleSidebarToggleEvent() {
    this.sidebarCollapsed = !this.sidebarCollapsed;
  }

  startTemporaryChat() {
    storeService.startTempChat();
    this.cancelActiveRequest();
    this.applyDefaultModel();
    this.useWebSearch = settingsState.webSearchEnabledByDefault;
  }

  @Listen('conversationChangeEvent')
  handleConversationChangeEvent() {
    this.cancelActiveRequest();
  }

  @Listen('pagehide', { target: 'window' })
  handlePageHide() {
    storeService.cleanupTemporaryChatImages?.({ keepalive: true });
  }

  componentWillLoad() {
    this.initializeLocalMind();
  }

  async retryMessage(messageId: string) {
    if (!this.selectedModel) {
      Alert.error('Please select a model first.');
      return;
    }

    if (!state.activeConversationId) {
      Alert.error('Start a conversation before retrying.');
      return;
    }

    const targetMessage = state.activeMessages.find(msg => msg.id === messageId);
    if (!targetMessage) {
      Alert.error('The selected response could not be found.');
      return;
    }

    if (targetMessage.role !== 'assistant') {
      Alert.error('Only assistant replies can be retried.');
      return;
    }

    const lastAssistantMessage = [...state.activeMessages].reverse().find(msg => msg.role === 'assistant');
    if (targetMessage.workflowId ? lastAssistantMessage?.workflowId !== targetMessage.workflowId : lastAssistantMessage?.id !== messageId) {
      Alert.error('You can only retry the most recent assistant reply.');
      return;
    }

    const requestId = ++this.requestId;
    if (this.requestIsPending || this.isWritingAnswer) {
      this.cancelDirectImageRequest();
      chatService.cancelWorkflow();
    }

    const messagesToRemove = targetMessage.workflowId
      ? state.activeMessages.filter(message => message.workflowId === targetMessage.workflowId)
      : [targetMessage];

    for (const message of messagesToRemove) {
      storeService.removeMessageFromUI(message.id);
      await storeService.removeMessageFromDB(message.id);
      if (requestId !== this.requestId) return;
    }

    if (requestId !== this.requestId) return;
    this.requestIsPending = true;
    this.isWritingAnswer = true;

    await chatService.retryAssistantResponse(
      messageId,
      this.selectedModel,
      this.thinkingLevel,
      this.useWebSearch,
      () => {
        if (requestId !== this.requestId) return;
        this.requestIsPending = false;
        this.isWritingAnswer = false;
      },
      this.useImageGeneration,
    );
  }

  async initializeLocalMind() {
    this.thinkingLevel = settingsState.thinkingLevel;
    this.useWebSearch = settingsState.webSearchEnabledByDefault;
    await storeService.initApp();
    await this.getInstalledModels();
    await NotificationService.requestPermission();

    this.applyDefaultModel();

    if (settingsState.keepWhisperLoaded) {
      audioRecorderService.preloadModel().catch(() => {});
    }

    setTimeout(() => {
      this.isAppReady = true;

      setTimeout(() => {
        this.showSplash = false;
      }, 0);
    }, 0);
  }

  disconnectedCallback() {
    if (this.pollInterval) {
      clearInterval(this.pollInterval);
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
          const size = bytesToGbMb(model.size);

          return {
            ...model,
            capabilities: info?.capabilities ?? [],
            formattedSize: size,
            label: `${model.model} | ${size}`,
          };
        }),
      );
    } catch (error: any) {
      this.ollamaRunning = false;
      this.models = [];
      Alert.error(error);
    }
  }

  getDisplayMessages(): Message[] {
    const displayMessages: Message[] = [];

    for (const message of state.activeMessages) {
      if (message.role === 'tool') {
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
          if (message.generationStats) {
            groupedMessage.generationStats = message.generationStats;
          }
          if (message.attachment) {
            groupedMessage.attachment = message.attachment;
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
        (message.tool_calls && message.tool_calls.length > 0) ||
        (message.attachedFiles && message.attachedFiles.length > 0) ||
        (message.images && message.images.length > 0)
      ) {
        displayMessages.push({ ...message });
      }
    }

    return displayMessages;
  }

  render() {
    const displayableMessages = this.getDisplayMessages();

    return (
      <div class="wrapper">
        {this.showSplash && <localmind-splash isReady={this.isAppReady}></localmind-splash>}
        <localmind-attachment-overlay></localmind-attachment-overlay>
        <localmind-sidebar class={{ collapsed: this.sidebarCollapsed }} collapsed={this.sidebarCollapsed} models={this.models} ollamaRunning={this.ollamaRunning}></localmind-sidebar>
        <main class="content" onWheel={event => this.handleMainWheel(event)}>
          {state.activeProjectId && !state.activeConversationId && !state.isTemporaryChat ? (
            <localmind-project-view
              models={this.models}
              selectedModel={this.selectedModel}
              requestIsPending={this.requestIsPending}
              isWritingAnswer={this.isWritingAnswer}
              ollamaRunning={this.ollamaRunning}
              thinkingLevel={this.thinkingLevel}
              useWebSearch={this.useWebSearch}
            ></localmind-project-view>
          ) : (
            <div class="chat-layout">
              <div class="chat-toolbar">
                <sl-button class={{ 'temp-chat-button': true, active: state.isTemporaryChat }} onClick={() => this.startTemporaryChat()} aria-label="Start temporary chat">
                  <sl-icon name="chat-dots" slot="prefix"></sl-icon>
                  Temporary chat
                </sl-button>
              </div>
              <localmind-temp-conv-card isActive={state.isTemporaryChat}></localmind-temp-conv-card>
              <div class="current-chat">
                <div class="messages">
                  <div class="messages-content">
                    {displayableMessages.map((message, index) => (
                      <localmind-message
                        key={message.id}
                        message={message}
                        executionMessages={
                          message.workflowId
                            ? state.activeMessages.filter(
                                toolMessage =>
                                  toolMessage.role === 'tool' &&
                                  toolMessage.name === 'execute_code' &&
                                  toolMessage.workflowId === message.workflowId,
                              )
                            : []
                        }
                        isWritingAnswer={this.isWritingAnswer && index === displayableMessages.length - 1 && message.role === 'assistant'}
                        isLastMessage={index === displayableMessages.length - 1}
                      />
                    ))}
                    <localmind-request-spinner requestIsPending={this.requestIsPending}></localmind-request-spinner>
                  </div>
                  <div class="bottom-fade"></div>
                </div>
              </div>
              <localmind-composer
                models={this.models}
                selectedModel={this.selectedModel}
                chatHistory={state.activeMessages}
                requestIsPending={this.requestIsPending}
                isWritingAnswer={this.isWritingAnswer}
                ollamaRunning={this.ollamaRunning}
                thinkingLevel={this.thinkingLevel}
                useWebSearch={this.useWebSearch}
              ></localmind-composer>
            </div>
          )}
        </main>
        <localmind-listen-card ref={el => (this.listenCardEl = el)}></localmind-listen-card>
        <localmind-models ref={el => (this.modelsCardEl = el)} models={this.models}></localmind-models>
      </div>
    );
  }
}
