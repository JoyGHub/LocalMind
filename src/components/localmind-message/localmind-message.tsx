import { Component, Element, Event, EventEmitter, h, Listen, Prop, State, Watch } from '@stencil/core';
import { CodeExecutionSandboxMode, Message, MessageAttachment, MessagePart } from '../../types/interfaces';
import { MarkdownService } from '../../services/markdown.service';
import { getMessageAttachments } from '../../utils/message-parts';
import { toImageDataUri } from '../../utils/conversation-images';
import { evaluateToolApprovalRequirement, hasUntrustedContext } from '../../utils/tool-approval';
import { getToolLiveLabel, StatusPart } from '../../utils/tool-status';
import { buildWorkflowView, getLiveActivity, getWorkDoneLabel, InteractiveCallItem } from '../../utils/workflow-view';
import { formatBytes, getIconForFile } from '../../utils/utils';

@Component({
  tag: 'localmind-message',
  styleUrl: 'localmind-message.css',
  shadow: true,
  assetsDirs: ['assets'],
})
export class LocalMindMessage {
  @Element() el!: HTMLElement;
  @Prop() message!: Message;
  @Prop() history: Message[] = [];
  @Prop() workflowMessages: Message[] = [];
  @Prop() isWorkflowLive: boolean = false;
  @Prop() isWritingAnswer!: boolean;
  @Prop() isLastMessage!: boolean;
  @Prop() highlighted: boolean = false;
  @Prop() isTemporary: boolean = false;
  @Prop() projectSourcesCount: number = 0;
  @Prop() codeExecutionSandboxMode: CodeExecutionSandboxMode = 'wasm';

  @Event({ bubbles: true, composed: true }) continueWorkflowRequested!: EventEmitter<{ assistantMessageId: string }>;

  @State() isHovered = false;
  @State() fullscreenDiagram: { svg: string; title: string; fileName: string } | null = null;
  @State() isEditing = false;

  @Event({ bubbles: true, composed: true }) editUserMessageEvent!: EventEmitter<{ messageId: string; content: string }>;
  @Event({ bubbles: true, composed: true }) fullscreenImageRequested!: EventEmitter<{ src: string; alt: string; fileName?: string }>;

  previousResponseText: string | null = null;

  @Watch('message')
  handleMessageChange(newMessage: Message | undefined, oldMessage: Message | undefined) {
    if (newMessage?.id !== oldMessage?.id) {
      this.isEditing = false;
    }
  }

  @Listen('editRequestedEvent')
  handleEditRequested(event: CustomEvent<string>) {
    if (this.message?.role !== 'user' || event.detail !== this.message.id) return;
    event.stopPropagation();
    this.isEditing = true;
  }

  private handleEditCancel = () => {
    this.isEditing = false;
  };

  private handleEditSave = (event: CustomEvent<string>) => {
    if (!this.message || this.message.role !== 'user') return;
    this.isEditing = false;
    this.editUserMessageEvent.emit({ messageId: this.message.id, content: event.detail });
  };

  private getHistoryBeforeAssistant(assistantMessage: Message): Message[] {
    const index = this.history.findIndex(msg => msg.id === assistantMessage.id);
    return index >= 0 ? this.history.slice(0, index) : this.history;
  }

  openFullscreenImage = (src: string, alt: string, fileName?: string) => {
    this.fullscreenImageRequested.emit({ src, alt, fileName });
  };

  handleGeneratedImageClick = (event: CustomEvent<Extract<MessageAttachment, { type: 'generated-image' }>>) => {
    const generatedImage = event.detail;
    this.openFullscreenImage(generatedImage.url, generatedImage.prompt || 'Generated image', generatedImage.name);
  };

  handleDiagramFullscreen = (event: CustomEvent<{ svg: string; title: string; fileName: string }>) => {
    this.fullscreenDiagram = event.detail;
  };

  handleCloseFullscreen = () => {
    this.fullscreenDiagram = null;
  };

  componentDidRender() {
    const contentElements = this.el.shadowRoot?.querySelectorAll('.assistant-response-content');
    if (!contentElements?.length) {
      this.previousResponseText = '';
      return;
    }

    const currentText = Array.from(contentElements)
      .map(content => content.textContent || '')
      .join('');
    if (this.previousResponseText === null) {
      this.previousResponseText = currentText;
      if (this.isWritingAnswer && this.isLastMessage) {
        contentElements.forEach(content => this.animateTextFrom(content, 0));
      }
      return;
    }

    if (currentText === this.previousResponseText) return;

    let sharedPrefixLength = 0;
    const sharedLimit = Math.min(this.previousResponseText.length, currentText.length);
    while (sharedPrefixLength < sharedLimit && this.previousResponseText[sharedPrefixLength] === currentText[sharedPrefixLength]) {
      sharedPrefixLength++;
    }

    this.previousResponseText = currentText;
    if (this.isWritingAnswer && this.isLastMessage && sharedPrefixLength < currentText.length) {
      let offset = 0;
      contentElements.forEach(content => {
        this.animateTextFrom(content, Math.max(0, sharedPrefixLength - offset));
        offset += content.textContent?.length ?? 0;
      });
    }
  }

