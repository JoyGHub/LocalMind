import { Component, h, Prop, State } from '@stencil/core';
import { MarkdownService } from '../../../services/markdown.service';
import { CodeExecutionSandboxMode, Message } from '../../../types/interfaces';
import { collectConversationFiles } from '../../../utils/conversation-files';
import { collectConversationImages } from '../../../utils/conversation-images';
import { formatWorkDuration } from '../../../utils/duration-format';
import { evaluateToolApprovalRequirement, hasUntrustedContext, isGatedApprovalTool } from '../../../utils/tool-approval';
import { getToolLiveLabel, getToolStatus, StatusPart } from '../../../utils/tool-status';
import { WorkStep } from '../../../utils/workflow-view';

let summaryIdCounter = 0;

function parseToolProgress(message?: Message): unknown {
  if (!message || message.role !== 'tool') return undefined;
  try {
    return JSON.parse(message.content);
  } catch {
    return undefined;
  }
}

function parseSearch3dModelsCount(message?: Message): number | undefined {
  if (!message || message.role !== 'tool' || message.name !== 'search_3d_models') return undefined;
  try {
    const parsed: unknown = JSON.parse(message.content);
    if (parsed && typeof parsed === 'object') {
      const record = parsed as Record<string, unknown>;
      if (typeof record.totalResults === 'number' && Number.isFinite(record.totalResults) && record.totalResults > 0) {
        return record.totalResults;
      }
      if (Array.isArray(record.results) && record.results.length > 0) {
        return record.results.length;
      }
    }
  } catch {
    return undefined;
  }
  return undefined;
}

function parseAskUserAnswer(message?: Message): string | undefined {
  if (!message || message.role !== 'tool' || message.name !== 'ask_user') return undefined;
  try {
    const parsed: unknown = JSON.parse(message.content);
    if (parsed && typeof parsed === 'object' && 'answer' in parsed && typeof (parsed as { answer?: unknown }).answer === 'string') {
      const answer = (parsed as { answer: string }).answer.trim();
      return answer || undefined;
    }
  } catch {
    const fallback = message.content.trim();
    return fallback || undefined;
  }
  return undefined;
}

function extractToolErrorMessage(message?: Message): string | undefined {
  if (!message || message.role !== 'tool' || typeof message.content !== 'string') return undefined;
  const trimmed = message.content.trim();
  if (!trimmed) return undefined;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (typeof parsed === 'string' && parsed.trim()) {
      return parsed.trim();
    }
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const record = parsed as Record<string, unknown>;
      for (const key of ['error', 'message', 'detail', 'reason', 'stderr']) {
        const val = record[key];
        if (typeof val === 'string' && val.trim()) {
          return val.trim();
        }
      }
      if (record.error && typeof record.error === 'object' && !Array.isArray(record.error)) {
        const nested = record.error as Record<string, unknown>;
        if (typeof nested.message === 'string' && nested.message.trim()) {
          return nested.message.trim();
        }
      }
    }
  } catch {
    return trimmed;
  }
  return undefined;
}

function renderParts(parts: StatusPart[]) {
  return parts.map(part => (part.emphasis ? <strong>{part.text}</strong> : part.text));
}

@Component({
  tag: 'localmind-work-summary',
  styleUrl: 'localmind-work-summary.css',
  shadow: true,
})
export class LocalMindWorkSummary {
  @Prop() steps: WorkStep[] = [];
  @Prop() isLive: boolean = false;
  @Prop() liveLabel: StatusPart[] = [];
  @Prop() liveLabelKey: string = 'thinking';
  @Prop() doneLabel: string = '';
  @Prop() history: Message[] = [];
  @Prop() projectSourcesCount: number = 0;
  @Prop() codeExecutionSandboxMode: CodeExecutionSandboxMode = 'wasm';
  @Prop() visible: boolean = true;

  @State() expanded: boolean = false;
  @State() expandedSteps: Set<string> = new Set();

  private readonly stepsId = `work-steps-${++summaryIdCounter}`;

  private toggleExpanded = () => {
    if (this.steps.length === 0) return;
    this.expanded = !this.expanded;
  };

  private toggleStep = (key: string) => {
    const next = new Set(this.expandedSteps);
    if (next.has(key)) {
      next.delete(key);
    } else {
      next.add(key);
    }
    this.expandedSteps = next;
  };

  private getHistoryBeforeAssistant(assistantMessage: Message): Message[] {
    const index = this.history.findIndex(msg => msg.id === assistantMessage.id);
    return index >= 0 ? this.history.slice(0, index) : this.history;
  }

  private getHistoryBeforeStep(step: Extract<WorkStep, { kind: 'tool' }>): Message[] {
    if (step.resultMessage) {
      const resultIndex = this.history.findIndex(msg => msg.id === step.resultMessage!.id);
      if (resultIndex >= 0) {
        return this.history.slice(0, resultIndex);
      }
    }
    return this.getHistoryBeforeAssistant(step.assistantMessage);
  }

