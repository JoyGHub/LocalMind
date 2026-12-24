import { Component, Element, Event, EventEmitter, h, Listen, Prop, State, Watch } from '@stencil/core';
import hljs from 'highlight.js';
import { Message, MessageAttachment, MessagePart, ToolCall } from '../../types/interfaces';
import { MarkdownService } from '../../services/markdown.service';
import { getMessageAttachments, getMessageParts } from '../../utils/message-parts';
import { downloadImageAsFormat, ImageDownloadFormat } from '../../utils/image-download';
import { toImageDataUri } from '../../utils/conversation-images';
import { sanitizeTerminalOutput } from '../../utils/ansi';
import { renderDiagram } from '../../services/diagram.service';
import { getActiveEffectiveTheme, themeService, type EffectiveTheme } from '../../services/theme.service';
import { downloadSvg } from '../../utils/diagram-download';

type ToolStatusPart = { text: string; emphasis?: boolean };
type ToolStatus = { icon: string; parts: ToolStatusPart[] };
type CodeExecutionResult = {
  language: string;
  stdout: string;
  stderr: string;
  exit_code: number | null;
  success: boolean;
  error: string | null;
  duration_ms: number;
  running?: boolean;
};

let nextDiagramRenderId = 0;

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

  @State() isHovered = false;
  @State() openCodeExecutionBlocks: Record<number, boolean> = {};
  @State() fullscreenImage: { src: string; alt: string; fileName?: string } | null = null;
  @State() fullscreenDiagram: { svg: string; title: string; fileName: string } | null = null;
  @State() isEditing = false;
  @State() editDraft = '';
  @State() activeTheme: EffectiveTheme = getActiveEffectiveTheme();

  @Event({ bubbles: true, composed: true }) editUserMessageEvent!: EventEmitter<{ messageId: string; content: string }>;

  previousResponseText: string | null = null;
  private editTextareaEl?: HTMLElement & { value?: string };
  private downloadMenuListeners = new Map<HTMLElement, EventListener>();
  private diagramRenderKeys = new Map<number, string>();
  private diagramRenderTokens = new Map<number, number>();
  private unsubscribeTheme?: () => void;

  @Watch('message')
  handleMessageChange(newMessage: Message | undefined, oldMessage: Message | undefined) {
    if (newMessage?.id !== oldMessage?.id) {
      this.openCodeExecutionBlocks = {};
      this.diagramRenderKeys.clear();
      this.isEditing = false;
      this.editDraft = '';
    }
  }

  @Listen('editRequestedEvent')
  handleEditRequested(event: CustomEvent<string>) {
    if (this.message?.role !== 'user' || event.detail !== this.message.id) return;
    event.stopPropagation();
    this.editDraft = this.message.content;
    this.isEditing = true;
  }

  private handleEditCancel = () => {
    this.isEditing = false;
    this.editDraft = '';
  };

  private registerEditTextarea = (el: Element | undefined) => {
    const textarea = el as (HTMLElement & { value?: string }) | undefined;
    if (this.editTextareaEl === textarea) return;
    if (this.editTextareaEl) {
      this.editTextareaEl.removeEventListener('sl-input', this.handleEditInput);
    }
    this.editTextareaEl = textarea;
    if (this.editTextareaEl) {
      this.editTextareaEl.addEventListener('sl-input', this.handleEditInput);
    }
  };

  private handleEditSave = () => {
    if (!this.message || this.message.role !== 'user') return;
    const rawValue = this.editTextareaEl?.value ?? this.editDraft;
    const trimmed = rawValue.trim();
    const hasAttachments = Boolean(this.message.images?.length || this.message.attachedFiles?.length);
    if (!trimmed && !hasAttachments) return;

    this.isEditing = false;
    this.editUserMessageEvent.emit({ messageId: this.message.id, content: trimmed });
  };

  private handleEditKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      this.handleEditCancel();
    } else if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      this.handleEditSave();
    }
  };

  private handleEditInput = (event: Event) => {
    const target = event.target as HTMLTextAreaElement & { value?: string };
    this.editDraft = target?.value ?? '';
  };

  componentDidLoad() {
    this.el.shadowRoot?.addEventListener('sl-show', this.boundHandleCodeExecutionToggle);
    this.el.shadowRoot?.addEventListener('sl-hide', this.boundHandleCodeExecutionToggle);
    this.unsubscribeTheme = themeService.subscribe(theme => {
      if (this.activeTheme !== theme) {
        this.activeTheme = theme;
      }
    });
  }

  disconnectedCallback() {
    this.unsubscribeTheme?.();
    this.unsubscribeTheme = undefined;
    if (this.editTextareaEl) {
      this.editTextareaEl.removeEventListener('sl-input', this.handleEditInput);
      this.editTextareaEl = undefined;
    }
    for (const [menu, listener] of this.downloadMenuListeners) {
      menu.removeEventListener('sl-select', listener);
    }
    this.downloadMenuListeners.clear();
    this.el.shadowRoot?.removeEventListener('sl-show', this.boundHandleCodeExecutionToggle);
    this.el.shadowRoot?.removeEventListener('sl-hide', this.boundHandleCodeExecutionToggle);
  }

  boundHandleCodeExecutionToggle = (event: Event) => {
    const target = event.target as HTMLElement | null;
    if (!target?.classList?.contains('code-execution')) return;
    const indexAttr = target.getAttribute('data-code-index');
    if (indexAttr === null) return;
    const index = Number(indexAttr);
    if (Number.isNaN(index)) return;

    const isOpen = event.type === 'sl-show';
    if ((this.openCodeExecutionBlocks[index] ?? true) !== isOpen) {
      this.openCodeExecutionBlocks = { ...this.openCodeExecutionBlocks, [index]: isOpen };
    }
  };

  private registerDownloadMenu(el: Element | undefined, generatedImage: Extract<MessageAttachment, { type: 'generated-image' }>) {
    const menu = el as HTMLElement | undefined;
    if (!menu) return;
    const existing = this.downloadMenuListeners.get(menu);
    if (existing) {
      menu.removeEventListener('sl-select', existing);
    }
    const listener: EventListener = (event: Event) => {
      const customEvent = event as CustomEvent<{ item: { value?: string } }>;
      const format = customEvent.detail?.item?.value as ImageDownloadFormat | undefined;
      if (!format) return;
      downloadImageAsFormat(generatedImage.url, format, generatedImage.name);
    };
    menu.addEventListener('sl-select', listener);
    this.downloadMenuListeners.set(menu, listener);
  }

  getAssistantMessageForToolCall(call: ToolCall): Message {
    return this.history.find(message => message.role === 'assistant' && message.tool_calls?.includes(call)) ?? this.message;
  }

  openFullscreenImage = (src: string, alt: string, fileName?: string) => {
    this.fullscreenImage = { src, alt, fileName };
  };

  handleImageClick = (generatedImage: Extract<MessageAttachment, { type: 'generated-image' }>) => {
    this.openFullscreenImage(generatedImage.url, generatedImage.prompt || 'Generated image', generatedImage.name);
  };

  handleDownloadControlClick = (event: MouseEvent) => {
    event.stopPropagation();
  };

  handleCloseFullscreen = () => {
    this.fullscreenImage = null;
    this.fullscreenDiagram = null;
  };

  openFullscreenDiagram = (diagram: Extract<MessageAttachment, { type: 'diagram' }>, index: number) => {
    const svg = this.el.shadowRoot?.querySelector<SVGElement>(`.diagram-render[data-diagram-index="${index}"] svg`);
    if (!svg) return;
    this.fullscreenDiagram = { svg: svg.outerHTML, title: diagram.title, fileName: diagram.title };
  };

  downloadDiagram = (diagram: Extract<MessageAttachment, { type: 'diagram' }>, index: number) => {
    const svg = this.el.shadowRoot?.querySelector<SVGElement>(`.diagram-render[data-diagram-index="${index}"] svg`);
    if (!svg) return;
    downloadSvg(svg.outerHTML, diagram.title);
  };

  componentDidRender() {
    void this.renderDiagramAttachment();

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

  private async renderDiagramAttachment() {
    const diagrams = this.message
      ? getMessageAttachments(this.message).filter(
        (attachment): attachment is Extract<MessageAttachment, { type: 'diagram' }> => attachment.type === 'diagram',
      )
      : [];
    if (diagrams.length === 0) {
      this.diagramRenderKeys.clear();
      return;
    }

    await Promise.all(
      diagrams.map(async (diagram, index) => {
        const container = this.el.shadowRoot?.querySelector<HTMLElement>(`.diagram-render[data-diagram-index="${index}"]`);
        if (!container) {
          this.diagramRenderKeys.delete(index);
          return;
        }

        const renderKey = `${this.message.id}:${index}:${this.activeTheme}:${diagram.mermaidCode}`;
        if (this.diagramRenderKeys.get(index) === renderKey) return;

        this.diagramRenderKeys.set(index, renderKey);
        const renderToken = (this.diagramRenderTokens.get(index) ?? 0) + 1;
        this.diagramRenderTokens.set(index, renderToken);
        container.textContent = 'Rendering diagram...';

        try {
          const svg = await renderDiagram(diagram.mermaidCode, `localmind-diagram-${++nextDiagramRenderId}`);
          if (renderToken !== this.diagramRenderTokens.get(index) || !container.isConnected) return;
          container.innerHTML = svg;
        } catch (error) {
          if (renderToken !== this.diagramRenderTokens.get(index) || !container.isConnected) return;
          const message = error instanceof Error ? error.message : String(error);
          container.textContent = `Unable to render diagram: ${message}`;
        }
      }),
    );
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

  getToolStatus(call: ToolCall): ToolStatus {
    const args = call.function.arguments;
    const getText = (key: string) => {
      const value = args[key];
      return typeof value === 'string' && value.trim() ? value.trim() : undefined;
    };
    const withDetail = (icon: string, prefix: string, detail: string | undefined, fallback: string) => ({
      icon,
      parts: [{ text: prefix }, { text: detail || fallback, emphasis: Boolean(detail) }, { text: '...' }],
    });

    switch (call.function.name) {
      case 'search_web':
        return withDetail('search', 'Searching for ', getText('query'), 'information');
      case 'fetch_web_page':
        return withDetail('globe', 'Reading ', getText('url'), 'the requested web page');
      case 'search_place_by_query':
        return withDetail('geo-alt', 'Finding places matching ', getText('query'), 'your search');
      case 'search_nearby_places':
        return withDetail('geo-alt', 'Finding nearby ', getText('category'), 'places');
      case 'get_weather':
        return withDetail('cloud-sun', 'Getting weather for ', getText('location'), 'your location');
      case 'get_country_info':
        return withDetail('globe', 'Getting info on ', getText('country_name'), 'the requested country');
      case 'get_wikipedia_summary':
        return withDetail('book', 'Looking up ', getText('topic'), 'that topic');
      case 'get_world_time':
        return withDetail('clock', 'Checking the time in ', getText('timezone'), 'the requested location');
      case 'get_crypto_price':
        return withDetail('currency-bitcoin', 'Checking the price of ', getText('coin_id'), 'that cryptocurrency');
      case 'search_memories':
        return withDetail('journal-text', 'Searching your memories for ', getText('query'), 'relevant details');
      case 'generate_pdf_report':
        return withDetail('file-earmark-pdf', 'Generating a PDF about ', getText('title'), 'your topic');
      case 'generate_image': {
        const inputImage = getText('input_image');
        if (inputImage) {
          return withDetail('image', `Editing ${inputImage}: `, getText('prompt'), 'your image');
        }
        return withDetail('image', 'Generating an image of ', getText('prompt'), 'your description');
      }
      case 'upscale_image': {
        const rawScale = args?.scale;
        const scaleLabel =
          typeof rawScale === 'number' && Number.isFinite(rawScale)
            ? `${rawScale}x`
            : typeof rawScale === 'string' && rawScale.trim()
              ? `${rawScale.trim().replace(/x$/i, '')}x`
              : undefined;
        return withDetail('arrows-angle-expand', 'Upscaling image ', scaleLabel, 'locally');
      }
      case 'calculator':
        return { icon: 'calculator', parts: [{ text: 'Calculating...' }] };
      case 'convert_units': {
        const from = getText('from_unit');
        const to = getText('to_unit');
        return {
          icon: 'arrow-left-right',
          parts: [
            { text: 'Converting from ' },
            { text: from || 'one unit', emphasis: Boolean(from) },
            { text: ' to ' },
            { text: to || 'another unit', emphasis: Boolean(to) },
            { text: '...' },
          ],
        };
      }
      case 'convert_timestamp_to_date':
        return { icon: 'calendar3', parts: [{ text: 'Converting timestamp...' }] };
      case 'get_user_latitude_and_longitude':
        return { icon: 'geo-alt', parts: [{ text: 'Getting your location...' }] };
      case 'get_all_memories':
        return { icon: 'journal-text', parts: [{ text: 'Retrieving your saved memories...' }] };
      case 'add_memory':
        return { icon: 'bookmark-plus', parts: [{ text: 'Saving a memory...' }] };
      default:
        return {
          icon: 'gear',
          parts: [{ text: `Running ${call.function.name.replace(/_/g, ' ')}...` }],
        };
    }
  }

  getCodeExecutionResult(message?: Message): CodeExecutionResult | null {
    if (!message) return null;
    if (message.role !== 'tool' || message.name !== 'execute_code') return null;
    try {
      return JSON.parse(message.content);
    } catch {
      return null;
    }
  }

  formatCodeLanguage(language: string): string {
    const normalized = language.trim().toLowerCase();
    if (normalized === 'python') return 'Python';
    if (normalized === 'javascript') return 'JavaScript';
    return language.trim() || 'code';
  }

  highlightCode(code: string, language: string): string {
    const normalizedLang = language.trim().toLowerCase();
    try {
      if (normalizedLang && hljs.getLanguage(normalizedLang)) {
        return hljs.highlight(code, { language: normalizedLang }).value;
      }
      return hljs.highlightAuto(code).value;
    } catch {
      return code.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    }
  }

  getExecutionSummaryStatus(result: CodeExecutionResult | null): string {
    if (!result || result.running) return 'Running...';
    const hasDuration = typeof result.duration_ms === 'number' && Number.isFinite(result.duration_ms);
    const durationSuffix = hasDuration ? ` · ${result.duration_ms} ms` : '';
    if (result.success) return `Completed${durationSuffix}`;
    if (result.exit_code === null) return `Timed out${durationSuffix}`;
    if (typeof result.exit_code !== 'number') return `Failed${durationSuffix}`;
    return `Failed (exit ${result.exit_code})${durationSuffix}`;
  }

  renderExecutionOutput(result: CodeExecutionResult | null) {
    const stdout = sanitizeTerminalOutput(result?.stdout ?? '');
    const stderr = sanitizeTerminalOutput(result?.stderr ?? '');
    const error = sanitizeTerminalOutput(result?.error ?? '');
    const hasStdout = stdout.length > 0;
    const hasStderr = stderr.length > 0;
    const hasError = error.length > 0;
    const isRunning = !result || Boolean(result.running);
    const statusText = result
      ? result.running
        ? hasStdout || hasStderr
          ? 'Execution in progress...'
          : 'Waiting for output...'
        : result.exit_code === null
          ? 'Exit code: timed out'
          : typeof result.exit_code === 'number'
            ? `Exit code: ${result.exit_code}`
            : result.success
              ? 'Completed'
              : 'Execution failed'
      : 'Waiting for output...';

    return (
      <div class="execution-output">
        {hasStdout && (
          <section class="execution-section">
            <div class="execution-section-header">
              <span class="execution-section-label">Output</span>
              <sl-copy-button value={stdout}></sl-copy-button>
            </div>
            <pre class="execution-pre">{stdout}</pre>
          </section>
        )}
        {hasStderr && (
          <section class="execution-section execution-stderr-section">
            <div class="execution-section-header">
              <span class="execution-section-label">stderr</span>
              <sl-copy-button value={stderr}></sl-copy-button>
            </div>
            <pre class="execution-pre execution-stderr-pre">{stderr}</pre>
          </section>
        )}
        {hasError && <p class="execution-error">{error}</p>}
        <div class="execution-status">
          {isRunning && <sl-spinner></sl-spinner>}
          <span>{statusText}</span>
        </div>
      </div>
    );
  }

  renderCodeExecutionBlock(call: ToolCall, index: number, executionResult: CodeExecutionResult | null) {
    const language = String(call.function.arguments.language || 'code');
    const code = String(call.function.arguments.code || '');
    const isRunning = !executionResult || Boolean(executionResult.running);
    const isFailed = Boolean(executionResult && !executionResult.running && !executionResult.success);
    const isOpen = this.openCodeExecutionBlocks[index] ?? true;

    return (
      <sl-details
        key={index}
        data-code-index={String(index)}
        open={isOpen}
        class={{
          'code-execution': true,
          'code-execution-running': isRunning,
          'code-execution-failed': isFailed,
        }}
      >
        <span slot="summary" class="code-execution-summary">
          <span class="code-execution-title">
            <sl-icon name={isFailed ? 'exclamation-triangle' : 'terminal'} aria-hidden="true"></sl-icon>
            <span>Run {this.formatCodeLanguage(language)}</span>
          </span>
          <span
            class={{
              'code-execution-badge': true,
              'is-running': isRunning,
              'is-failed': isFailed,
              'is-success': !isRunning && !isFailed,
            }}
          >
            {isRunning && <sl-spinner></sl-spinner>}
            <span>{this.getExecutionSummaryStatus(executionResult)}</span>
          </span>
        </span>
        <section class="execution-section">
          <div class="execution-section-header">
            <span class="execution-section-label">{language}</span>
            <div class="execution-section-actions">
              <localmind-code-download code={encodeURIComponent(code)} extension={language || 'txt'}></localmind-code-download>
              <sl-copy-button value={code}></sl-copy-button>
            </div>
          </div>
          <pre class="execution-pre">
            <code class={`hljs ${language}`} innerHTML={this.highlightCode(code, language)}></code>
          </pre>
        </section>
        {this.renderExecutionOutput(executionResult)}
      </sl-details>
    );
  }

  renderPart(part: MessagePart, index: number, executionResult: CodeExecutionResult | null = null) {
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
          return this.renderCodeExecutionBlock(part.call, index, executionResult);
        }

        const status = this.getToolStatus(part.call);
        return (
          <div key={index} class="tool-indicator">
            <sl-icon name={status.icon} aria-hidden="true"></sl-icon>
            <span>{status.parts.map(part => (part.emphasis ? <strong>{part.text}</strong> : part.text))}</span>
          </div>
        );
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
    const generatedImages = attachments.filter(
      (attachment): attachment is Extract<MessageAttachment, { type: 'generated-image' }> => attachment.type === 'generated-image',
    );
    const diagrams = attachments.filter(
      (attachment): attachment is Extract<MessageAttachment, { type: 'diagram' }> => attachment.type === 'diagram',
    );
    const attachedImageFiles = (this.message.attachedFiles ?? []).filter(file => file.type?.startsWith('image/'));
    const attachedImageUris = (this.message.images ?? []).map((img, idx) => ({
      src: toImageDataUri(img, attachedImageFiles[idx]?.type),
      name: attachedImageFiles[idx]?.name || `image-${idx + 1}.png`,
    }));
    const nonImageAttachedFiles = this.message.images?.length
      ? (this.message.attachedFiles ?? []).filter(file => !file.type?.startsWith('image/'))
      : (this.message.attachedFiles ?? []);
    const hasUserAttachments = Boolean(this.message.images?.length || this.message.attachedFiles?.length);
    const canSaveEdit = Boolean(this.editDraft.trim() || hasUserAttachments);

    if (this.message.role === 'user') {
      return (
        <div
          class="user-message-wrapper"
          onMouseEnter={() => (this.isHovered = true)}
          onMouseLeave={() => (this.isHovered = false)}
          id={this.message.id}
        >
          <div
            class={{
              'message': true,
              'user-message': true,
              'editing': this.isEditing,
            }}
          >
            {this.isEditing ? (
              <div class="user-edit-container">
                <sl-textarea
                  class="user-edit-textarea"
                  resize="auto"
                  rows={2}
                  value={this.editDraft}
                  ref={this.registerEditTextarea}
                  onKeyDown={this.handleEditKeyDown}
                ></sl-textarea>
                <div class="user-edit-actions">
                  <sl-button size="small" variant="default" onClick={this.handleEditCancel}>
                    Cancel
                  </sl-button>
                  <sl-button size="small" variant="primary" disabled={!canSaveEdit} onClick={this.handleEditSave}>
                    Save &amp; Regenerate
                  </sl-button>
                </div>
              </div>
            ) : (
              this.message.content.trim() !== '' && <p>{this.message.content}</p>
            )}

            {/* User Attached Images */}
            {attachedImageUris.length > 0 && (
              <div class="user-attached-images">
                {attachedImageUris.map((img, idx) => (
                  <img
                    key={idx}
                    class="user-attached-image"
                    src={img.src}
                    alt={img.name}
                    title={img.name}
                    onClick={() => this.openFullscreenImage(img.src, img.name, img.name)}
                  />
                ))}
              </div>
            )}

            {/* User Attached Files (Read-Only) */}
            {nonImageAttachedFiles.length > 0 && (
              <div class="attached-files-container">
                {nonImageAttachedFiles.map(file => {
                  const extension = file.name.split('.').pop()?.toLowerCase();

                  let iconName = 'file-earmark';
                  if (extension === 'pdf') iconName = 'file-earmark-pdf';
                  else if (['txt', 'md', 'csv', 'json', 'xml', 'js', 'ts', 'html', 'css', 'py'].includes(extension || '')) iconName = 'file-earmark-code';

                  return (
                    <div class="file-card read-only">
                      <div class="file-icon-container">
                        <sl-icon name={iconName} class="icon-preview"></sl-icon>
                      </div>
                      <div class="file-details">
                        <span class="file-name">{file.name}</span>
                        <span class="file-size">{(file.size / 1024).toFixed(2)} KB</span>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {!this.isEditing && (
            <localmind-message-actions message={this.message} visible={this.isHovered} isLastMessage={this.isLastMessage}></localmind-message-actions>
          )}

          {this.fullscreenImage && (
            <localmind-fullscreen-image
              src={this.fullscreenImage.src}
              alt={this.fullscreenImage.alt}
              fileName={this.fullscreenImage.fileName}
              onCloseFullscreen={this.handleCloseFullscreen}
            ></localmind-fullscreen-image>
          )}
        </div>
      );
    }

    return (
      <div
        class={{
          'message': true,
          'assistant-message': true,
        }}
        onMouseEnter={() => (this.isHovered = true)}
        onMouseLeave={() => (this.isHovered = false)}
        id={this.message.id}
      >
        {messageParts.map((part, index) => {
          const callResult =
            part.type === 'tool_call' && part.call.function.name === 'execute_code' ? this.getCodeExecutionResult(this.executionMessages[codeExecutionIndex++]) : null;
          return this.renderPart(part, index, callResult);
        })}

        {/* File Attachment Cards (Ensure they're outside the text elements) */}
        {generatedImages.map((generatedImage, index) => (
          <div key={`${generatedImage.url}-${index}`} class="generated-image-card">
            <div class="generated-image-media" onClick={() => this.handleImageClick(generatedImage)}>
              <img class="generated-image-preview" src={generatedImage.url} alt={generatedImage.prompt || 'Generated image'} />
              <div class="generated-image-download-overlay" onClick={this.handleDownloadControlClick}>
                <sl-dropdown placement="top-end" hoist>
                  <span slot="trigger" class="image-download-icon-btn" role="button" tabindex={0} aria-label="Download image">
                    <sl-icon name="download"></sl-icon>
                  </span>
                  <sl-menu ref={(el: Element | undefined) => this.registerDownloadMenu(el, generatedImage)}>
                    <sl-menu-item value="png">PNG</sl-menu-item>
                    <sl-menu-item value="jpg">JPG</sl-menu-item>
                    <sl-menu-item value="webp">WEBP</sl-menu-item>
                    <sl-menu-item value="bmp">BMP</sl-menu-item>
                    <sl-menu-item value="gif">GIF</sl-menu-item>
                    <sl-menu-item value="ico">ICO</sl-menu-item>
                  </sl-menu>
                </sl-dropdown>
              </div>
            </div>
            <div class="generated-image-footer">
              <div class="generated-image-meta">
                {generatedImage.modelName && <span class="generated-image-badge">{generatedImage.modelName}</span>}
                {(generatedImage.mode === 'img2img' || generatedImage.mode === 'ref_edit') && (
                  <span class="generated-image-badge generated-image-mode-badge">Image-to-Image</span>
                )}
                {generatedImage.width && generatedImage.height && (
                  <span class="generated-image-resolution">
                    {generatedImage.width}x{generatedImage.height}
                  </span>
                )}
              </div>
            </div>
          </div>
        ))}

        {diagrams.map((diagram, index) => (
          <section key={`${diagram.title}-${index}`} class="diagram-card" aria-label={diagram.title}>
            <div class="diagram-header">
              <h3 class="diagram-title">{diagram.title}</h3>
              <div class="diagram-actions">
                <button
                  class="diagram-action-button"
                  type="button"
                  aria-label="View diagram fullscreen"
                  onClick={() => this.openFullscreenDiagram(diagram, index)}
                >
                  <sl-icon name="arrows-fullscreen"></sl-icon>
                </button>
                <button
                  class="diagram-action-button"
                  type="button"
                  aria-label="Download diagram as SVG"
                  onClick={() => this.downloadDiagram(diagram, index)}
                >
                  <sl-icon name="download"></sl-icon>
                </button>
              </div>
            </div>
            <div class="diagram-render" data-diagram-index={String(index)} role="img" aria-label={diagram.title}></div>
            <details class="diagram-source">
              <summary>Mermaid source</summary>
              <pre><code>{diagram.mermaidCode}</code></pre>
            </details>
          </section>
        ))}

        {this.fullscreenImage && (
          <localmind-fullscreen-image
            src={this.fullscreenImage.src}
            alt={this.fullscreenImage.alt}
            fileName={this.fullscreenImage.fileName}
            onCloseFullscreen={this.handleCloseFullscreen}
          ></localmind-fullscreen-image>
        )}

        {this.fullscreenDiagram && (
          <localmind-fullscreen-diagram
            svg={this.fullscreenDiagram.svg}
            diagramTitle={this.fullscreenDiagram.title}
            fileName={this.fullscreenDiagram.fileName}
            onCloseFullscreen={this.handleCloseFullscreen}
          ></localmind-fullscreen-diagram>
        )}

        {/* Actions: Hidden while streaming */}
        {this.message.role === 'assistant' && !this.isWritingAnswer && this.message.content && (
          <localmind-message-actions message={this.message} visible={this.isHovered} isLastMessage={this.isLastMessage}></localmind-message-actions>
        )}
      </div>
    );
  }
}