  animateTextFrom(content: Element, startIndex: number) {
    const textNodes: Text[] = [];
    const walker = document.createTreeWalker(content, NodeFilter.SHOW_TEXT);
    let textNode: Node | null;
    while ((textNode = walker.nextNode())) {
      if (textNode instanceof Text) textNodes.push(textNode);
    }

    let position = 0;
    for (const node of textNodes) {
      const textLength = node.textContent?.length || 0;
      const offset = Math.max(0, startIndex - position);
      position += textLength;
      if (offset >= textLength) continue;

      const animatedNode = offset > 0 ? node.splitText(offset) : node;
      const wrapper = document.createElement('span');
      wrapper.className = 'assistant-response-token';
      animatedNode.parentNode?.replaceChild(wrapper, animatedNode);
      wrapper.appendChild(animatedNode);
    }
  }

  renderInteractiveCall(item: InteractiveCallItem, index: number) {
    const { call, assistantMessage, callIndex, pendingApproval, reason } = item;
    if (call.function.name === 'ask_user') {
      return (
        <localmind-question-card
          key={`interactive-${assistantMessage.id}-${callIndex}-${index}`}
          question={String(call.function.arguments.question || '')}
          options={Array.isArray(call.function.arguments.options) ? call.function.arguments.options : []}
          allowCustom={call.function.arguments.allow_custom !== false}
          assistantMessage={assistantMessage}
          history={this.history}
        ></localmind-question-card>
      );
    }

    const historyBefore = this.getHistoryBeforeAssistant(assistantMessage);
    const untrusted = hasUntrustedContext(historyBefore, this.projectSourcesCount);

    if (call.function.name === 'execute_code') {
      return (
        <localmind-code-execution
          key={`interactive-${assistantMessage.id}-${callIndex}-${index}`}
          variant="card"
          call={call}
          assistantMessage={assistantMessage}
          callIndex={callIndex}
          pendingApproval={pendingApproval}
          untrustedReasons={untrusted.reasons}
          sandboxMode={this.codeExecutionSandboxMode}
        ></localmind-code-execution>
      );
    }

    if (call.function.name === 'install_code_module') {
      return (
        <localmind-package-install-approval
          key={`interactive-${assistantMessage.id}-${callIndex}-${index}`}
          call={call}
          assistantMessage={assistantMessage}
          callIndex={callIndex}
          pendingApproval={pendingApproval}
          untrustedReasons={untrusted.reasons}
        ></localmind-package-install-approval>
      );
    }

    const approvalCheck = evaluateToolApprovalRequirement(call, historyBefore, this.projectSourcesCount);
    return (
      <localmind-tool-approval-card
        key={`interactive-${assistantMessage.id}-${callIndex}-${index}`}
        call={call}
        assistantMessage={assistantMessage}
        callIndex={callIndex}
        pendingApproval={pendingApproval}
        reason={reason || approvalCheck.reason}
        untrustedReasons={untrusted.reasons}
      ></localmind-tool-approval-card>
    );
  }

  renderAnswerPart(part: MessagePart, index: number) {
    if (part.type === 'map') {
      return (
        <div key={`map-${index}`} class="map-widgets">
          <localmind-map mapData={part.mapData}></localmind-map>
        </div>
      );
    }
    if (part.type === 'text') {
      return <div key={`text-${index}`} class="assistant-response-content" innerHTML={MarkdownService.render(part.content)}></div>;
    }
    return null;
  }

