import { nanoid } from 'nanoid';
import state, { storeService } from '../store/store';
import type { CompactionMetadata, Message, MessageCostBreakdown, OllamaModel } from '../types/interfaces';
import { calculateMessageCost, isCloudModelName, mergeCostBreakdowns } from '../utils/cloud-cost';
import {
  buildCompactionPrompt,
  chunkSerializedTranscript,
  COMPACTION_CHUNK_BUDGET_RATIO,
  COMPACTION_SUMMARY_FRAMING_TOKENS,
  getCompactionMessages,
  planCompactionSplit,
  resolveEffectiveCompactionModel,
  serializeMessageForCompaction,
} from '../utils/compaction';
import { estimateTextTokens } from '../utils/context-window';
import { cloudPricingService } from './cloud-pricing.service';
import { ollamaService } from './ollama.service';
import { settingsState } from './settings.service';

export interface CompactConversationOptions {
  trigger: 'manual' | 'auto';
  activeModel: OllamaModel;
  availableModels?: OllamaModel[];
  signal?: AbortSignal;
  preserveTrailingUserTurn?: boolean;
}

export interface CompactConversationResult {
  compactionMessage: Message;
  modelUsed: OllamaModel;
  fellBackToActiveModel: boolean;
  configuredModelName?: string;
}

interface SummaryChunkResult {
  content: string;
  inputTokens?: number;
  cachedInputTokens?: number;
  outputTokens?: number;
  model?: string;
}

const DEFAULT_CONTEXT_WINDOW = 32768;

export class CompactionService {
  private activeController: AbortController | null = null;
  private activeRunId = 0;

  cancel(): void {
    this.activeRunId++;
    const controller = this.activeController;
    this.activeController = null;
    controller?.abort();
    if (state.isCompacting) {
      state.isCompacting = false;
    }
  }

  private getEffectiveLimitTokens(model: OllamaModel): number {
    const rawConfigured =
      typeof settingsState.contextWindow === 'number' && Number.isFinite(settingsState.contextWindow) && settingsState.contextWindow > 0
        ? Math.floor(settingsState.contextWindow)
        : DEFAULT_CONTEXT_WINDOW;
    if (typeof model.contextLength === 'number' && Number.isFinite(model.contextLength) && model.contextLength > 0) {
      return Math.min(rawConfigured, Math.floor(model.contextLength));
    }
    return rawConfigured;
  }

  private async readSummaryStream(stream: ReadableStream<Uint8Array>, signal: AbortSignal): Promise<SummaryChunkResult> {
    const reader = stream.getReader();
    const decoder = new TextDecoder();
    let lineBuffer = '';
    let content = '';
    let inputTokens: number | undefined;
    let cachedInputTokens: number | undefined;
    let outputTokens: number | undefined;
    let model: string | undefined;

    const readMetric = (value: unknown): number | undefined =>
      typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;

    const processLine = (line: string) => {
      if (!line.startsWith('data:')) return;
      const data = line.slice(5).trimStart();
      if (!data) return;

      let json: any;
      try {
        json = JSON.parse(data);
      } catch (error) {
        throw new Error(`Invalid response from the model service: ${error instanceof Error ? error.message : String(error)}`);
      }

      if (json.error) {
        throw new Error(`Model service error: ${json.error}`);
      }

      if (typeof json.model === 'string' && json.model) {
        model = json.model;
      }

      const nextInput = readMetric(json.prompt_eval_count);
      const nextCached = readMetric(json.prompt_eval_cached_count);
      const nextOutput = readMetric(json.eval_count);
      if (nextInput !== undefined) inputTokens = nextInput;
      if (nextCached !== undefined) cachedInputTokens = nextCached;
      if (nextOutput !== undefined) outputTokens = nextOutput;

      if (typeof json.message?.content === 'string' && json.message.content) {
        content += json.message.content;
      }
    };

    const processChunk = (chunk: string) => {
      lineBuffer += chunk;
      const lines = lineBuffer.split(/\r?\n/);
      lineBuffer = lines.pop() ?? '';
      for (const line of lines) {
        processLine(line);
      }
    };

    const onAbort = () => {
      void reader.cancel().catch(() => {});
    };

    if (signal.aborted) {
      void reader.cancel().catch(() => {});
    } else {
      signal.addEventListener('abort', onAbort, { once: true });
    }

    let streamDone = false;
    try {
      while (true) {
        if (signal.aborted) break;
        const { done, value } = await reader.read();
        if (signal.aborted) break;
        if (done) {
          streamDone = true;
          processChunk(decoder.decode());
          if (lineBuffer) {
            processLine(lineBuffer);
          }
          break;
        }
        processChunk(decoder.decode(value, { stream: true }));
      }
    } finally {
      signal.removeEventListener('abort', onAbort);
      if (!streamDone) {
        await reader.cancel().catch(() => {});
      }
      reader.releaseLock();
    }

    return { content, inputTokens, cachedInputTokens, outputTokens, model };
  }

