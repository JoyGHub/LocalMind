import { Component, h, Prop, State } from '@stencil/core';
import { MarkdownService } from '../../../services/markdown.service';
import { CodeExecutionSandboxMode, Message } from '../../../types/interfaces';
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
              <div class="thinking-detail" innerHTML={MarkdownService.render(step.content)}></div>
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
          <div class="step-text" innerHTML={MarkdownService.render(step.content)}></div>
        </button>
      </div>
    );
  }

  private renderToolStep(step: Extract<WorkStep, { kind: 'tool' }>) {
    const toolName = step.call.function.name;
    const isStepOpen = this.expandedSteps.has(step.key);
    const isRunning = step.state === 'running';
    const labelParts = isRunning
      ? getToolLiveLabel(step.call, parseToolProgress(step.resultMessage))
      : getToolStatus(step.call, 'past').parts;

    const suffix =
      !isRunning && step.state === 'failed'
        ? { text: step.timedOut ? ' · timed out' : ' · failed', className: 'failed' }
        : !isRunning && step.state === 'denied'
          ? { text: ' · denied', className: 'denied' }
          : null;

    let detailContent: unknown = null;
    if (toolName === 'execute_code') {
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
      const historyBefore = this.getHistoryBeforeAssistant(step.assistantMessage);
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
      const historyBefore = this.getHistoryBeforeAssistant(step.assistantMessage);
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
          ></localmind-tool-approval-card>
        );
      }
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
    const statusKey = this.isLive ? this.liveLabelKey : 'done';
    const isExpanded = hasSteps && this.expanded;

    return (
      <div class="header-collapse" data-open={String(this.visible)}>
        <div class="header-inner">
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
                    <div class="thinking-detail" innerHTML={MarkdownService.render(singleThinkingStep.content)}></div>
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