  render() {
    if (!this.message) return null;

    const attachments = getMessageAttachments(this.message);
    const generatedImages = attachments.filter((attachment): attachment is Extract<MessageAttachment, { type: 'generated-image' }> => attachment.type === 'generated-image');
    const diagrams = attachments.filter((attachment): attachment is Extract<MessageAttachment, { type: 'diagram' }> => attachment.type === 'diagram');
    const attachedImageFiles = (this.message.attachedFiles ?? []).filter(file => file.type?.startsWith('image/'));
    const attachedImageUris = (this.message.images ?? []).map((img, idx) => ({
      src: toImageDataUri(img, attachedImageFiles[idx]?.type),
      name: attachedImageFiles[idx]?.name || `image-${idx + 1}.png`,
    }));
    const nonImageAttachedFiles = this.message.images?.length
      ? (this.message.attachedFiles ?? []).filter(file => !file.type?.startsWith('image/'))
      : (this.message.attachedFiles ?? []);
    const hasUserAttachments = Boolean(this.message.images?.length || this.message.attachedFiles?.length);

    if (this.message.role === 'user') {
      return (
        <div class="user-message-wrapper" onMouseEnter={() => (this.isHovered = true)} onMouseLeave={() => (this.isHovered = false)} id={this.message.id}>
          <div
            class={{
              'message': true,
              'user-message': true,
              'editing': this.isEditing,
              'highlighted': this.highlighted,
              'temporary': this.isTemporary,
            }}
          >
            {this.isEditing ? (
              <localmind-user-message-edit
                initialContent={this.message.content}
                hasAttachments={hasUserAttachments}
                onSaveEdit={this.handleEditSave}
                onCancelEdit={this.handleEditCancel}
              ></localmind-user-message-edit>
            ) : (
              this.message.content.trim() !== '' && <p>{this.message.content}</p>
            )}

            {attachedImageUris.length > 0 && (
              <div class="user-attached-images">
                {attachedImageUris.map((img, idx) => (
                  <img key={idx} class="user-attached-image" src={img.src} alt={img.name} title={img.name} onClick={() => this.openFullscreenImage(img.src, img.name, img.name)} />
                ))}
              </div>
            )}

            {nonImageAttachedFiles.length > 0 && (
              <div class="attached-files-container">
                {nonImageAttachedFiles.map(file => (
                  <div class="file-card read-only">
                    <div class="file-icon-container">
                      <sl-icon name={getIconForFile(file)} class="icon-preview"></sl-icon>
                    </div>
                    <div class="file-details">
                      <span class="file-name">{file.name}</span>
                      <span class="file-size">{formatBytes(file.size)}</span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {!this.isEditing && <localmind-message-actions message={this.message} visible={this.isHovered} isLastMessage={this.isLastMessage}></localmind-message-actions>}
        </div>
      );
    }

    const effectiveWorkflowMessages = this.workflowMessages.length > 0 ? this.workflowMessages : [this.message];
    const effectiveHistory = this.history.length > 0 ? this.history : effectiveWorkflowMessages;
    const view = buildWorkflowView(effectiveWorkflowMessages, effectiveHistory, {
      isLive: this.isWorkflowLive,
      projectSourcesCount: this.projectSourcesCount,
    });
    const shouldMountSummary = view.steps.length > 0 || this.isWorkflowLive;
    const showSummaryHeader = view.steps.length > 0 || (this.isWorkflowLive && view.answerText.length === 0);
    const liveActivity = this.isWorkflowLive ? getLiveActivity(view, view.lastRound) : null;

    let liveLabel: StatusPart[] = [{ text: 'Thinking…' }];
    let liveLabelKey = 'thinking';
    if (liveActivity?.kind === 'tool') {
      liveLabel = getToolLiveLabel(liveActivity.call, liveActivity.progress);
      liveLabelKey = liveActivity.key;
    } else if (liveActivity?.kind === 'writing') {
      liveLabel = [{ text: 'Writing response…' }];
      liveLabelKey = 'writing';
    }
    const doneLabel = getWorkDoneLabel(view, this.message);

    return (
      <div
        class={{
          'message': true,
          'assistant-message': true,
          'highlighted': this.highlighted,
        }}
        onMouseEnter={() => (this.isHovered = true)}
        onMouseLeave={() => (this.isHovered = false)}
        id={this.message.id}
      >
        {shouldMountSummary && (
          <localmind-work-summary
            steps={view.steps}
            isLive={this.isWorkflowLive}
            liveLabel={liveLabel}
            liveLabelKey={liveLabelKey}
            doneLabel={doneLabel}
            visible={showSummaryHeader}
            history={effectiveHistory}
            projectSourcesCount={this.projectSourcesCount}
            codeExecutionSandboxMode={this.codeExecutionSandboxMode}
          ></localmind-work-summary>
        )}

        {view.interactiveCalls.map((item, index) => this.renderInteractiveCall(item, index))}

        {view.answerParts.map((part, index) => this.renderAnswerPart(part, index))}

        {generatedImages.map((generatedImage, index) => (
          <localmind-generated-image-card
            key={`${generatedImage.url}-${index}`}
            image={generatedImage}
            onImageClick={this.handleGeneratedImageClick}
          ></localmind-generated-image-card>
        ))}

        {diagrams.map((diagram, index) => (
          <localmind-diagram-card
            key={`${diagram.title}-${index}`}
            diagram={diagram}
            messageId={this.message.id}
            onFullscreenDiagram={this.handleDiagramFullscreen}
          ></localmind-diagram-card>
        ))}

        {this.fullscreenDiagram && (
          <localmind-fullscreen-diagram
            svg={this.fullscreenDiagram.svg}
            diagramTitle={this.fullscreenDiagram.title}
            fileName={this.fullscreenDiagram.fileName}
            onCloseFullscreen={this.handleCloseFullscreen}
          ></localmind-fullscreen-diagram>
        )}

        {this.message.toolBudgetPaused && !this.isWritingAnswer && (
          <div class="tool-budget-banner" role="status">
            <div class="tool-budget-info">
              <sl-icon name="shield-exclamation" aria-hidden="true"></sl-icon>
              <span>{this.message.toolBudgetPaused.reason}</span>
            </div>
            <sl-button
              size="small"
              variant="primary"
              onClick={() => this.continueWorkflowRequested.emit({ assistantMessageId: this.message.id })}
            >
              <sl-icon slot="prefix" name="play-fill"></sl-icon>
              Continue
            </sl-button>
          </div>
        )}

        {this.message.role === 'assistant' && !this.isWritingAnswer && this.message.content && (
          <localmind-message-actions message={this.message} visible={this.isHovered} isLastMessage={this.isLastMessage}></localmind-message-actions>
        )}
      </div>
    );
  }
}
