import { Component, Element, Event, EventEmitter, h, Listen, Prop, State, Watch } from '@stencil/core';
import { ChartAttachment, CodeExecutionSandboxMode, DiffAttachment, MathPlotAttachment, Message, MessageAttachment, MessagePart, PdfAttachment, WidgetAttachment } from '../../types/interfaces';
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
  @State() isEditing = false;

  @Event({ bubbles: true, composed: true }) editUserMessageEvent!: EventEmitter<{ messageId: string; content: string }>;
  @Event({ bubbles: true, composed: true }) fullscreenImageRequested!: EventEmitter<{
    src: string;
    alt: string;
    fileName?: string;
    originalDownloadLabel?: string;
  }>;
  @Event({ bubbles: true, composed: true }) fullscreenDiagramRequested!: EventEmitter<{ svg: string; title: string; fileName?: string }>;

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

  openFullscreenImage = (src: string, alt: string, fileName?: string, originalDownloadLabel?: string) => {
    this.fullscreenImageRequested.emit({ src, alt, fileName, ...(originalDownloadLabel ? { originalDownloadLabel } : {}) });
  };

  handleGeneratedImageClick = (event: CustomEvent<Extract<MessageAttachment, { type: 'generated-image' }>>) => {
    const generatedImage = event.detail;
    const originalDownloadLabel = generatedImage.compression
      ? `Original (${generatedImage.compression.format.toUpperCase()} · ${formatBytes(generatedImage.compression.compressedBytes)})`
      : undefined;
    this.openFullscreenImage(
      generatedImage.url,
      generatedImage.prompt || 'Generated image',
      generatedImage.name,
      originalDownloadLabel,
    );
  };

  handleDiagramFullscreen = (event: CustomEvent<{ svg: string; title: string; fileName: string }>) => {
    this.fullscreenDiagramRequested.emit(event.detail);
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

    const historyForApproval = this.history.length > 0 ? this.history : [assistantMessage];
    const untrusted = hasUntrustedContext(historyForApproval, this.projectSourcesCount);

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

    const approvalCheck = evaluateToolApprovalRequirement(call, historyForApproval, this.projectSourcesCount);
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

  private getFileExtensionLabel(fileName: string): string | null {
    const trimmed = fileName.trim();
    const lastDot = trimmed.lastIndexOf('.');
    if (lastDot <= 0 || lastDot === trimmed.length - 1) return null;
    const ext = trimmed.slice(lastDot + 1).trim();
    if (!ext || ext.length > 6 || !/^[A-Za-z0-9]+$/.test(ext)) return null;
    return ext.toUpperCase();
  }

  private estimateBase64ByteSize(raw: string): number {
    const base64 = raw.includes(',') ? raw.slice(raw.indexOf(',') + 1) : raw;
    const cleaned = base64.replace(/\s+/g, '');
    if (!cleaned) return 0;
    const padding = cleaned.endsWith('==') ? 2 : cleaned.endsWith('=') ? 1 : 0;
    return Math.max(0, Math.floor((cleaned.length * 3) / 4) - padding);
  }

  private formatAttachmentMeta(fileName: string, sizeBytes?: number): string {
    const ext = this.getFileExtensionLabel(fileName);
    const sizeText = typeof sizeBytes === 'number' && sizeBytes > 0 ? formatBytes(sizeBytes) : null;
    if (ext && sizeText) return `${ext} · ${sizeText}`;
    if (sizeText) return sizeText;
    if (ext) return ext;
    return 'File';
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
    const charts = attachments.filter((attachment): attachment is ChartAttachment => attachment.type === 'chart');
    const mathPlots = attachments.filter((attachment): attachment is MathPlotAttachment => attachment.type === 'math-plot');
    const widgets = attachments.filter((attachment): attachment is WidgetAttachment => attachment.type === 'widget');
    const diffs = attachments.filter((attachment): attachment is DiffAttachment => attachment.type === 'diff');
    const pdfs = attachments.filter((attachment): attachment is PdfAttachment => attachment.type === 'pdf');
    const attachedImageFiles = (this.message.attachedFiles ?? []).filter(file => file.type?.startsWith('image/'));
    const attachedImageUris = (this.message.images ?? []).map((img, idx) => {
      const fileMeta = attachedImageFiles[idx];
      return {
        src: toImageDataUri(img, fileMeta?.type),
        name: fileMeta?.name || `image-${idx + 1}.png`,
        size: typeof fileMeta?.size === 'number' ? fileMeta.size : this.estimateBase64ByteSize(img),
      };
    });
    const nonImageAttachedFiles = this.message.images?.length
      ? (this.message.attachedFiles ?? []).filter(file => !file.type?.startsWith('image/'))
      : (this.message.attachedFiles ?? []);
    const hasUserAttachments = Boolean(this.message.images?.length || this.message.attachedFiles?.length);

    if (this.message.role === 'user') {
      const hasUserText = this.message.content.trim() !== '';
      const hasRenderedAttachments = attachedImageUris.length > 0 || nonImageAttachedFiles.length > 0;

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
              hasUserText && <p>{this.message.content}</p>
            )}

            {hasRenderedAttachments && (
              <div class={{ 'user-attachments': true, 'has-text': hasUserText || this.isEditing }}>
                <div class="attached-files-container">
                  {attachedImageUris.map((img, idx) => (
                    <button
                      key={`img-${img.name}-${idx}`}
                      type="button"
                      class="file-card image-attachment-card"
                      title={img.name}
                      onClick={() => this.openFullscreenImage(img.src, img.name, img.name)}
                    >
                      <div class="file-icon-container image-preview-container">
                        <img class="user-attached-image" src={img.src} alt={img.name} />
                      </div>
                      <div class="file-details">
                        <span class="file-name">{img.name}</span>
                        <span class="file-size">{this.formatAttachmentMeta(img.name, img.size)}</span>
                      </div>
                    </button>
                  ))}

                  {nonImageAttachedFiles.map((file, idx) => (
                    <div key={`file-${file.name}-${idx}`} class="file-card read-only" title={file.name}>
                      <div class="file-icon-container">
                        <sl-icon name={getIconForFile(file)} class="icon-preview"></sl-icon>
                      </div>
                      <div class="file-details">
                        <span class="file-name">{file.name}</span>
                        <span class="file-size">{this.formatAttachmentMeta(file.name, file.size)}</span>
                      </div>
                    </div>
                  ))}
                </div>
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

        {view.interactiveCalls.map((item, index) => (
          <div key={`interactive-wrap-${item.assistantMessage.id}-${item.callIndex}-${index}`} class="interactive-call-item">
            {this.renderInteractiveCall(item, index)}
          </div>
        ))}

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

        {charts.map((chart, index) => (
          <localmind-chart-card
            key={chart.id || `${chart.title}-${index}`}
            chart={chart}
          ></localmind-chart-card>
        ))}

        {mathPlots.map((plot, index) => (
          <localmind-math-plot-card
            key={plot.id || `${plot.title}-${index}`}
            plot={plot}
          ></localmind-math-plot-card>
        ))}

        {widgets.map((widget, index) => (
          <localmind-widget-card
            key={widget.id || `${widget.title}-${index}`}
            widget={widget}
            messageId={this.message.id}
          ></localmind-widget-card>
        ))}

        {diffs.map((diff, index) => (
          <localmind-diff-card
            key={diff.id || `${diff.title}-${index}`}
            diff={diff}
          ></localmind-diff-card>
        ))}

        {pdfs.map((pdf, index) => (
          <localmind-pdf-card
            key={`${pdf.url}-${index}`}
            pdf={pdf}
          ></localmind-pdf-card>
        ))}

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

        {this.message.role === 'assistant' && !this.isWritingAnswer && (this.message.content || widgets.length > 0 || diffs.length > 0 || charts.length > 0 || mathPlots.length > 0 || generatedImages.length > 0 || diagrams.length > 0 || pdfs.length > 0) && (
          <localmind-message-actions message={this.message} visible={this.isHovered} isLastMessage={this.isLastMessage}></localmind-message-actions>
        )}
      </div>
    );
  }
}
