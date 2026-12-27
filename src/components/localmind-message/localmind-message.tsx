import { Component, Element, Event, EventEmitter, h, Listen, Prop, State, Watch } from '@stencil/core';
import { CodeExecutionSandboxMode, Message, MessageAttachment, MessagePart } from '../../types/interfaces';
import { MarkdownService } from '../../services/markdown.service';
import { collectConversationFiles } from '../../utils/conversation-files';
import { collectConversationImages, toImageDataUri } from '../../utils/conversation-images';
import { evaluateToolApprovalRequirement, hasUntrustedContext } from '../../utils/tool-approval';
import { getToolLiveLabel, StatusPart } from '../../utils/tool-status';
import { buildWorkflowView, getLiveActivity, getWorkDoneLabel, getWorkflowGeneratedCards, InteractiveCallItem, WorkflowView } from '../../utils/workflow-view';
import { formatBytes, getIconForFile } from '../../utils/utils';

const CARD_ENTER_DURATION_MS = 320;
const CARD_ENTER_STAGGER_MS = 120;
const MAX_ANSWER_GATE_MS = 1200;
const STRUCTURAL_CONTAINER_TAGS = new Set(['table', 'thead', 'tbody', 'tfoot', 'tr', 'colgroup', 'ul', 'ol', 'dl']);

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
  @Event({ bubbles: true, composed: true }) messageContentRevealed!: EventEmitter<{ messageId: string }>;

  @State() isHovered = false;
  @State() isEditing = false;
  @State() revealedCardCount = 0;
  @State() isAnswerGated = false;
  @State() answerJustRevealed = false;
  @State() cardAnimationVersion = 0;

  @Event({ bubbles: true, composed: true }) editUserMessageEvent!: EventEmitter<{ messageId: string; content: string }>;
  @Event({ bubbles: true, composed: true }) fullscreenImageRequested!: EventEmitter<{
    src: string;
    alt: string;
    fileName?: string;
    originalDownloadLabel?: string;
  }>;
  @Event({ bubbles: true, composed: true }) fullscreenDiagramRequested!: EventEmitter<{ svg: string; title: string; fileName?: string }>;

  previousResponseText: string | null = null;

  private initializedMessageId: string | null = null;
  private wasObservedLive = false;
  private targetRevealCount = 0;
  private activeStaggerMs = CARD_ENTER_STAGGER_MS;
  private enteringCardIndices = new Set<number>();
  private revealStepTimer: ReturnType<typeof setTimeout> | null = null;
  private answerGateTimer: ReturnType<typeof setTimeout> | null = null;
  private isDisconnected = false;
  private pendingView: WorkflowView | null = null;
  private pendingGeneratedCards: MessageAttachment[] = [];

  connectedCallback() {
    this.isDisconnected = false;
  }

  disconnectedCallback() {
    this.isDisconnected = true;
    this.clearRevealTimers();
  }

  componentWillRender() {
    this.syncGeneratedCardsState();
  }

  private clearRevealTimers() {
    if (this.revealStepTimer !== null) {
      clearTimeout(this.revealStepTimer);
      this.revealStepTimer = null;
    }
    if (this.answerGateTimer !== null) {
      clearTimeout(this.answerGateTimer);
      this.answerGateTimer = null;
    }
  }

  private prefersReducedMotion(): boolean {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  }

  private resetCardRevealState(messageId: string | null) {
    this.clearRevealTimers();
    this.initializedMessageId = messageId;
    this.wasObservedLive = false;
    this.targetRevealCount = 0;
    this.revealedCardCount = 0;
    this.activeStaggerMs = CARD_ENTER_STAGGER_MS;
    this.enteringCardIndices.clear();
    this.isAnswerGated = false;
    this.answerJustRevealed = false;
    this.pendingView = null;
    this.pendingGeneratedCards = [];
  }

  private scheduleNextCardReveal() {
    if (this.revealStepTimer !== null || this.revealedCardCount >= this.targetRevealCount) {
      return;
    }
    this.revealStepTimer = setTimeout(() => {
      this.revealStepTimer = null;
      if (this.isDisconnected || this.revealedCardCount >= this.targetRevealCount) return;
      const nextIndex = this.revealedCardCount;
      this.enteringCardIndices.add(nextIndex);
      this.revealedCardCount = nextIndex + 1;
      this.messageContentRevealed.emit({ messageId: this.message?.id ?? '' });
      if (this.revealedCardCount < this.targetRevealCount) {
        this.scheduleNextCardReveal();
      }
    }, this.activeStaggerMs);
  }

  private scheduleAnswerGateRelease(durationMs: number) {
    if (this.answerGateTimer !== null) {
      clearTimeout(this.answerGateTimer);
      this.answerGateTimer = null;
    }
    this.answerGateTimer = setTimeout(() => {
      this.answerGateTimer = null;
      if (this.isDisconnected) return;
      if (this.revealStepTimer !== null) {
        clearTimeout(this.revealStepTimer);
        this.revealStepTimer = null;
      }
      if (this.revealedCardCount < this.targetRevealCount) {
        for (let i = this.revealedCardCount; i < this.targetRevealCount; i++) {
          this.enteringCardIndices.add(i);
        }
        this.revealedCardCount = this.targetRevealCount;
      }
      this.isAnswerGated = false;
      this.answerJustRevealed = true;
      this.messageContentRevealed.emit({ messageId: this.message?.id ?? '' });
    }, durationMs);
  }

  private handleCardEnterAnimationEnd(index: number, event: AnimationEvent) {
    if (event.target !== event.currentTarget) return;
    if (event.animationName && event.animationName !== 'generated-card-enter') return;
    if (this.enteringCardIndices.delete(index)) {
      this.cardAnimationVersion++;
    }
  }

  private syncGeneratedCardsState() {
    if (!this.message || this.message.role !== 'assistant') {
      const nextId = this.message?.id ?? null;
      if (this.initializedMessageId !== nextId) {
        this.resetCardRevealState(nextId);
      }
      return;
    }

    const effectiveWorkflowMessages = this.workflowMessages.length > 0 ? this.workflowMessages : [this.message];
    const effectiveHistory = this.history.length > 0 ? this.history : effectiveWorkflowMessages;
    const view = buildWorkflowView(effectiveWorkflowMessages, effectiveHistory, {
      isLive: this.isWorkflowLive,
      projectSourcesCount: this.projectSourcesCount,
    });
    const cards = getWorkflowGeneratedCards(this.message, effectiveWorkflowMessages, view);
    const hasPendingInteractiveCall = view.interactiveCalls.length > 0;
    const hasRunningToolStep = view.steps.some(step => step.kind === 'tool' && step.state === 'running');
    const hasAnswerText = view.answerText.trim().length > 0;

    if (this.message.id !== this.initializedMessageId) {
      this.resetCardRevealState(this.message.id);
      this.wasObservedLive = this.isWorkflowLive;

      if (!this.isWorkflowLive && !hasPendingInteractiveCall) {
        this.targetRevealCount = cards.length;
        this.revealedCardCount = cards.length;
        this.pendingView = view;
        this.pendingGeneratedCards = cards;
        return;
      }
    }

    this.pendingView = view;
    this.pendingGeneratedCards = cards;

    if (this.isWorkflowLive) {
      this.wasObservedLive = true;
    }

    if (cards.length < this.targetRevealCount) {
      this.targetRevealCount = cards.length;
      if (this.revealedCardCount > cards.length) {
        this.revealedCardCount = cards.length;
      }
      for (const idx of Array.from(this.enteringCardIndices)) {
        if (idx >= cards.length) {
          this.enteringCardIndices.delete(idx);
        }
      }
    }

    if (cards.length <= this.targetRevealCount) {
      return;
    }

    const canRevealLiveAnswer = this.isWorkflowLive && !hasPendingInteractiveCall && !hasRunningToolStep && hasAnswerText;
    const canRevealSettled = !this.isWorkflowLive && !hasPendingInteractiveCall;

    if (!canRevealLiveAnswer && !canRevealSettled) {
      return;
    }

    const startIndex = this.revealedCardCount;
    const batchCount = cards.length - startIndex;
    this.targetRevealCount = cards.length;

    const shouldAnimate = this.wasObservedLive && !this.prefersReducedMotion();
    if (!shouldAnimate) {
      this.clearRevealTimers();
      this.revealedCardCount = cards.length;
      this.isAnswerGated = false;
      this.messageContentRevealed.emit({ messageId: this.message.id });
      return;
    }

    const effectiveStaggerMs =
      batchCount > 1
        ? Math.min(CARD_ENTER_STAGGER_MS, Math.floor((MAX_ANSWER_GATE_MS - CARD_ENTER_DURATION_MS) / (batchCount - 1)))
        : 0;
    const gateDurationMs = Math.min(MAX_ANSWER_GATE_MS, (batchCount - 1) * effectiveStaggerMs + CARD_ENTER_DURATION_MS);

    this.activeStaggerMs = effectiveStaggerMs;
    this.enteringCardIndices.add(startIndex);
    this.revealedCardCount = startIndex + 1;
    this.answerJustRevealed = false;
    this.isAnswerGated = true;

    if (this.revealStepTimer !== null) {
      clearTimeout(this.revealStepTimer);
      this.revealStepTimer = null;
    }
    if (this.revealedCardCount < this.targetRevealCount) {
      this.scheduleNextCardReveal();
    }
    this.scheduleAnswerGateRelease(gateDurationMs);
    this.messageContentRevealed.emit({ messageId: this.message.id });
  }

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

  private isInsideMathElement(node: Node): boolean {
    let current: Node | null = node.parentNode;
    while (current) {
      if (current.nodeType === 1) {
        const el = current as Element;
        const tag = el.tagName?.toLowerCase();
        if (tag === 'math' || el.classList?.contains('katex') || el.classList?.contains('katex-display')) {
          return true;
        }
      }
      current = current.parentNode;
    }
    return false;
  }

  private shouldSkipTextAnimation(node: Text, offset: number): boolean {
    const remainingText = (node.textContent || '').slice(offset);
    if (!/\S/.test(remainingText)) {
      return true;
    }

    const parentTag = node.parentNode?.nodeType === 1 ? (node.parentNode as Element).tagName?.toLowerCase() : '';
    if (parentTag && STRUCTURAL_CONTAINER_TAGS.has(parentTag)) {
      return true;
    }

    return this.isInsideMathElement(node);
  }

  animateTextFrom(content: Element, startIndex: number) {
    if (typeof document === 'undefined') {
      return;
    }
    const textNodes: Text[] = [];
    const collectTextNodes = (node: Node) => {
      for (let child = node.firstChild; child; child = child.nextSibling) {
        if (child.nodeType === 3) {
          textNodes.push(child as Text);
        } else if (child.nodeType === 1) {
          collectTextNodes(child);
        }
      }
    };
    collectTextNodes(content);

    let position = 0;
    for (const node of textNodes) {
      const text = node.textContent || '';
      const textLength = text.length;
      const offset = Math.max(0, startIndex - position);
      position += textLength;
      if (offset >= textLength || this.shouldSkipTextAnimation(node, offset)) continue;

      let animatedNode: Text;
      if (offset > 0) {
        if (typeof node.splitText === 'function') {
          animatedNode = node.splitText(offset);
        } else {
          node.textContent = text.slice(0, offset);
          animatedNode = document.createTextNode(text.slice(offset));
          node.parentNode?.insertBefore(animatedNode, node.nextSibling);
        }
      } else {
        animatedNode = node;
      }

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
          callIndex={callIndex}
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
        history={historyForApproval}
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

  private getCardKey(attachment: MessageAttachment, index: number): string {
    switch (attachment.type) {
      case 'generated-image':
      case 'pdf':
        return `${attachment.type}:${attachment.url}:${index}`;
      case 'diagram':
        return `diagram:${attachment.title}:${index}`;
      case 'chart':
      case 'math-plot':
      case 'widget':
      case 'diff':
        return `${attachment.type}:${attachment.id || attachment.title}:${index}`;
      case 'map':
        return `map:${index}`;
    }
  }

  private renderGeneratedCardContent(attachment: MessageAttachment) {
    switch (attachment.type) {
      case 'generated-image':
        return (
          <localmind-generated-image-card
            image={attachment}
            onImageClick={this.handleGeneratedImageClick}
          ></localmind-generated-image-card>
        );
      case 'diagram':
        return (
          <localmind-diagram-card
            diagram={attachment}
            messageId={this.message.id}
            onFullscreenDiagram={this.handleDiagramFullscreen}
          ></localmind-diagram-card>
        );
      case 'chart':
        return <localmind-chart-card chart={attachment}></localmind-chart-card>;
      case 'math-plot':
        return <localmind-math-plot-card plot={attachment}></localmind-math-plot-card>;
      case 'widget':
        return <localmind-widget-card widget={attachment} messageId={this.message.id}></localmind-widget-card>;
      case 'diff':
        return <localmind-diff-card diff={attachment}></localmind-diff-card>;
      case 'pdf':
        return <localmind-pdf-card pdf={attachment}></localmind-pdf-card>;
      case 'map':
        return <localmind-map mapData={attachment.mapData}></localmind-map>;
    }
  }

  private renderGeneratedCard(attachment: MessageAttachment, index: number) {
    const isEntering = this.enteringCardIndices.has(index);
    return (
      <div
        key={this.getCardKey(attachment, index)}
        class={{
          'generated-card-item': true,
          'is-entering': isEntering,
          'map-widgets': attachment.type === 'map',
        }}
        onAnimationEnd={isEntering ? (event: AnimationEvent) => this.handleCardEnterAnimationEnd(index, event) : undefined}
      >
        {this.renderGeneratedCardContent(attachment)}
      </div>
    );
  }

  renderAnswerPart(part: MessagePart, index: number) {
    if (part.type === 'text') {
      return <div key={`text-${index}`} class="assistant-response-content" innerHTML={MarkdownService.render(part.content)}></div>;
    }
    return null;
  }

  render() {
    if (!this.message) return null;

    if (this.message.role === 'user') {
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
    const view =
      this.pendingView ??
      buildWorkflowView(effectiveWorkflowMessages, effectiveHistory, {
        isLive: this.isWorkflowLive,
        projectSourcesCount: this.projectSourcesCount,
      });
    const generatedCards = this.pendingView
      ? this.pendingGeneratedCards
      : getWorkflowGeneratedCards(this.message, effectiveWorkflowMessages, view);
    const visibleGeneratedCards = generatedCards.slice(0, this.revealedCardCount);
    const shouldMountSummary = view.steps.length > 0 || this.isWorkflowLive;
    const showSummaryHeader = view.steps.length > 0 || (this.isWorkflowLive && view.answerText.length === 0);
    const liveActivity = this.isWorkflowLive ? getLiveActivity(view, view.lastRound) : null;

    let liveLabel: StatusPart[] = [{ text: 'Thinking…' }];
    let liveLabelKey = 'thinking';
    if (liveActivity?.kind === 'tool') {
      const lastRoundId = view.lastRound?.id;
      const liveHistory = lastRoundId ? effectiveHistory.filter(msg => msg.id !== lastRoundId) : effectiveHistory;
      const files = collectConversationFiles(liveHistory).entries;
      const images = collectConversationImages(liveHistory).entries;
      liveLabel = getToolLiveLabel(liveActivity.call, liveActivity.progress, { files, images });
      liveLabelKey = liveActivity.key;
    } else if (liveActivity?.kind === 'writing') {
      liveLabel = [{ text: 'Writing response…' }];
      liveLabelKey = 'writing';
    }
    const doneLabel = getWorkDoneLabel(view, this.message);
    const renderedAnswerParts = view.answerParts.filter(part => part.type === 'text' && part.content.trim().length > 0);
    const showAnswerParts = renderedAnswerParts.length > 0 && !this.isAnswerGated;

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
        <link rel="stylesheet" href="/assets/katex/katex.min.css" />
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

        {visibleGeneratedCards.length > 0 && (
          <div class="generated-cards-block" data-card-animation-version={String(this.cardAnimationVersion)}>
            {visibleGeneratedCards.map((card, index) => this.renderGeneratedCard(card, index))}
          </div>
        )}

        {showAnswerParts && (
          <div
            class={{
              'assistant-answer-section': true,
              'is-entering': this.answerJustRevealed && !this.isWritingAnswer,
            }}
          >
            {renderedAnswerParts.map((part, index) => this.renderAnswerPart(part, index))}
          </div>
        )}

        {this.message.toolBudgetPaused && !this.isWritingAnswer && !this.isAnswerGated && (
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

        {this.message.role === 'assistant' && !this.isWritingAnswer && !this.isAnswerGated && (this.message.content || generatedCards.length > 0) && (
          <localmind-message-actions message={this.message} visible={this.isHovered} isLastMessage={this.isLastMessage}></localmind-message-actions>
        )}
      </div>
    );
  }
}
