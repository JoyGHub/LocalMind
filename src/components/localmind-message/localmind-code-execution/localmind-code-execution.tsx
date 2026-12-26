import { Component, Element, Event, EventEmitter, h, Prop, State } from '@stencil/core';
import hljs from 'highlight.js';
import { CodeExecutionSandboxMode, Message, ToolCall } from '../../../types/interfaces';
import { sanitizeTerminalOutput } from '../../../utils/ansi';
import { analyzeCodeRisks } from '../../../utils/tool-approval';

type CodeExecutionResult = {
  language: string;
  stdout: string;
  stderr: string;
  exit_code: number | null;
  success: boolean;
  error: string | null;
  duration_ms: number;
  running?: boolean;
  denied?: boolean;
  sandbox?: string;
};

function parseCodeExecutionResult(message?: Message): CodeExecutionResult | null {
  if (!message) return null;
  if (message.role !== 'tool' || message.name !== 'execute_code') return null;
  try {
    return JSON.parse(message.content);
  } catch {
    return null;
  }
}

@Component({
  tag: 'localmind-code-execution',
  styleUrl: 'localmind-code-execution.css',
  shadow: true,
})
export class LocalMindCodeExecution {
  @Element() el!: HTMLElement;
  @Prop() call!: ToolCall;
  @Prop() result: CodeExecutionResult | null = null;
  @Prop() executionMessage?: Message;
  @Prop() assistantMessage?: Message;
  @Prop() callIndex: number = 0;
  @Prop() pendingApproval: boolean = false;
  @Prop() untrustedReasons: string[] = [];
  @Prop() sandboxMode: CodeExecutionSandboxMode = 'wasm';
  @Prop() variant: 'card' | 'step' = 'card';

  @Event({ bubbles: true, composed: true }) toolApprovalDecided!: EventEmitter<{
    assistantMessageId: string;
    callIndex: number;
    toolName: string;
    approved: boolean;
  }>;

  @State() isOpen = true;
  @State() localDecision: 'approved' | 'denied' | null = null;

  componentDidLoad() {
    this.el.shadowRoot?.addEventListener('sl-show', this.handleToggle);
    this.el.shadowRoot?.addEventListener('sl-hide', this.handleToggle);
  }

  disconnectedCallback() {
    this.el.shadowRoot?.removeEventListener('sl-show', this.handleToggle);
    this.el.shadowRoot?.removeEventListener('sl-hide', this.handleToggle);
  }

  private handleToggle = (event: Event) => {
    const target = event.target as HTMLElement | null;
    if (!target?.classList?.contains('code-execution')) return;
    const nextOpen = event.type === 'sl-show';
    if (this.isOpen !== nextOpen) {
      this.isOpen = nextOpen;
    }
  };

  private handleDecision = (approved: boolean) => {
    if (this.localDecision || !this.assistantMessage?.id) return;
    this.localDecision = approved ? 'approved' : 'denied';
    this.toolApprovalDecided.emit({
      assistantMessageId: this.assistantMessage.id,
      callIndex: this.callIndex,
      toolName: 'execute_code',
      approved,
    });
  };

  private formatCodeLanguage(language: string): string {
    const normalized = language.trim().toLowerCase();
    if (normalized === 'python') return 'Python';
    if (normalized === 'javascript') return 'JavaScript';
    return language.trim() || 'code';
  }

