import type { Message, OllamaModel, OllamaModelInfoResponse, ProjectSource } from '../types/interfaces';
import { INLINE_TEXT_MAX_BYTES } from '../constants/constants';
import { hasFileAnalysisTools } from './conversation-files';
import {
  COMPACTION_SUMMARY_FRAMING_TOKENS,
  getActiveCompactionMessage,
  getNonCompactionMessages,
  getPostCompactionMessages,
} from './compaction';

export type ContextSeverity = 'normal' | 'warning' | 'high' | 'danger';

export interface ContextUsageSummary {
  usedTokens: number;
  limitTokens: number;
  configuredLimit: number;
  modelMaxContext?: number;
  isCappedByModel: boolean;
  remainingTokens: number;
  overflowTokens: number;
  percent: number;
  clampedPercent: number;
  draftPercent: number;
  isEstimated: boolean;
  isEmpty: boolean;
  sourceLabel: string;
  isTruncatedRisk: boolean;
  severity: ContextSeverity;
  draftEstimateTokens: number;
  baselineEstimateTokens: number;
  chatEstimateTokens: number;
  projectSourcesEstimateTokens: number;
  isCompacted: boolean;
  compactedMessageCount: number;
  compactionSummaryTokens: number;
}

export interface ContextUsageInput {
  messages: Message[];
  selectedModel?: OllamaModel | null;
  contextWindow?: number | null;
  draftText?: string;
  attachedFiles?: File[];
  projectSources?: ProjectSource[];
  customInstructions?: string[];
  systemPromptText?: string;
  toolSchemas?: unknown[];
  enabledToolCount?: number;
  hasFileTools?: boolean;
}

const DEFAULT_CONTEXT_WINDOW = 32768;
const TOKENS_PER_IMAGE_ESTIMATE = 512;
const TOKENS_PER_STAGED_FILE_CATALOG_ESTIMATE = 40;
const TOKENS_PER_TOOL_SCHEMA_ESTIMATE = 165;

export interface ParsedModelParameters {
  num_ctx?: number;
  temperature?: number;
  top_p?: number;
  top_k?: number;
  num_predict?: number;
}

/**
 * Extracts `<arch>.context_length` from Ollama's `/api/show` `modelinfo` (or `model_info`)
 * without falling back to `num_ctx` in `parameters`.
 */
export function extractModelInfoMaxContext(info: OllamaModelInfoResponse | null | undefined): number | undefined {
  if (!info || typeof info !== 'object') return undefined;

  const modelInfo = info.modelinfo ?? (info as Record<string, unknown>).model_info;
  if (modelInfo && typeof modelInfo === 'object') {
    for (const [key, value] of Object.entries(modelInfo as Record<string, unknown>)) {
      if (key.endsWith('.context_length') && typeof value === 'number' && Number.isFinite(value) && value > 0) {
        return Math.floor(value);
      }
    }
  }

  return undefined;
}

/**
 * Parses numeric generation parameter defaults from Ollama's `/api/show` `parameters` string.
 */
export function parseModelParameters(parameters?: string | null): ParsedModelParameters {
  if (typeof parameters !== 'string' || !parameters.trim()) return {};
  const result: ParsedModelParameters = {};
  for (const rawLine of parameters.split(/\r?\n/)) {
    const match = rawLine.match(/^\s*([a-z0-9_]+)\s+([^\s]+)/i);
    if (!match) continue;
    const key = match[1].toLowerCase();
    const rawValue = match[2];
    if (!/^-?\d+(?:\.\d+)?$/.test(rawValue)) continue;
    const parsed = Number(rawValue);
    if (!Number.isFinite(parsed)) continue;

    switch (key) {
      case 'num_ctx':
        if (Number.isInteger(parsed) && parsed > 0) result.num_ctx = parsed;
        break;
      case 'temperature':
        if (parsed >= 0) result.temperature = parsed;
        break;
      case 'top_p':
        if (parsed >= 0) result.top_p = parsed;
        break;
      case 'top_k':
        if (Number.isInteger(parsed) && parsed >= 0) result.top_k = parsed;
        break;
      case 'num_predict':
        if (Number.isInteger(parsed) && (parsed === -1 || parsed >= 1)) result.num_predict = parsed;
        break;
    }
  }
  return result;
}

/**
 * Extracts a model's native context length from Ollama's `/api/show` response.
 * Prefers `<arch>.context_length` inside `modelinfo` (or `model_info`), falling back
 * to `num_ctx` in `parameters` when no architecture context length is reported.
 */
export function extractModelContextLength(info: OllamaModelInfoResponse | null | undefined): number | undefined {
  const maxContext = extractModelInfoMaxContext(info);
  if (maxContext !== undefined) return maxContext;

  if (info && typeof info === 'object' && typeof info.parameters === 'string' && info.parameters.trim().length > 0) {
    const match = info.parameters.match(/(?:^|\s)num_ctx\s+(\d+)/i);
    if (match) {
      const parsed = Number.parseInt(match[1], 10);
      if (Number.isFinite(parsed) && parsed > 0) {
        return parsed;
      }
    }
  }

  return undefined;
}

