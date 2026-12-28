import { MapAttachment, Message, MessageAttachment, MessagePart, ToolCall } from '../types/interfaces';
import { formatWorkDuration } from './duration-format';
import { getMessageAttachments, getMessageParts } from './message-parts';
import { getPendingApprovalCalls, getToolCallResolutionMessage } from './tool-approval';

export type ToolStepState = 'running' | 'done' | 'failed' | 'denied' | 'awaiting-approval';

export type WorkStep =
  | { kind: 'thinking'; key: string; content: string; durationMs?: number; live: boolean }
  | { kind: 'text'; key: string; content: string }
  | {
      kind: 'tool';
      key: string;
      call: ToolCall;
      assistantMessage: Message;
      callIndex: number;
      resultMessage?: Message;
      state: ToolStepState;
      timedOut?: boolean;
    };

export interface InteractiveCallItem {
  call: ToolCall;
  assistantMessage: Message;
  callIndex: number;
  pendingApproval: boolean;
  reason?: string;
}

export interface WorkflowView {
  steps: WorkStep[];
  answerParts: MessagePart[];
  legacyMapAttachments: MapAttachment[];
  answerText: string;
  interactiveCalls: InteractiveCallItem[];
  hasToolOrTextSteps: boolean;
  thinkingDurationMs?: number;
  lastRound?: Message;
}

export type LiveActivity =
  | { kind: 'thinking' }
  | { kind: 'tool'; call: ToolCall; key: string; progress?: unknown }
  | { kind: 'writing' };

interface IndexedPart {
  msg: Message;
  part: MessagePart;
  partIndex: number;
  callIndex?: number;
}

