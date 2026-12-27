import { Component, Event, EventEmitter, h, Prop, State, Watch } from '@stencil/core';
import type { Message, ToolCall } from '../../../types/interfaces';
import { dbService } from '../../../services/database.service';
import { collectConversationImages } from '../../../utils/conversation-images';
import { resolveImageDisplayLabel } from '../../../utils/tool-status';

interface ToolResolutionPayload {
  denied?: boolean;
  error?: string | null;
  status?: string;
  success?: boolean;
  message?: string;
  running?: boolean;
  deletedContent?: string;
}

function parseToolPayload(message?: Message): ToolResolutionPayload | null {
  if (!message || message.role !== 'tool') return null;
  try {
    const parsed = JSON.parse(message.content);
    return parsed && typeof parsed === 'object' ? (parsed as ToolResolutionPayload) : null;
  } catch {
    return null;
  }
}

@Component({
  tag: 'localmind-tool-approval-card',
  styleUrl: 'localmind-tool-approval-card.css',
  shadow: true,
})
export class LocalMindToolApprovalCard {
  @Prop() call!: ToolCall;
  @Prop() resultMessage?: Message;
  @Prop() assistantMessage?: Message;
  @Prop() callIndex: number = 0;
  @Prop() pendingApproval: boolean = false;
  @Prop() reason?: string;
  @Prop() untrustedReasons: string[] = [];
  @Prop() history: Message[] = [];

  @Event({ bubbles: true, composed: true }) toolApprovalDecided!: EventEmitter<{
    assistantMessageId: string;
    callIndex: number;
    toolName: string;
    approved: boolean;
  }>;

  @State() localDecision: 'approved' | 'denied' | null = null;
  @State() resolvedMemoryContent: string | null = null;
  @State() resolvedMemoryMissing: boolean = false;

  private memoryLookupToken = 0;
  private isDisconnected = false;

  componentWillLoad() {
    this.isDisconnected = false;
    void this.loadDeleteMemoryPreview();
  }

  disconnectedCallback() {
    this.isDisconnected = true;
    this.memoryLookupToken++;
  }

  @Watch('call')
  handleCallChange() {
    void this.loadDeleteMemoryPreview();
  }

  private async loadDeleteMemoryPreview() {
    const token = ++this.memoryLookupToken;
    this.resolvedMemoryContent = null;
    this.resolvedMemoryMissing = false;

    if (this.call?.function?.name !== 'delete_memory') return;
    const memoryId = String(this.call.function.arguments?.id ?? '').trim();
    if (!memoryId) return;

    const existingResult = parseToolPayload(this.resultMessage);
    if (typeof existingResult?.deletedContent === 'string' && existingResult.deletedContent.trim()) {
      this.resolvedMemoryContent = existingResult.deletedContent;
      return;
    }

    try {
      const memory = await dbService.getMemory(memoryId);
      if (this.isDisconnected || token !== this.memoryLookupToken) return;
      if (memory?.content) {
        this.resolvedMemoryContent = memory.content;
      } else {
        this.resolvedMemoryMissing = true;
      }
    } catch {
      if (this.isDisconnected || token !== this.memoryLookupToken) return;
      this.resolvedMemoryMissing = true;
    }
  }

  private handleDecision(approved: boolean) {
    if (this.localDecision || !this.assistantMessage?.id || !this.call?.function?.name) return;
    this.localDecision = approved ? 'approved' : 'denied';
    this.toolApprovalDecided.emit({
      assistantMessageId: this.assistantMessage.id,
      callIndex: this.callIndex,
      toolName: this.call.function.name,
      approved,
    });
  }