/**
 * Formats a token count into a compact human-readable label (e.g. `850`, `13.4k`, `32k`, `128k`).
 */
export function formatCompactTokens(tokens: number): string {
  const safe = Math.max(0, Math.round(Number.isFinite(tokens) ? tokens : 0));
  if (safe < 1000) return `${safe}`;
  if (safe < 1_000_000) {
    const k = safe / 1000;
    if (k >= 100 || Number.isInteger(k)) {
      return `${Math.round(k)}k`;
    }
    const rounded = Math.round(k * 10) / 10;
    return Number.isInteger(rounded) ? `${rounded}k` : `${rounded.toFixed(1)}k`;
  }
  const m = safe / 1_000_000;
  const rounded = Math.round(m * 10) / 10;
  return Number.isInteger(rounded) ? `${rounded}M` : `${rounded.toFixed(1)}M`;
}

export function estimateTextTokens(text: string | undefined | null): number {
  if (!text) return 0;
  return Math.ceil(text.length / 4);
}

export function estimateMessagesTokens(messages: Message[]): number {
  let total = 0;

  for (const msg of messages) {
    // Per-message role/framing overhead
    total += 4;
    if (msg.content) {
      total += estimateTextTokens(msg.content);
    }
    if (msg.hiddenContext) {
      total += estimateTextTokens(msg.hiddenContext);
    }
    if (msg.tool_calls && msg.tool_calls.length > 0) {
      try {
        total += estimateTextTokens(JSON.stringify(msg.tool_calls));
      } catch {
        // Ignore serialization issues
      }
    }
    if (msg.images && msg.images.length > 0) {
      total += msg.images.length * TOKENS_PER_IMAGE_ESTIMATE;
    }
  }

  return total;
}

export function estimateProjectSourcesTokens(projectSources?: ProjectSource[]): number {
  if (!projectSources || projectSources.length === 0) return 0;
  let chars = 120; // Wrapper framing for <project_sources>
  for (const source of projectSources) {
    chars += (source.title?.length ?? 0) + (source.content?.length ?? 0) + (source.url?.length ?? 0) + 40;
  }
  return Math.ceil(chars / 4);
}

export function estimateDraftTokens(
  draftText?: string,
  attachedFiles?: File[],
  hasVision: boolean = false,
  hasFileTools: boolean = false,
): number {
  let total = estimateTextTokens(draftText?.trim());

  if (attachedFiles && attachedFiles.length > 0) {
    for (const file of attachedFiles) {
      if (file.type?.startsWith('image/')) {
        if (hasVision) {
          total += TOKENS_PER_IMAGE_ESTIMATE;
        }
      } else if (typeof file.size === 'number' && file.size > 0) {
        if (hasFileTools && file.size > INLINE_TEXT_MAX_BYTES) {
          total += TOKENS_PER_STAGED_FILE_CATALOG_ESTIMATE;
        } else {
          total += Math.ceil(file.size / 4);
        }
      }
    }
  }

  return total;
}

export function estimateBaselineTokens(
  selectedModel?: OllamaModel | null,
  customInstructions?: string[],
  toolSchemas?: unknown[],
  enabledToolCount?: number,
  systemPromptText?: string,
): number {
  let total = 0;

  if (typeof systemPromptText === 'string' && systemPromptText.trim().length > 0) {
    // Includes system message framing + full built-in system prompt, custom instructions, and deferred tool catalog
    total += 4 + estimateTextTokens(systemPromptText);
  } else {
    const instructions = customInstructions ?? [];
    if (instructions.length > 0) {
      total += estimateTextTokens(instructions.join('\n'));
    }
  }

  // Tool schemas are only sent when the active model reports the `tools` capability
  const supportsTools = Boolean(selectedModel?.capabilities?.includes('tools'));
  if (supportsTools) {
    if (toolSchemas && toolSchemas.length > 0) {
      try {
        total += estimateTextTokens(JSON.stringify(toolSchemas));
      } catch {
        // Ignore serialization issues
      }
    } else if (typeof enabledToolCount === 'number' && enabledToolCount > 0) {
      total += enabledToolCount * TOKENS_PER_TOOL_SCHEMA_ESTIMATE;
    }
  }

  return total;
}

export function getContextSeverity(percent: number): ContextSeverity {
  if (percent >= 100) return 'danger';
  if (percent >= 85) return 'high';
  if (percent >= 60) return 'warning';
  return 'normal';
}

