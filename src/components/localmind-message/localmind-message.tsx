import { Component, Element, Event, EventEmitter, h, Listen, Prop, State, Watch } from '@stencil/core';
import { CodeExecutionSandboxMode, Message, MessageAttachment, MessagePart, ToolCall } from '../../types/interfaces';
import { MarkdownService } from '../../services/markdown.service';
import { getMessageAttachments, getMessageParts } from '../../utils/message-parts';
import { toImageDataUri } from '../../utils/conversation-images';
import {
  evaluateToolApprovalRequirement,
  getPendingApprovalCalls,
  getToolCallResolutionMessage,
  hasUntrustedContext,
  isGatedApprovalTool,
} from '../../utils/tool-approval';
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
  @Prop() executionMessages: Message[] = [];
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

  getAssistantMessageForToolCall(call: ToolCall): Message {
    return this.history.find(message => message.role === 'assistant' && message.tool_calls?.includes(call)) ?? this.message;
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
    if (!contentElements?.length) return;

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

  renderPart(part: MessagePart, index: number, executionMessage?: Message) {
    switch (part.type) {
      case 'thinking':
        return (
          <sl-details key={index} summary="Thinking..." class="thinking-block">
            {part.content}
          </sl-details>
        );
      case 'text':
        return <div key={index} class="assistant-response-content" innerHTML={MarkdownService.render(part.content)}></div>;
      case 'tool_call': {
        if (part.call.function.name === 'ask_user') {
          return (
            <localmind-question-card
              key={index}
              question={String(part.call.function.arguments.question || '')}
              options={Array.isArray(part.call.function.arguments.options) ? part.call.function.arguments.options : []}
              allowCustom={part.call.function.arguments.allow_custom !== false}
              assistantMessage={this.getAssistantMessageForToolCall(part.call)}
              history={this.history}
            ></localmind-question-card>
          );
        }

        if (part.call.function.name === 'execute_code') {
          const assistantMessage = this.getAssistantMessageForToolCall(part.call);
          const callIndex = assistantMessage.tool_calls?.indexOf(part.call) ?? -1;
          const resolvedMsg =
            executionMessage ??
            (callIndex >= 0 ? getToolCallResolutionMessage(this.history, assistantMessage, callIndex) : undefined);
          const pendingApprovals = getPendingApprovalCalls(this.history, this.projectSourcesCount);
          const isPendingApproval = Boolean(
            !resolvedMsg &&
              callIndex >= 0 &&
              pendingApprovals.some(
                item => item.assistantMessage.id === assistantMessage.id && item.callIndex === callIndex,
              ),
          );
          const untrusted = hasUntrustedContext(this.history, this.projectSourcesCount);

          return (
            <localmind-code-execution
              key={index}
              call={part.call}
              executionMessage={resolvedMsg}
              assistantMessage={assistantMessage}
              callIndex={callIndex >= 0 ? callIndex : 0}
              pendingApproval={isPendingApproval}
              untrustedReasons={untrusted.reasons}
              sandboxMode={this.codeExecutionSandboxMode}
            ></localmind-code-execution>
          );
        }

        if (part.call.function.name === 'install_code_module') {
          const assistantMessage = this.getAssistantMessageForToolCall(part.call);
          const callIndex = assistantMessage.tool_calls?.indexOf(part.call) ?? -1;
          const resultMessage =
            callIndex >= 0 ? getToolCallResolutionMessage(this.history, assistantMessage, callIndex) : undefined;
          const pendingApprovals = getPendingApprovalCalls(this.history, this.projectSourcesCount);
          const isPendingApproval = Boolean(
            !resultMessage &&
              callIndex >= 0 &&
              pendingApprovals.some(
                item => item.assistantMessage.id === assistantMessage.id && item.callIndex === callIndex,
              ),
          );
          const untrusted = hasUntrustedContext(this.history, this.projectSourcesCount);

          return (
            <localmind-package-install-approval
              key={index}
              call={part.call}
              resultMessage={resultMessage}
              assistantMessage={assistantMessage}
              callIndex={callIndex >= 0 ? callIndex : 0}
              pendingApproval={isPendingApproval}
              untrustedReasons={untrusted.reasons}
            ></localmind-package-install-approval>
          );
        }

        if (isGatedApprovalTool(part.call.function.name)) {
          const assistantMessage = this.getAssistantMessageForToolCall(part.call);
          const callIndex = assistantMessage.tool_calls?.indexOf(part.call) ?? -1;
          const assistantIdx = this.history.findIndex(msg => msg.id === assistantMessage.id);
          const historyBeforeAssistant = assistantIdx >= 0 ? this.history.slice(0, assistantIdx) : this.history;
          const approvalCheck = evaluateToolApprovalRequirement(part.call, historyBeforeAssistant, this.projectSourcesCount);
          const resultMessage =
            callIndex >= 0 ? getToolCallResolutionMessage(this.history, assistantMessage, callIndex) : undefined;
          const pendingApprovals = getPendingApprovalCalls(this.history, this.projectSourcesCount);
          const pendingMatch =
            !resultMessage && callIndex >= 0
              ? pendingApprovals.find(item => item.assistantMessage.id === assistantMessage.id && item.callIndex === callIndex)
              : undefined;
          const wasDenied = Boolean(
            resultMessage &&
              (() => {
                try {
                  return JSON.parse(resultMessage.content)?.denied === true;
                } catch {
                  return false;
                }
              })(),
          );
          if (pendingMatch || approvalCheck.required || wasDenied) {
            const untrusted = hasUntrustedContext(historyBeforeAssistant, this.projectSourcesCount);
            return (
              <localmind-tool-approval-card
                key={index}
                call={part.call}
                resultMessage={resultMessage}
                assistantMessage={assistantMessage}
                callIndex={callIndex >= 0 ? callIndex : 0}
                pendingApproval={Boolean(pendingMatch)}
                reason={pendingMatch?.reason || approvalCheck.reason}
                untrustedReasons={untrusted.reasons}
              ></localmind-tool-approval-card>
            );
          }
        }

        return <localmind-tool-indicator key={index} call={part.call}></localmind-tool-indicator>;
      }
      case 'map':
        return (
          <div key={index} class="map-widgets">
            <localmind-map mapData={part.mapData}></localmind-map>
          </div>
        );
    }
  }

  render() {
    if (!this.message) return null;

    const messageParts = getMessageParts(this.message);
    let codeExecutionIndex = 0;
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
        {messageParts.map((part, index) => {
          const executionMessage = part.type === 'tool_call' && part.call.function.name === 'execute_code' ? this.executionMessages[codeExecutionIndex++] : undefined;
          return this.renderPart(part, index, executionMessage);
        })}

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