  async compactConversation(options: CompactConversationOptions): Promise<CompactConversationResult | null> {
    const conversationId = state.activeConversationId;
    const isActiveConversation = () => state.activeConversationId === conversationId;
    const activeLimitTokens = this.getEffectiveLimitTokens(options.activeModel);

    const plan = planCompactionSplit(state.activeMessages, activeLimitTokens, {
      trigger: options.trigger,
      preserveTrailingUserTurn: options.preserveTrailingUserTurn ?? options.trigger === 'auto',
    });

    if (!plan.canCompact) {
      if (options.trigger === 'manual') {
        throw new Error(plan.reason || 'Not enough messages to compact yet.');
      }
      return null;
    }

    const configuredModelName = (settingsState.compactionModel || '').trim();
    const { model: effectiveModel, fellBack } = resolveEffectiveCompactionModel(
      options.activeModel,
      options.availableModels ?? [],
      configuredModelName,
    );
    const compactionLimitTokens = this.getEffectiveLimitTokens(effectiveModel);
    const isCloud = isCloudModelName(effectiveModel.model, effectiveModel);
    const maxPredict = Math.max(512, Math.min(2048, Math.floor(compactionLimitTokens * 0.25)));

    // Cancel any previous compaction run.
    this.activeController?.abort();
    const controller = new AbortController();
    this.activeController = controller;
    const runId = ++this.activeRunId;

    const onExternalAbort = () => controller.abort();
    if (options.signal) {
      if (options.signal.aborted) {
        return null;
      }
      options.signal.addEventListener('abort', onExternalAbort, { once: true });
    }

    state.isCompacting = true;
    try {
      const serializedItems = plan.messagesToSummarize
        .map(msg => serializeMessageForCompaction(msg))
        .filter(Boolean);

      if (serializedItems.length === 0) {
        if (options.trigger === 'manual') {
          throw new Error('Selected messages do not contain text that can be compacted.');
        }
        return null;
      }

      const previousSummary = plan.previousCompaction?.content?.trim() || undefined;
      const baseBudgetChars = Math.max(2000, Math.floor(compactionLimitTokens * COMPACTION_CHUNK_BUDGET_RATIO * 4));
      const reservedForPrevSummary = previousSummary ? Math.min(Math.floor(baseBudgetChars * 0.5), previousSummary.length + 300) : 0;
      const maxChunkChars = Math.max(1500, baseBudgetChars - reservedForPrevSummary);
      const chunks = chunkSerializedTranscript(serializedItems, maxChunkChars);

      if (chunks.length === 0) {
        if (options.trigger === 'manual') {
          throw new Error('Selected messages do not contain text that can be compacted.');
        }
        return null;
      }

      let rollingSummary = previousSummary;
      let totalCost: MessageCostBreakdown | undefined;
      let resolvedModelName = effectiveModel.model;
      const pricing = isCloud ? cloudPricingService.resolvePricingForModel(effectiveModel.model) : null;

      for (let i = 0; i < chunks.length; i++) {
        if (controller.signal.aborted || !isActiveConversation() || runId !== this.activeRunId) {
          return null;
        }

        const isIntermediate = i < chunks.length - 1;
        const prompt = buildCompactionPrompt(chunks[i].join('\n\n'), rollingSummary, isIntermediate);
        const compactionMessages: Message[] = [
          {
            id: nanoid(),
            role: 'system',
            content:
              'You are a precise conversation summarizer. Produce concise, faithful Markdown summaries that preserve all key facts, decisions, exact file paths, identifiers, image references, and open items.',
            timestamp: Date.now(),
          },
          {
            id: nanoid(),
            role: 'user',
            content: prompt,
            timestamp: Date.now(),
          },
        ];

        const stream = await ollamaService.chat(
          effectiveModel.model,
          compactionMessages,
          false,
          undefined,
          controller.signal,
          {
            temperature: 0.2,
            top_p: settingsState.top_p,
            top_k: settingsState.top_k,
            num_ctx: compactionLimitTokens,
            num_predict: maxPredict,
          },
          {
            isCloud,
            remoteHost: effectiveModel.remote_host,
            remoteModel: effectiveModel.remote_model,
          },
        );

        if (controller.signal.aborted || !isActiveConversation() || runId !== this.activeRunId) {
          return null;
        }

        const chunkResult = await this.readSummaryStream(stream, controller.signal);
        if (controller.signal.aborted || !isActiveConversation() || runId !== this.activeRunId) {
          return null;
        }

        const trimmedSummary = chunkResult.content.trim();
        if (!trimmedSummary) {
          throw new Error('The model returned an empty compaction summary. Please try again.');
        }

        rollingSummary = trimmedSummary;
        if (chunkResult.model) {
          resolvedModelName = chunkResult.model;
        }

        if (isCloud && pricing) {
          const chunkCost = calculateMessageCost(
            {
              inputTokens: chunkResult.inputTokens,
              cachedInputTokens: chunkResult.cachedInputTokens,
              outputTokens: chunkResult.outputTokens,
              hasExplicitCachedCount: chunkResult.cachedInputTokens !== undefined,
            },
            pricing,
          );
          if (chunkCost) {
            totalCost = totalCost ? mergeCostBreakdowns(totalCost, chunkCost) : chunkCost;
          }
        }
      }

      if (!rollingSummary || controller.signal.aborted || !isActiveConversation() || runId !== this.activeRunId) {
        return null;
      }

      if (isCloud) {
        cloudPricingService.scheduleBalanceRefresh();
      }

      const priorCompactionMessages = getCompactionMessages(state.activeMessages);
      const priorCompactedCount = plan.previousCompaction?.compaction?.compactedMessageCount ?? 0;
      const now = Date.now();
      const summaryTokens = estimateTextTokens(rollingSummary) + COMPACTION_SUMMARY_FRAMING_TOKENS;

      const metadata: CompactionMetadata = {
        upToMessageId: plan.upToMessageId,
        compactedMessageCount: priorCompactedCount + plan.messagesToSummarize.length,
        keptRecentMessageCount: plan.keptMessages.length,
        originalTokens: plan.originalTokens,
        summaryTokens,
        model: resolvedModelName,
        ...(isCloud ? { isCloudModel: true } : {}),
        ...(totalCost ? { cost: totalCost } : {}),
        createdAt: now,
        trigger: options.trigger,
        ...(plan.previousCompaction ? { previousCompactionId: plan.previousCompaction.id } : {}),
      };

      const compactionMessage: Message = {
        id: nanoid(),
        conversationId: conversationId ?? undefined,
        role: 'system',
        content: rollingSummary,
        timestamp: now,
        isCompactionSummary: true,
        compaction: metadata,
      };

      storeService.pushMessageToUI(compactionMessage);
      await storeService.commitMessageToDB(compactionMessage);

      // Remove superseded compaction markers only after the replacement is committed.
      const supersededIds = priorCompactionMessages.map(msg => msg.id);
      if (supersededIds.length > 0 && isActiveConversation()) {
        await storeService.removeMessagesFrom(supersededIds);
      }

      return {
        compactionMessage,
        modelUsed: effectiveModel,
        fellBackToActiveModel: fellBack,
        ...(fellBack && configuredModelName ? { configuredModelName } : {}),
      };
    } catch (error: any) {
      if (controller.signal.aborted || error?.name === 'AbortError') {
        return null;
      }
      throw error;
    } finally {
      options.signal?.removeEventListener('abort', onExternalAbort);
      if (this.activeController === controller) {
        this.activeController = null;
      }
      if (runId === this.activeRunId) {
        state.isCompacting = false;
      }
    }
  }

  async undoCompaction(compactionMessageId: string): Promise<void> {
    if (!compactionMessageId) return;
    await storeService.removeMessagesFrom([compactionMessageId]);
  }
}

export const compactionService = new CompactionService();