  private renderThinkingStep(step: Extract<WorkStep, { kind: 'thinking' }>) {
    const isStepOpen = this.expandedSteps.has(step.key);
    const labelText = step.live
      ? 'Thinking…'
      : typeof step.durationMs === 'number' && Number.isFinite(step.durationMs)
        ? `Thought for ${formatWorkDuration(step.durationMs)}`
        : 'Thought';

    return (
      <div key={step.key} class="step">
        <button
          type="button"
          class="step-row"
          tabIndex={this.expanded ? 0 : -1}
          aria-expanded={String(isStepOpen)}
          aria-controls={`${this.stepsId}-${step.key}`}
          onClick={() => this.toggleStep(step.key)}
        >
          <span class={{ 'step-label': true, 'is-shimmer': step.live }}>{labelText}</span>
          <sl-icon name="chevron-right" class="chevron" aria-hidden="true"></sl-icon>
        </button>
        <div class="detail-collapse" data-open={String(isStepOpen)} aria-hidden={isStepOpen ? undefined : 'true'}>
          <div class="detail-inner" id={`${this.stepsId}-${step.key}`}>
            <div class="step-detail">
              <div class="thinking-detail" innerHTML={MarkdownService.render(step.content, { plainCodeBlocks: true })}></div>
            </div>
          </div>
        </div>
      </div>
    );
  }

  private renderTextStep(step: Extract<WorkStep, { kind: 'text' }>) {
    const isStepOpen = this.expandedSteps.has(step.key);
    return (
      <div key={step.key} class="step">
        <button
          type="button"
          class={{ 'step-text-row': true, 'is-expanded': isStepOpen }}
          tabIndex={this.expanded ? 0 : -1}
          aria-expanded={String(isStepOpen)}
          onClick={() => this.toggleStep(step.key)}
        >
          <div class="step-text" innerHTML={MarkdownService.render(step.content, { plainCodeBlocks: true })}></div>
        </button>
      </div>
    );
  }

  private getHistoryForToolLabel(step: Extract<WorkStep, { kind: 'tool' }>): Message[] {
    const base = this.getHistoryBeforeStep(step);
    return base.filter(msg => msg.id !== step.assistantMessage.id);
  }

