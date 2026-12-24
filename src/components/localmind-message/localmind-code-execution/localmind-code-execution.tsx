import { Component, Element, h, Prop, State } from '@stencil/core';
import hljs from 'highlight.js';
import { Message, ToolCall } from '../../../types/interfaces';
import { sanitizeTerminalOutput } from '../../../utils/ansi';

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

  @State() isOpen = true;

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

  private getExecutionSummaryStatus(result: CodeExecutionResult | null): string {
    if (!result || result.running) return 'Running...';
    const hasDuration = typeof result.duration_ms === 'number' && Number.isFinite(result.duration_ms);
    const durationSuffix = hasDuration ? ` · ${result.duration_ms} ms` : '';
    if (result.success) return `Completed${durationSuffix}`;
    if (result.exit_code === null) return `Timed out${durationSuffix}`;
    if (typeof result.exit_code !== 'number') return `Failed${durationSuffix}`;
    return `Failed (exit ${result.exit_code})${durationSuffix}`;
  }

  private renderExecutionOutput(result: CodeExecutionResult | null) {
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

  render() {
    if (!this.call) return null;

    const executionResult = this.result ?? parseCodeExecutionResult(this.executionMessage);
    const language = String(this.call.function.arguments.language || 'code');
    const code = String(this.call.function.arguments.code || '');
    const isRunning = !executionResult || Boolean(executionResult.running);
    const isFailed = Boolean(executionResult && !executionResult.running && !executionResult.success);

    return (
      <sl-details
        open={this.isOpen}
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
}