export function calculateContextUsage(input: ContextUsageInput): ContextUsageSummary {
  const messages = input.messages ?? [];
  const nonCompactionMessages = getNonCompactionMessages(messages);
  const activeCompaction = getActiveCompactionMessage(messages);
  const postCompactionMessages = activeCompaction ? getPostCompactionMessages(messages) : nonCompactionMessages;
  const isCompacted = Boolean(activeCompaction);
  const compactedMessageCount = activeCompaction?.compaction?.compactedMessageCount ?? 0;
  const compactionSummaryTokens = activeCompaction
    ? estimateTextTokens(activeCompaction.content) + COMPACTION_SUMMARY_FRAMING_TOKENS
    : 0;

  const selectedModel = input.selectedModel ?? undefined;
  const rawConfigured = input.contextWindow ?? DEFAULT_CONTEXT_WINDOW;
  const configuredLimit = Number.isFinite(rawConfigured) && rawConfigured > 0 ? Math.floor(rawConfigured) : DEFAULT_CONTEXT_WINDOW;
  const modelMaxContext =
    typeof selectedModel?.contextLength === 'number' && Number.isFinite(selectedModel.contextLength) && selectedModel.contextLength > 0
      ? Math.floor(selectedModel.contextLength)
      : undefined;

  const isCappedByModel = Boolean(modelMaxContext && configuredLimit > modelMaxContext);
  const limitTokens = modelMaxContext ? Math.min(configuredLimit, modelMaxContext) : configuredLimit;

  const baselineEstimateTokens = estimateBaselineTokens(
    selectedModel,
    input.customInstructions,
    input.toolSchemas,
    input.enabledToolCount,
    input.systemPromptText,
  );
  const projectSourcesEstimateTokens = estimateProjectSourcesTokens(input.projectSources);
  const hasVision = Boolean(selectedModel?.capabilities?.includes('vision'));
  const hasFileTools = Boolean(
    selectedModel?.capabilities?.includes('tools') &&
      (input.hasFileTools ?? hasFileAnalysisTools(input.toolSchemas as Array<{ function?: { name?: string } }> | undefined)),
  );
  const draftEstimateTokens = estimateDraftTokens(input.draftText, input.attachedFiles, hasVision, hasFileTools);

  let usedTokens = 0;
  let isEstimated = true;
  let sourceLabel = 'Ready';
  const isEmpty = nonCompactionMessages.length === 0;

  if (!isEmpty) {
    let lastStatsIndex = -1;
    for (let i = postCompactionMessages.length - 1; i >= 0; i--) {
      const msg = postCompactionMessages[i];
      if (msg.role === 'assistant' && typeof msg.generationStats?.totalTokens === 'number' && Number.isFinite(msg.generationStats.totalTokens)) {
        lastStatsIndex = i;
        break;
      }
    }

    if (lastStatsIndex >= 0) {
      const lastStatsMessage = postCompactionMessages[lastStatsIndex];
      const baseTokens = Math.max(0, Math.round(lastStatsMessage.generationStats!.totalTokens!));
      const newerMessages = postCompactionMessages.slice(lastStatsIndex + 1);
      const newerTokens = estimateMessagesTokens(newerMessages);
      const statsModel = lastStatsMessage.generationStats?.model;
      const modelSwitched = Boolean(selectedModel?.model && statsModel && statsModel !== selectedModel.model);

      usedTokens = baseTokens + newerTokens;

      if (!modelSwitched && newerMessages.length === 0) {
        isEstimated = false;
        sourceLabel = 'Exact (last Ollama turn)';
      } else if (modelSwitched) {
        isEstimated = true;
        sourceLabel = 'Estimated (model switched)';
      } else {
        isEstimated = true;
        sourceLabel = 'Estimated (pending turn)';
      }
    } else if (activeCompaction) {
      usedTokens = baselineEstimateTokens + compactionSummaryTokens + estimateMessagesTokens(postCompactionMessages);
      isEstimated = true;
      sourceLabel = 'Estimated (after compaction)';
    } else {
      usedTokens = baselineEstimateTokens + projectSourcesEstimateTokens + estimateMessagesTokens(nonCompactionMessages);
      isEstimated = true;
      sourceLabel = 'Estimated (no Ollama stats)';
    }
  }

  const rawPercent = limitTokens > 0 ? (usedTokens / limitTokens) * 100 : 0;
  const percent = Math.round(rawPercent);
  const clampedPercent = Math.min(100, Math.max(0, rawPercent));
  const draftPercent = limitTokens > 0 ? Math.min(100 - clampedPercent, (draftEstimateTokens / limitTokens) * 100) : 0;
  const remainingTokens = Math.max(0, limitTokens - usedTokens);
  const overflowTokens = Math.max(0, usedTokens - limitTokens);
  const isTruncatedRisk = usedTokens >= limitTokens;
  const severity = getContextSeverity(rawPercent);
  const chatEstimateTokens = usedTokens > 0 ? Math.max(0, usedTokens - baselineEstimateTokens) : 0;

  return {
    usedTokens,
    limitTokens,
    configuredLimit,
    modelMaxContext,
    isCappedByModel,
    remainingTokens,
    overflowTokens,
    percent,
    clampedPercent,
    draftPercent,
    isEstimated,
    isEmpty,
    sourceLabel,
    isTruncatedRisk,
    severity,
    draftEstimateTokens,
    baselineEstimateTokens,
    chatEstimateTokens,
    projectSourcesEstimateTokens,
    isCompacted,
    compactedMessageCount,
    compactionSummaryTokens,
  };
}