function parseToolPayload(message?: Message): Record<string, unknown> | null {
  if (!message || message.role !== 'tool') return null;
  try {
    const parsed: unknown = JSON.parse(message.content);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function collectIndexedParts(
  workflowMessages: Message[],
  history: Message[] = workflowMessages,
): {
  entries: IndexedPart[];
  lastToolCallPos: number;
  lastRound?: Message;
} {
  const assistantMessages = workflowMessages.filter(msg => msg.role === 'assistant');
  const lastRound = assistantMessages[assistantMessages.length - 1];
  const entries: IndexedPart[] = [];
  let lastToolCallPos = -1;

  for (const msg of assistantMessages) {
    const parts = getMessageParts(msg);
    let fallbackCallIndex = 0;

    parts.forEach((part, partIndex) => {
      if (part.type === 'tool_call') {
        const matchedIndex = msg.tool_calls?.indexOf(part.call);
        const callIndex = matchedIndex !== undefined && matchedIndex >= 0 ? matchedIndex : fallbackCallIndex;
        fallbackCallIndex++;

        const isUnansweredAskUser =
          part.call.function.name === 'ask_user' &&
          !getToolCallResolutionMessage(history, msg, callIndex);
        if (!isUnansweredAskUser) {
          lastToolCallPos = entries.length;
        }
        entries.push({ msg, part, partIndex, callIndex });
        return;
      }

      entries.push({ msg, part, partIndex });
    });
  }

  return { entries, lastToolCallPos, lastRound };
}

function deriveToolStepState(
  call: ToolCall,
  resultMessage: Message | undefined,
  isLive: boolean,
): { state: ToolStepState; timedOut?: boolean } {
  if (!resultMessage) {
    return { state: isLive ? 'running' : 'done' };
  }

  const parsed = parseToolPayload(resultMessage);
  if (parsed?.running === true) {
    return { state: isLive ? 'running' : 'done' };
  }
  if (parsed?.denied === true) {
    return { state: 'denied' };
  }
  if (parsed?.error || parsed?.success === false || parsed?.status === 'error') {
    const timedOut = call.function.name === 'execute_code' && parsed.exit_code === null;
    return { state: 'failed', ...(timedOut ? { timedOut: true } : {}) };
  }
  return { state: 'done' };
}

function joinAnswerText(items: Array<{ msgId: string; content: string }>): string {
  if (items.length === 0) return '';
  const groupedByMessage: string[] = [];
  let prevMsgId: string | undefined;

  for (const item of items) {
    if (groupedByMessage.length === 0) {
      groupedByMessage.push(item.content.replace(/^\r?\n+/, ''));
    } else if (prevMsgId === item.msgId) {
      groupedByMessage[groupedByMessage.length - 1] += item.content;
    } else {
      groupedByMessage.push(item.content);
    }
    prevMsgId = item.msgId;
  }

  return groupedByMessage.join('\n\n');
}

export function getWorkflowAnswerText(workflowMessages: Message[]): string {
  const { entries, lastToolCallPos } = collectIndexedParts(workflowMessages);
  const answerTextItems: Array<{ msgId: string; content: string }> = [];

  entries.forEach((entry, position) => {
    if (entry.part.type === 'text' && position > lastToolCallPos) {
      answerTextItems.push({ msgId: entry.msg.id, content: entry.part.content });
    }
  });

  return joinAnswerText(answerTextItems);
}

export function buildWorkflowView(
  workflowMessages: Message[],
  history: Message[],
  options: { isLive: boolean; projectSourcesCount: number },
): WorkflowView {
  const { entries, lastToolCallPos, lastRound } = collectIndexedParts(workflowMessages, history);
  const pendingApprovals = getPendingApprovalCalls(history, options.projectSourcesCount);
  const pendingLookup = new Map<string, { reason?: string }>();
  for (const item of pendingApprovals) {
    pendingLookup.set(`${item.assistantMessage.id}:${item.callIndex}`, { reason: item.reason });
  }

  const steps: WorkStep[] = [];
  const answerParts: MessagePart[] = [];
  const legacyMapAttachments: MapAttachment[] = [];
  const answerTextItems: Array<{ msgId: string; content: string }> = [];
  const interactiveCalls: InteractiveCallItem[] = [];

  const lastRoundParts = lastRound ? getMessageParts(lastRound) : [];
  const lastRoundLastPartIndex = lastRoundParts.length - 1;
  const blockedAssistantIds = new Set<string>();

  entries.forEach((entry, position) => {
    const key = `${entry.msg.id}:${entry.partIndex}`;
    const part = entry.part;

    if (part.type === 'thinking') {
      const isLastPartOfLastRound = Boolean(
        lastRound && entry.msg.id === lastRound.id && entry.partIndex === lastRoundLastPartIndex,
      );
      steps.push({
        kind: 'thinking',
        key,
        content: part.content,
        durationMs: part.durationMs,
        live: options.isLive && isLastPartOfLastRound,
      });
      return;
    }

    if (part.type === 'text') {
      if (position > lastToolCallPos) {
        answerParts.push(part);
        answerTextItems.push({ msgId: entry.msg.id, content: part.content });
      } else if (part.content.trim().length > 0) {
        steps.push({
          kind: 'text',
          key,
          content: part.content,
        });
      }
      return;
    }

    if (part.type === 'map') {
      legacyMapAttachments.push({ type: 'map', mapData: part.mapData });
      return;
    }

    if (part.type === 'tool_call') {
      const callIndex = entry.callIndex ?? 0;
      const approvalKey = `${entry.msg.id}:${callIndex}`;
      const pendingMatch = pendingLookup.get(approvalKey);
      const resultMessage = getToolCallResolutionMessage(history, entry.msg, callIndex);

      if (blockedAssistantIds.has(entry.msg.id) && !resultMessage) {
        return;
      }

      if (part.call.function.name === 'ask_user') {
        if (!resultMessage) {
          blockedAssistantIds.add(entry.msg.id);
          if (!options.isLive) {
            interactiveCalls.push({
              call: part.call,
              assistantMessage: entry.msg,
              callIndex,
              pendingApproval: false,
            });
          }
          return;
        }
        const { state } = deriveToolStepState(part.call, resultMessage, options.isLive);
        steps.push({
          kind: 'tool',
          key,
          call: part.call,
          assistantMessage: entry.msg,
          callIndex,
          resultMessage,
          state,
        });
        return;
      }

      if (pendingMatch) {
        blockedAssistantIds.add(entry.msg.id);
        if (!options.isLive) {
          interactiveCalls.push({
            call: part.call,
            assistantMessage: entry.msg,
            callIndex,
            pendingApproval: true,
            reason: pendingMatch.reason,
          });
        }
        return;
      }

      const { state, timedOut } = deriveToolStepState(part.call, resultMessage, options.isLive);
      if (options.isLive && state === 'running') {
        blockedAssistantIds.add(entry.msg.id);
      }
      steps.push({
        kind: 'tool',
        key,
        call: part.call,
        assistantMessage: entry.msg,
        callIndex,
        resultMessage,
        state,
        ...(timedOut ? { timedOut: true } : {}),
      });
    }
  });

  const hasToolOrTextSteps = steps.some(step => step.kind === 'tool' || step.kind === 'text');
  const thinkingSteps = steps.filter((step): step is Extract<WorkStep, { kind: 'thinking' }> => step.kind === 'thinking');
  const thinkingDurationMs =
    thinkingSteps.length > 0 && thinkingSteps.every(step => typeof step.durationMs === 'number' && Number.isFinite(step.durationMs))
      ? thinkingSteps.reduce((sum, step) => sum + step.durationMs!, 0)
      : undefined;

  return {
    steps,
    answerParts,
    legacyMapAttachments,
    answerText: joinAnswerText(answerTextItems),
    interactiveCalls,
    hasToolOrTextSteps,
    ...(thinkingDurationMs !== undefined ? { thinkingDurationMs } : {}),
    lastRound,
  };
}

export function getWorkflowGeneratedCards(
  displayMessage: Message,
  workflowMessages: Message[],
  view: WorkflowView,
): MessageAttachment[] {
  const cards: MessageAttachment[] = [];
  const seenAttachments = new Set<MessageAttachment>();
  const seenMapData = new Set<MapAttachment['mapData']>();
  let mergedSearchCardIndex = -1;

  const pushAttachment = (attachment: MessageAttachment) => {
    if (seenAttachments.has(attachment)) return;
    if (attachment.type === 'map') {
      if (seenMapData.has(attachment.mapData)) return;
      seenMapData.add(attachment.mapData);
    }
    if (attachment.type === 'model-3d-search') {
      seenAttachments.add(attachment);
      if (mergedSearchCardIndex === -1) {
        mergedSearchCardIndex = cards.length;
        cards.push(attachment);
        return;
      }
      const existing = cards[mergedSearchCardIndex];
      if (existing.type === 'model-3d-search') {
        const seenUrls = new Set<string>();
        const combinedResults = [];
        for (const item of [...existing.results, ...attachment.results]) {
          const norm = typeof item.pageUrl === 'string' ? item.pageUrl.replace(/\/+$/, '').toLowerCase() : '';
          if (norm && seenUrls.has(norm)) continue;
          if (norm) seenUrls.add(norm);
          combinedResults.push(item);
        }
        combinedResults.sort((a, b) => {
          const da = typeof a.downloads === 'number' ? a.downloads : -1;
          const db = typeof b.downloads === 'number' ? b.downloads : -1;
          return db - da;
        });

        const sourcesUsed: string[] = [];
        for (const item of combinedResults) {
          if (item.source && !sourcesUsed.includes(item.source)) {
            sourcesUsed.push(item.source);
          }
        }

        const queries = existing.query
          .split(' · ')
          .map(q => q.trim())
          .filter(Boolean);
        const nextQuery = attachment.query.trim();
        if (nextQuery && !queries.some(q => q.toLowerCase() === nextQuery.toLowerCase())) {
          queries.push(nextQuery);
        }

        const warnings: string[] = [];
        for (const w of [...(existing.warnings || []), ...(attachment.warnings || [])]) {
          if (w && !warnings.includes(w)) warnings.push(w);
        }

        cards[mergedSearchCardIndex] = {
          type: 'model-3d-search',
          query: queries.join(' · '),
          sourcesUsed,
          results: combinedResults,
          ...(warnings.length > 0 ? { warnings } : {}),
        };
      }
      return;
    }
    seenAttachments.add(attachment);
    cards.push(attachment);
  };

  for (const attachment of getMessageAttachments(displayMessage)) {
    pushAttachment(attachment);
  }

  for (const msg of workflowMessages) {
    if (msg.role !== 'assistant') continue;
    for (const attachment of getMessageAttachments(msg)) {
      pushAttachment(attachment);
    }
  }

  for (const legacyMap of view.legacyMapAttachments) {
    pushAttachment(legacyMap);
  }

  return cards;
}

export function getLiveActivity(view: WorkflowView, lastRound: Message | undefined): LiveActivity {
  if (!lastRound) {
    return { kind: 'thinking' };
  }

  const parts = getMessageParts(lastRound);
  if (parts.length === 0) {
    return { kind: 'thinking' };
  }

  const lastPart = parts[parts.length - 1];
  if (lastPart.type === 'thinking') {
    return { kind: 'thinking' };
  }
  if (lastPart.type === 'text' || lastPart.type === 'map') {
    return { kind: 'writing' };
  }

  const runningStep = view.steps.find(
    (step): step is Extract<WorkStep, { kind: 'tool' }> =>
      step.kind === 'tool' && step.assistantMessage.id === lastRound.id && step.state === 'running',
  );
  if (runningStep) {
    return {
      kind: 'tool',
      call: runningStep.call,
      key: `tool:${runningStep.key}`,
      progress: parseToolPayload(runningStep.resultMessage) ?? undefined,
    };
  }

  return { kind: 'thinking' };
}

export function getWorkDoneLabel(view: WorkflowView, displayMessage: Message): string {
  if (view.steps.length === 0) return '';

  if (view.interactiveCalls.some(item => item.pendingApproval)) {
    return 'Waiting for approval';
  }
  if (view.interactiveCalls.some(item => item.call.function.name === 'ask_user')) {
    return 'Waiting for your answer';
  }

  const workflowDurationMs =
    typeof displayMessage.workDurationMs === 'number' && Number.isFinite(displayMessage.workDurationMs)
      ? displayMessage.workDurationMs
      : undefined;

  if (view.hasToolOrTextSteps) {
    return workflowDurationMs !== undefined ? `Worked for ${formatWorkDuration(workflowDurationMs)}` : 'Worked';
  }

  const thinkingMs = view.thinkingDurationMs ?? workflowDurationMs;
  return thinkingMs !== undefined ? `Thought for ${formatWorkDuration(thinkingMs)}` : 'Thought';
}