  private highlightCode(code: string, language: string): string {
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

  private getExecutionSummaryStatus(result: CodeExecutionResult | null, awaitingApproval: boolean): string {
    if (awaitingApproval) return 'Approval required';
    if (result?.denied || this.localDecision === 'denied') return 'Denied';
    if (!result || result.running) return 'Running...';
    const hasDuration = typeof result.duration_ms === 'number' && Number.isFinite(result.duration_ms);
    const durationSuffix = hasDuration ? ` · ${result.duration_ms} ms` : '';
    if (result.success) return `Completed${durationSuffix}`;
    if (result.exit_code === null) return `Timed out${durationSuffix}`;
    if (typeof result.exit_code !== 'number') return `Failed${durationSuffix}`;
    return `Failed (exit ${result.exit_code})${durationSuffix}`;
  }

  private formatSandboxModeLabel(): string {
    if (this.sandboxMode === 'wasm') return 'Browser WASM (Pyodide / Web Worker)';
    if (this.sandboxMode === 'container') return 'Container only (Docker/Podman)';
    if (this.sandboxMode === 'local') return 'Hardened local';
    return 'Auto (Container if available, else Hardened local)';
  }

  private renderApprovalPanel(language: string, code: string, mountedFiles: string[]) {
    const hasUntrusted = this.untrustedReasons.length > 0;
    const riskSignals = analyzeCodeRisks(language, code);
    return (
      <div class="approval-panel" role="region" aria-label="Code execution approval">
        <div class="approval-meta">
          <span class="approval-sandbox-pill">
            <sl-icon name="shield-check" aria-hidden="true"></sl-icon>
            <span>Sandbox: {this.formatSandboxModeLabel()}</span>
          </span>
          {riskSignals.map(signal => (
            <span key={signal.id} class="approval-risk-pill">
              <sl-icon name="exclamation-triangle" aria-hidden="true"></sl-icon>
              <span>{signal.label}</span>
            </span>
          ))}
        </div>
        {mountedFiles.length > 0 && (
          <div class="approval-files">
            <span class="approval-files-label">Mounted read-only files:</span>
            <span>{mountedFiles.join(', ')}</span>
          </div>
        )}
        {hasUntrusted && (
          <div class="approval-warning">
            <sl-icon name="shield-exclamation" aria-hidden="true"></sl-icon>
            <span>
              This conversation includes untrusted external content ({this.untrustedReasons.join(', ')}). Review the
              code carefully before running it.
            </span>
          </div>
        )}
        <div class="approval-actions">
          <sl-button size="small" variant="primary" class="approve-btn" onClick={() => this.handleDecision(true)}>
            <sl-icon slot="prefix" name="play-fill"></sl-icon>
            Run once
          </sl-button>
          <sl-button size="small" variant="default" class="deny-btn" onClick={() => this.handleDecision(false)}>
            <sl-icon slot="prefix" name="x-circle"></sl-icon>
            Deny
          </sl-button>
        </div>
      </div>
    );
  }

  private renderExecutionOutput(result: CodeExecutionResult | null) {
    if (result?.denied) {
      return (
        <div class="execution-output">
          <p class="execution-denied-note">{sanitizeTerminalOutput(result.error || 'Code execution was denied by the user.')}</p>
        </div>
      );
    }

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

  private getStepFooterStatus(result: CodeExecutionResult | null): string {
    if (!result || result.running) return 'Running…';
    const hasDuration = typeof result.duration_ms === 'number' && Number.isFinite(result.duration_ms);
    const durationSuffix = hasDuration ? ` · ${result.duration_ms} ms` : '';
    if (result.exit_code === null) return `Timed out${durationSuffix}`;
    if (typeof result.exit_code === 'number') return `Exit code ${result.exit_code}${durationSuffix}`;
    return result.success ? `Completed${durationSuffix}` : `Failed${durationSuffix}`;
  }

  private renderStepVariant(
    language: string,
    safeLanguage: string,
    code: string,
    executionResult: CodeExecutionResult | null,
    isRunning: boolean,
    isFailed: boolean,
    isDenied: boolean,
  ) {
    const stdout = sanitizeTerminalOutput(executionResult?.stdout ?? '');
    const stderr = sanitizeTerminalOutput(executionResult?.stderr ?? '');
    const error = sanitizeTerminalOutput(executionResult?.error ?? '');
    const hasOutput = Boolean(stdout || stderr || error || executionResult?.denied);

    return (
      <div
        class={{
          'code-step': true,
          'is-running': isRunning,
          'is-failed': isFailed,
          'is-denied': isDenied,
        }}
      >
        <div class="code-step-code-wrap">
          <div class="code-step-actions">
            <localmind-code-download code={encodeURIComponent(code)} extension={safeLanguage || 'txt'}></localmind-code-download>
            <sl-copy-button value={code}></sl-copy-button>
          </div>
          <pre class="code-step-pre">
            <code class={safeLanguage ? `hljs ${safeLanguage}` : 'hljs'} innerHTML={this.highlightCode(code, safeLanguage || language)}></code>
          </pre>
        </div>
        <div class="code-step-divider"></div>
        {executionResult?.denied ? (
          <div class="code-step-output">
            <p class="execution-denied-note">{sanitizeTerminalOutput(executionResult.error || 'Code execution was denied by the user.')}</p>
          </div>
        ) : (
          <div class="code-step-output">
            {hasOutput && (
              <div class="code-step-streams">
                {stdout && <pre class="code-step-out-pre">{stdout}</pre>}
                {stderr && <pre class="code-step-out-pre is-stderr">{stderr}</pre>}
                {error && <p class="execution-error">{error}</p>}
              </div>
            )}
            <div class="code-step-footer">
              {isRunning && <sl-spinner></sl-spinner>}
              <span>{this.getStepFooterStatus(executionResult)}</span>
            </div>
          </div>
        )}
      </div>
    );
  }

  render() {
    if (!this.call) return null;

    const executionResult = this.result ?? parseCodeExecutionResult(this.executionMessage);
    const language = String(this.call.function.arguments.language || 'code');
    const safeLanguage = /^[a-z0-9_+-]+$/i.test(language.trim()) ? language.trim().toLowerCase() : '';
    const code = String(this.call.function.arguments.code || '');
    const mountedFiles = Array.isArray(this.call.function.arguments.files)
      ? this.call.function.arguments.files.map((item: unknown) => String(item || '')).filter(Boolean)
      : [];
    const awaitingApproval = Boolean(this.pendingApproval && !executionResult && !this.localDecision);
    const isDenied = Boolean(executionResult?.denied || (!executionResult && this.localDecision === 'denied'));
    const isRunning = !awaitingApproval && !isDenied && (!executionResult || Boolean(executionResult.running));
    const isFailed = Boolean(!isDenied && executionResult && !executionResult.running && !executionResult.success);

    if (this.variant === 'step') {
      return this.renderStepVariant(language, safeLanguage, code, executionResult, isRunning, isFailed, isDenied);
    }

    return (
      <sl-details
        open={this.isOpen}
        class={{
          'code-execution': true,
          'code-execution-running': isRunning,
          'code-execution-failed': isFailed,
          'code-execution-pending': awaitingApproval,
          'code-execution-denied': isDenied,
        }}
      >
        <span slot="summary" class="code-execution-summary">
          <span class="code-execution-title">
            <sl-icon
              name={awaitingApproval ? 'shield-lock' : isDenied ? 'slash-circle' : isFailed ? 'exclamation-triangle' : 'terminal'}
              aria-hidden="true"
            ></sl-icon>
            <span>Run {this.formatCodeLanguage(language)}</span>
          </span>
          <span
            class={{
              'code-execution-badge': true,
              'is-running': isRunning,
              'is-failed': isFailed,
              'is-pending': awaitingApproval,
              'is-denied': isDenied,
              'is-success': !isRunning && !isFailed && !awaitingApproval && !isDenied,
            }}
          >
            {isRunning && <sl-spinner></sl-spinner>}
            <span>{this.getExecutionSummaryStatus(executionResult, awaitingApproval)}</span>
          </span>
        </span>
        <section class="execution-section">
          <div class="execution-section-header">
            <span class="execution-section-label">{language}</span>
            <div class="execution-section-actions">
              <localmind-code-download code={encodeURIComponent(code)} extension={safeLanguage || 'txt'}></localmind-code-download>
              <sl-copy-button value={code}></sl-copy-button>
            </div>
          </div>
          <pre class="execution-pre">
            <code class={safeLanguage ? `hljs ${safeLanguage}` : 'hljs'} innerHTML={this.highlightCode(code, safeLanguage || language)}></code>
          </pre>
        </section>
        {awaitingApproval ? this.renderApprovalPanel(language, code, mountedFiles) : this.renderExecutionOutput(executionResult)}
      </sl-details>
    );
  }
}