  private getMetadata() {
    const name = this.call.function.name;
    const args = this.call.function.arguments || {};

    if (name === 'reverse_image_search') {
      const rawImageId = typeof args.image_id === 'string' && args.image_id.trim() ? args.image_id.trim() : undefined;
      const images = this.history.length > 0 ? collectConversationImages(this.history).entries : [];
      const resolvedImageLabel = resolveImageDisplayLabel(
        rawImageId,
        { images, resultMessage: this.resultMessage },
        { fallbackToLatest: true },
      );
      return {
        icon: 'image',
        title: 'Upload image for reverse search',
        approveLabel: 'Approve upload',
        rows: [
          { label: 'Destination', value: 'SerpApi / Google Lens (external upload, expires in 10 min)', isCode: false },
          { label: 'Image', value: resolvedImageLabel || 'Latest conversation image', isCode: true },
          ...(args.search_type ? [{ label: 'Mode', value: String(args.search_type), isCode: true }] : []),
        ],
      };
    }

    if (name === 'add_memory') {
      const memoryText = String(args.content ?? args.memory ?? args.fact ?? '').trim();
      return {
        icon: 'bookmark-plus',
        title: 'Save persistent memory',
        approveLabel: 'Approve save',
        rows: [
          { label: 'Memory', value: memoryText || '(empty)', isCode: false },
        ],
      };
    }

    if (name === 'delete_memory') {
      const memoryId = String(args.id ?? '').trim();
      const reasonText = String(args.reason ?? '').trim();
      const result = parseToolPayload(this.resultMessage);
      const memoryText =
        (typeof result?.deletedContent === 'string' && result.deletedContent.trim()) ||
        this.resolvedMemoryContent ||
        (this.resolvedMemoryMissing ? '(memory not found)' : memoryId ? 'Loading memory…' : '(missing ID)');
      return {
        icon: 'trash',
        title: 'Delete saved memory',
        approveLabel: 'Approve delete',
        rows: [
          { label: 'Memory', value: memoryText, isCode: false },
          { label: 'ID', value: memoryId || '(missing ID)', isCode: true },
          ...(reasonText ? [{ label: 'Reason', value: reasonText, isCode: false }] : []),
        ],
      };
    }

    if (name === 'fetch_web_page') {
      const targetUrl = String(args.url || '').trim();
      return {
        icon: 'globe',
        title: 'Fetch external URL',
        approveLabel: 'Approve fetch',
        rows: [
          { label: 'URL', value: targetUrl || '(missing URL)', isCode: true },
        ],
      };
    }

    return {
      icon: 'shield-lock',
      title: `Run ${name}`,
      approveLabel: 'Approve',
      rows: [],
    };
  }

  render() {
    if (!this.call) return null;

    const result = parseToolPayload(this.resultMessage);
    const meta = this.getMetadata();

    const awaitingApproval = Boolean(this.pendingApproval && !result && !this.localDecision);
    const isDenied = Boolean(result?.denied || (!result && this.localDecision === 'denied'));
    const isRunning = Boolean((!awaitingApproval && !isDenied && !result) || result?.running);
    const isFailed = Boolean(
      result &&
        !isDenied &&
        !isRunning &&
        (result.status === 'error' || result.success === false || Boolean(result.error)),
    );
    const isSuccess = Boolean(result && !isDenied && !isRunning && !isFailed);

    const badgeText = awaitingApproval
      ? 'Approval required'
      : isDenied
        ? 'Denied'
        : isRunning
          ? 'Running...'
          : isSuccess
            ? 'Completed'
            : 'Failed';

    return (
      <section
        class={{
          'approval-card': true,
          'is-pending': awaitingApproval,
          'is-denied': isDenied,
          'is-failed': isFailed,
          'is-success': isSuccess,
        }}
        aria-label={meta.title}
      >
        <div class="approval-header">
          <div class="approval-title">
            <sl-icon name={awaitingApproval ? 'shield-lock' : meta.icon} aria-hidden="true"></sl-icon>
            <span>{meta.title}</span>
          </div>
          <span
            class={{
              'approval-badge': true,
              'is-pending': awaitingApproval,
              'is-denied': isDenied,
              'is-failed': isFailed,
              'is-success': isSuccess,
              'is-running': isRunning,
            }}
          >
            {isRunning && <sl-spinner></sl-spinner>}
            <span>{badgeText}</span>
          </span>
        </div>

        {meta.rows.length > 0 && (
          <div class="approval-meta">
            {meta.rows.map((row, idx) => (
              <div class="approval-row" key={idx}>
                <span class="approval-label">{row.label}:</span>
                {row.isCode ? <code class="approval-code">{row.value}</code> : <span class="approval-value">{row.value}</span>}
              </div>
            ))}
          </div>
        )}

        {awaitingApproval && (this.reason || (this.untrustedReasons.length > 0 && !(this.call.function.name === 'add_memory' && Boolean(this.reason)))) && (
          <div class="approval-warning">
            <sl-icon name="shield-exclamation" aria-hidden="true"></sl-icon>
            <span>
              {this.reason || ''}
              {this.untrustedReasons.length > 0 && !(this.call.function.name === 'add_memory' && Boolean(this.reason))
                ? `${this.reason ? ' ' : ''}Untrusted content in conversation (${this.untrustedReasons.join(', ')}). Verify this action before approving.`
                : ''}
            </span>
          </div>
        )}

        {awaitingApproval && (
          <div class="approval-actions">
            <sl-button size="small" variant="primary" class="approve-btn" onClick={() => this.handleDecision(true)}>
              <sl-icon slot="prefix" name="check-circle"></sl-icon>
              {meta.approveLabel}
            </sl-button>
            <sl-button size="small" variant="default" class="deny-btn" onClick={() => this.handleDecision(false)}>
              <sl-icon slot="prefix" name="x-circle"></sl-icon>
              Deny
            </sl-button>
          </div>
        )}

        {(result?.error || ((isFailed || isDenied) && result?.message)) && (
          <p class={isDenied ? 'approval-denied-note' : 'approval-error'}>{result.error || result.message}</p>
        )}
      </section>
    );
  }
}