  private renderToolStep(
    step: Extract<WorkStep, { kind: 'tool' }>,
  ) {
    const toolName = step.call.function.name;
    const isStepOpen = this.expandedSteps.has(step.key);
    const isRunning = step.state === 'running';
    const parsedResult = parseToolProgress(step.resultMessage);
    const labelHistory = this.getHistoryForToolLabel(step);
    const statusContext = {
      files: labelHistory.length > 0 ? collectConversationFiles(labelHistory).entries : [],
      images: labelHistory.length > 0 ? collectConversationImages(labelHistory).entries : [],
      resultMessage: step.resultMessage,
    };
    const labelParts = isRunning
      ? getToolLiveLabel(step.call, parsedResult, statusContext)
      : getToolStatus(step.call, 'past', statusContext).parts;

    const askUserAnswer = toolName === 'ask_user' ? parseAskUserAnswer(step.resultMessage) : undefined;
    const search3dCount = toolName === 'search_3d_models' ? parseSearch3dModelsCount(step.resultMessage) : undefined;
    const suffix =
      !isRunning && step.state === 'failed'
        ? { text: step.timedOut ? ' · timed out' : ' · failed', className: 'failed' }
        : !isRunning && step.state === 'denied'
          ? { text: ' · denied', className: 'denied' }
          : !isRunning && askUserAnswer
            ? { text: ` · ${askUserAnswer}`, className: 'answered' }
            : !isRunning && search3dCount !== undefined
              ? {
                  text: ` · showing ${search3dCount} ${search3dCount === 1 ? 'model' : 'models'}`,
                  className: 'muted',
                }
              : null;

    let detailContent: unknown = null;
    if (toolName === 'inspect_file') {
      const hasInspectDetails = Boolean(
        step.resultMessage &&
          parsedResult &&
          typeof parsedResult === 'object' &&
          (parsedResult as Record<string, unknown>).running !== true,
      );
      if (hasInspectDetails) {
        detailContent = <localmind-file-inspection resultMessage={step.resultMessage}></localmind-file-inspection>;
      }
    } else if (toolName === 'get_system_info') {
      const hasSystemInfoDetails = Boolean(
        step.resultMessage &&
          parsedResult &&
          typeof parsedResult === 'object' &&
          (parsedResult as Record<string, unknown>).running !== true,
      );
      if (hasSystemInfoDetails) {
        detailContent = <localmind-system-info resultMessage={step.resultMessage}></localmind-system-info>;
      }
    } else if (toolName === 'execute_code') {
      detailContent = (
        <localmind-code-execution
          variant="step"
          call={step.call}
          executionMessage={step.resultMessage}
          assistantMessage={step.assistantMessage}
          callIndex={step.callIndex}
          sandboxMode={this.codeExecutionSandboxMode}
        ></localmind-code-execution>
      );
    } else if (toolName === 'install_code_module') {
      const historyBefore = this.getHistoryBeforeStep(step);
      const untrusted = hasUntrustedContext(historyBefore, this.projectSourcesCount);
      detailContent = (
        <localmind-package-install-approval
          call={step.call}
          resultMessage={step.resultMessage}
          assistantMessage={step.assistantMessage}
          callIndex={step.callIndex}
          pendingApproval={false}
          untrustedReasons={untrusted.reasons}
        ></localmind-package-install-approval>
      );
    } else if (isGatedApprovalTool(toolName)) {
      const historyBefore = this.getHistoryBeforeStep(step);
      const approvalCheck = evaluateToolApprovalRequirement(step.call, historyBefore, this.projectSourcesCount);
      if (approvalCheck.required || step.state === 'denied') {
        const untrusted = hasUntrustedContext(historyBefore, this.projectSourcesCount);
        detailContent = (
          <localmind-tool-approval-card
            call={step.call}
            resultMessage={step.resultMessage}
            assistantMessage={step.assistantMessage}
            callIndex={step.callIndex}
            pendingApproval={false}
            reason={approvalCheck.reason}
            untrustedReasons={untrusted.reasons}
            history={labelHistory}
          ></localmind-tool-approval-card>
        );
      }
    }

    if (!detailContent && !isRunning && step.state === 'failed') {
      const errorText =
        extractToolErrorMessage(step.resultMessage) ||
        (step.timedOut ? 'This tool call timed out.' : 'This tool call failed without returning an error message.');
      detailContent = (
        <div class="tool-error-card" role="status">
          <p class="tool-error-message">{errorText}</p>
        </div>
      );
    }

    if (!detailContent) {
      return (
        <div key={step.key} class="step">
          <div class="step-row static">
            <span class={{ 'step-label': true, 'is-shimmer': isRunning }}>{renderParts(labelParts)}</span>
            {suffix && <span class={`step-suffix ${suffix.className}`}>{suffix.text}</span>}
          </div>
        </div>
      );
    }

    return (
      <div key={step.key} class="step">
        <button
          type="button"
          class="step-row"
          tabIndex={this.expanded ? 0 : -1}
          aria-expanded={String(isStepOpen)}
          aria-controls={`${this.stepsId}-${step.key}`}
          onClick={() => this.toggleStep(step.key)}
        >
          <span class={{ 'step-label': true, 'is-shimmer': isRunning }}>{renderParts(labelParts)}</span>
          {suffix && <span class={`step-suffix ${suffix.className}`}>{suffix.text}</span>}
          <sl-icon name="chevron-right" class="chevron" aria-hidden="true"></sl-icon>
        </button>
        <div class="detail-collapse" data-open={String(isStepOpen)} aria-hidden={isStepOpen ? undefined : 'true'}>
          <div class="detail-inner" id={`${this.stepsId}-${step.key}`}>
            <div class="step-detail">{detailContent}</div>
          </div>
        </div>
      </div>
    );
  }

  render() {
    const hasSteps = this.steps.length > 0;
    const singleThinkingStep = this.steps.length === 1 && this.steps[0].kind === 'thinking' ? this.steps[0] : null;
    const statusLabel: StatusPart[] = this.isLive ? this.liveLabel : [{ text: this.doneLabel }];
    const statusKey = this.isLive ? this.liveLabelKey : this.doneLabel ? `done:${this.doneLabel}` : 'done';
    const isExpanded = hasSteps && this.expanded;

    return (
      <div class="header-collapse" data-open={String(this.visible)}>
        <div class="header-inner">
          <link rel="stylesheet" href="/assets/katex/katex.min.css" />
          <div class="work-summary">
            <button
              type="button"
              class={{ 'work-header': true, 'static': !hasSteps }}
              tabIndex={this.visible ? 0 : -1}
              aria-expanded={hasSteps ? String(isExpanded) : undefined}
              aria-controls={hasSteps ? this.stepsId : undefined}
              onClick={this.toggleExpanded}
            >
              <localmind-agent-status label={statusLabel} labelKey={statusKey} shimmer={this.isLive}></localmind-agent-status>
              {hasSteps && <sl-icon name="chevron-right" class="chevron" aria-hidden="true"></sl-icon>}
            </button>
            <div class="steps-collapse" data-open={String(isExpanded)} aria-hidden={isExpanded ? undefined : 'true'}>
              <div class={{ 'steps-inner': true, 'is-single-thinking': Boolean(singleThinkingStep) }} id={this.stepsId}>
                {singleThinkingStep ? (
                  <div class="step-detail">
                    <div class="thinking-detail" innerHTML={MarkdownService.render(singleThinkingStep.content, { plainCodeBlocks: true })}></div>
                  </div>
                ) : (
                  this.steps.map(step => {
                    if (step.kind === 'thinking') return this.renderThinkingStep(step);
                    if (step.kind === 'text') return this.renderTextStep(step);
                    return this.renderToolStep(step);
                  })
                )}
              </div>
            </div>
          </div>
        </div>
      </div>
    );
  }
}
