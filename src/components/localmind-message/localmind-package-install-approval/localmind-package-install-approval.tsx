import { Component, Event, EventEmitter, h, Prop, State } from '@stencil/core';
import type { Message, ToolCall } from '../../../types/interfaces';
import { getPackageRegistryUrl } from '../../../utils/tool-approval';

interface PackageInstallResult {
  language: string;
  package: string;
  stdout?: string;
  stderr?: string;
  exit_code?: number | null;
  success?: boolean;
  denied?: boolean;
  error?: string | null;
}

function parseInstallResult(message?: Message): PackageInstallResult | null {
  if (!message || message.role !== 'tool' || message.name !== 'install_code_module') return null;
  try {
    return JSON.parse(message.content);
  } catch {
    return null;
  }
}

@Component({
  tag: 'localmind-package-install-approval',
  styleUrl: 'localmind-package-install-approval.css',
  shadow: true,
})
export class LocalMindPackageInstallApproval {
  @Prop() call!: ToolCall;
  @Prop() resultMessage?: Message;
  @Prop() assistantMessage?: Message;
  @Prop() callIndex: number = 0;
  @Prop() pendingApproval: boolean = false;
  @Prop() untrustedReasons: string[] = [];

  @Event({ bubbles: true, composed: true }) toolApprovalDecided!: EventEmitter<{
    assistantMessageId: string;
    callIndex: number;
    toolName: string;
    approved: boolean;
  }>;

  @State() localDecision: 'approved' | 'denied' | null = null;

  private handleDecision(approved: boolean) {
    if (this.localDecision || !this.assistantMessage?.id) return;
    this.localDecision = approved ? 'approved' : 'denied';
    this.toolApprovalDecided.emit({
      assistantMessageId: this.assistantMessage.id,
      callIndex: this.callIndex,
      toolName: 'install_code_module',
      approved,
    });
  }

  render() {
    if (!this.call) return null;

    const result = parseInstallResult(this.resultMessage);
    const language = String(this.call.function.arguments?.language || '').trim().toLowerCase();
    const pkg = String(this.call.function.arguments?.package || '').trim();
    const ecosystemLabel = language === 'python' ? 'Python (PyPI)' : language === 'javascript' ? 'JavaScript (npm)' : language || 'Package';
    const registryUrl = getPackageRegistryUrl(language, pkg);

    const awaitingApproval = Boolean(this.pendingApproval && !result && !this.localDecision);
    const isDenied = Boolean(result?.denied || (!result && this.localDecision === 'denied'));
    const isInstalling = !awaitingApproval && !isDenied && !result;
    const isSuccess = Boolean(result?.success);
    const isFailed = Boolean(result && !result.success && !result.denied);

    const badgeText = awaitingApproval
      ? 'Approval required'
      : isDenied
        ? 'Denied'
        : isInstalling
          ? 'Installing...'
          : isSuccess
            ? 'Installed'
            : 'Failed';

    return (
      <section
        class={{
          'pkg-approval-card': true,
          'is-pending': awaitingApproval,
          'is-denied': isDenied,
          'is-failed': isFailed,
          'is-success': isSuccess,
        }}
        aria-label="Package installation request"
      >
        <div class="pkg-header">
          <div class="pkg-title">
            <sl-icon name={awaitingApproval ? 'shield-lock' : 'box-seam'} aria-hidden="true"></sl-icon>
            <span>Install package</span>
          </div>
          <span
            class={{
              'pkg-badge': true,
              'is-pending': awaitingApproval,
              'is-denied': isDenied,
              'is-failed': isFailed,
              'is-success': isSuccess,
              'is-running': isInstalling,
            }}
          >
            {isInstalling && <sl-spinner></sl-spinner>}
            <span>{badgeText}</span>
          </span>
        </div>

        <div class="pkg-meta">
          <div class="pkg-row">
            <span class="pkg-label">Ecosystem:</span>
            <span class="pkg-value">{ecosystemLabel}</span>
          </div>
          <div class="pkg-row">
            <span class="pkg-label">Package:</span>
            <code class="pkg-code">{pkg}</code>
          </div>
          {registryUrl && (
            <div class="pkg-row">
              <span class="pkg-label">Registry:</span>
              <a class="pkg-link" href={registryUrl} target="_blank" rel="noopener noreferrer">
                {registryUrl}
              </a>
            </div>
          )}
        </div>

        {awaitingApproval && this.untrustedReasons.length > 0 && (
          <div class="pkg-warning">
            <sl-icon name="shield-exclamation" aria-hidden="true"></sl-icon>
            <span>
              This conversation includes untrusted external content ({this.untrustedReasons.join(', ')}). Verify the
              package name before installing to avoid typosquatting or supply-chain attacks.
            </span>
          </div>
        )}

        {awaitingApproval && (
          <div class="pkg-actions">
            <sl-button size="small" variant="primary" class="approve-btn" onClick={() => this.handleDecision(true)}>
              <sl-icon slot="prefix" name="download"></sl-icon>
              Approve install
            </sl-button>
            <sl-button size="small" variant="default" class="deny-btn" onClick={() => this.handleDecision(false)}>
              <sl-icon slot="prefix" name="x-circle"></sl-icon>
              Deny
            </sl-button>
          </div>
        )}

        {result?.error && <p class={isDenied ? 'pkg-denied-note' : 'pkg-error'}>{result.error}</p>}
      </section>
    );
  }
}
