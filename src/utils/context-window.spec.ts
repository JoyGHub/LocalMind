import { describe, expect, it } from '@jest/globals';
import type { Message, OllamaModel, OllamaModelInfoResponse, ProjectSource } from '../types/interfaces';
import {
  calculateContextUsage,
  extractModelContextLength,
  formatCompactTokens,
  getContextSeverity,
} from './context-window';

const makeModel = (overrides: Partial<OllamaModel> = {}): OllamaModel => ({
  details: {},
  digest: 'sha256:abc',
  formattedSize: '4.5 GB',
  label: 'gemma3:latest | 4.5 GB',
  model: 'gemma3:latest',
  modified_at: '2026-01-01T00:00:00Z',
  size: 4_500_000_000,
  capabilities: ['tools', 'vision'],
  contextLength: 131072,
  ...overrides,
});

describe('context-window utilities', () => {
  it('extracts native context length from modelinfo, model_info, or parameters', () => {
    const camelInfo: OllamaModelInfoResponse = {
      modelinfo: {
        'general.architecture': 'gemma3',
        'gemma3.context_length': 131072,
      },
    };
    expect(extractModelContextLength(camelInfo)).toBe(131072);

    const snakeInfo = {
      model_info: {
        'llama.context_length': 65536,
      },
    } as unknown as OllamaModelInfoResponse;
    expect(extractModelContextLength(snakeInfo)).toBe(65536);

    const paramOnlyInfo: OllamaModelInfoResponse = {
      parameters: 'temperature 0.7\nnum_ctx 16384\nstop <|eot|>',
    };
    expect(extractModelContextLength(paramOnlyInfo)).toBe(16384);

    expect(extractModelContextLength(null)).toBeUndefined();
    expect(extractModelContextLength({})).toBeUndefined();
  });

  it('formats token counts into compact human-readable strings', () => {
    expect(formatCompactTokens(0)).toBe('0');
    expect(formatCompactTokens(850)).toBe('850');
    expect(formatCompactTokens(13440)).toBe('13.4k');
    expect(formatCompactTokens(32000)).toBe('32k');
    expect(formatCompactTokens(131072)).toBe('131k');
    expect(formatCompactTokens(1_250_000)).toBe('1.3M');
  });

  it('maps fill percentages to severity levels', () => {
    expect(getContextSeverity(0)).toBe('normal');
    expect(getContextSeverity(59.9)).toBe('normal');
    expect(getContextSeverity(60)).toBe('warning');
    expect(getContextSeverity(84.9)).toBe('warning');
    expect(getContextSeverity(85)).toBe('high');
    expect(getContextSeverity(99.9)).toBe('high');
    expect(getContextSeverity(100)).toBe('danger');
    expect(getContextSeverity(125)).toBe('danger');
  });

  it('returns empty ready state with baseline and project sources estimates for a brand-new chat', () => {
    const projectSources: ProjectSource[] = [
      {
        id: 'src-1',
        projectId: 'proj-1',
        type: 'text',
        title: 'Spec',
        content: 'a'.repeat(4000),
        createdAt: 1,
      },
    ];

    const summary = calculateContextUsage({
      messages: [],
      selectedModel: makeModel({ contextLength: 131072 }),
      contextWindow: 32000,
      projectSources,
      toolSchemas: [{ type: 'function', function: { name: 'test', description: 'd'.repeat(400), parameters: {} } }],
    });

    expect(summary.isEmpty).toBe(true);
    expect(summary.usedTokens).toBe(0);
    expect(summary.limitTokens).toBe(32000);
    expect(summary.percent).toBe(0);
    expect(summary.severity).toBe('normal');
    expect(summary.sourceLabel).toBe('Ready');
    expect(summary.baselineEstimateTokens).toBeGreaterThan(100);
    expect(summary.projectSourcesEstimateTokens).toBeGreaterThan(1000);
  });

  it('uses exact generationStats.totalTokens when the last assistant turn matches the active model', () => {
    const messages: Message[] = [
      { id: 'u1', role: 'user', content: 'Hello', timestamp: 1 },
      {
        id: 'a1',
        role: 'assistant',
        content: 'Hi there!',
        timestamp: 2,
        generationStats: {
          model: 'gemma3:latest',
          inputTokens: 12000,
          outputTokens: 1440,
          totalTokens: 13440,
          toolSchemaCount: 20,
          agentRounds: 1,
          toolCalls: 0,
        },
      },
    ];

    const summary = calculateContextUsage({
      messages,
      selectedModel: makeModel({ model: 'gemma3:latest', contextLength: 131072 }),
      contextWindow: 32000,
      toolSchemas: [],
    });

    expect(summary.usedTokens).toBe(13440);
    expect(summary.isEstimated).toBe(false);
    expect(summary.sourceLabel).toBe('Exact (last Ollama turn)');
    expect(summary.percent).toBe(42);
    expect(summary.remainingTokens).toBe(18560);
    expect(summary.severity).toBe('normal');
  });

  it('caps effective limit by the selected model native max and flags truncation risk on model switch', () => {
    const messages: Message[] = [
      { id: 'u1', role: 'user', content: 'Long chat', timestamp: 1 },
      {
        id: 'a1',
        role: 'assistant',
        content: 'Detailed response',
        timestamp: 2,
        generationStats: {
          model: 'gemma3:latest',
          totalTokens: 10000,
          toolSchemaCount: 10,
          agentRounds: 1,
          toolCalls: 0,
        },
      },
    ];

    const summary = calculateContextUsage({
      messages,
      selectedModel: makeModel({ model: 'tinyllama:latest', contextLength: 8192, capabilities: [] }),
      contextWindow: 131072,
      toolSchemas: [],
    });

    expect(summary.configuredLimit).toBe(131072);
    expect(summary.modelMaxContext).toBe(8192);
    expect(summary.limitTokens).toBe(8192);
    expect(summary.isCappedByModel).toBe(true);
    expect(summary.isEstimated).toBe(true);
    expect(summary.sourceLabel).toBe('Estimated (model switched)');
    expect(summary.isTruncatedRisk).toBe(true);
    expect(summary.overflowTokens).toBe(1808);
    expect(summary.severity).toBe('danger');
  });

  it('falls back to character-based estimation for legacy messages without generationStats', () => {
    const messages: Message[] = [
      { id: 'u1', role: 'user', content: 'x'.repeat(2000), timestamp: 1 },
      { id: 'a1', role: 'assistant', content: 'y'.repeat(2000), timestamp: 2 },
    ];

    const summary = calculateContextUsage({
      messages,
      selectedModel: makeModel({ capabilities: [] }),
      contextWindow: 32000,
      toolSchemas: [],
    });

    expect(summary.isEstimated).toBe(true);
    expect(summary.sourceLabel).toBe('Estimated (no Ollama stats)');
    expect(summary.usedTokens).toBeGreaterThan(1000);
  });

  it('estimates draft text and attached files separately without mutating committed tokens', () => {
    const fakeTextFile = { name: 'notes.txt', type: 'text/plain', size: 4000 } as File;
    const fakeImageFile = { name: 'photo.png', type: 'image/png', size: 50000 } as File;

    const summary = calculateContextUsage({
      messages: [],
      selectedModel: makeModel({ capabilities: ['vision'] }),
      contextWindow: 32000,
      draftText: 'z'.repeat(400),
      attachedFiles: [fakeTextFile, fakeImageFile],
      toolSchemas: [],
    });

    expect(summary.usedTokens).toBe(0);
    // 100 (draftText) + 1000 (text file) + 512 (image) = 1612
    expect(summary.draftEstimateTokens).toBe(1612);
    expect(summary.draftPercent).toBeGreaterThan(0);
  });

  it('does not silently cap large inline file estimates, and uses a small catalog estimate when file tools are active', () => {
    const bigCsv = { name: 'big.csv', type: 'text/csv', size: 400_000 } as File;

    const inlineSummary = calculateContextUsage({
      messages: [],
      selectedModel: makeModel({ capabilities: ['tools'] }),
      contextWindow: 128000,
      attachedFiles: [bigCsv],
      toolSchemas: [{ type: 'function', function: { name: 'search_web' } }],
    });
    expect(inlineSummary.draftEstimateTokens).toBe(100_000);

    const stagedSummary = calculateContextUsage({
      messages: [],
      selectedModel: makeModel({ capabilities: ['tools'] }),
      contextWindow: 128000,
      attachedFiles: [bigCsv],
      toolSchemas: [{ type: 'function', function: { name: 'read_document' } }],
    });
    expect(stagedSummary.draftEstimateTokens).toBe(40);
  });

  it('includes project sources in token estimates even after assistant messages exist when no stats are anchored', () => {
    const projectSources: ProjectSource[] = [
      { id: 'src-1', projectId: 'proj-1', type: 'text', title: 'Spec', content: 'a'.repeat(4000), createdAt: 1 },
    ];
    const summary = calculateContextUsage({
      messages: [
        { id: 'u1', role: 'user', content: 'Hi', timestamp: 1 },
        { id: 'a1', role: 'assistant', content: 'Hello', timestamp: 2 },
      ],
      selectedModel: makeModel({ capabilities: [] }),
      contextWindow: 32000,
      projectSources,
      toolSchemas: [],
    });
    expect(summary.projectSourcesEstimateTokens).toBeGreaterThan(1000);
    expect(summary.usedTokens).toBeGreaterThan(1000);
  });

  it('measures context from summary + post-compaction messages and ignores pre-compaction stats', () => {
    const messages: Message[] = [
      { id: 'u1', role: 'user', content: 'Huge earlier message', timestamp: 1 },
      {
        id: 'a1',
        role: 'assistant',
        content: 'Huge earlier reply',
        timestamp: 2,
        generationStats: {
          model: 'gemma3:latest',
          totalTokens: 28000,
          toolSchemaCount: 10,
          agentRounds: 1,
          toolCalls: 0,
        },
      },
      { id: 'u2', role: 'user', content: 'Short follow-up', timestamp: 3 },
      {
        id: 'c1',
        role: 'system',
        content: 'Compact summary of turn 1.',
        timestamp: 4,
        isCompactionSummary: true,
        compaction: {
          upToMessageId: 'a1',
          compactedMessageCount: 2,
          keptRecentMessageCount: 1,
          originalTokens: 28000,
          summaryTokens: 55,
          model: 'gemma3:latest',
          createdAt: 4,
          trigger: 'manual',
        },
      },
    ];

    const compactedSummary = calculateContextUsage({
      messages,
      selectedModel: makeModel({ model: 'gemma3:latest', contextLength: 131072, capabilities: [] }),
      contextWindow: 32000,
      toolSchemas: [],
    });

    expect(compactedSummary.isCompacted).toBe(true);
    expect(compactedSummary.compactedMessageCount).toBe(2);
    expect(compactedSummary.sourceLabel).toBe('Estimated (after compaction)');
    expect(compactedSummary.usedTokens).toBeLessThan(200);

    // Once a post-compaction assistant message has exact stats, anchor on that instead.
    const afterReply: Message[] = [
      ...messages,
      {
        id: 'a2',
        role: 'assistant',
        content: 'Fresh reply',
        timestamp: 5,
        generationStats: {
          model: 'gemma3:latest',
          totalTokens: 420,
          toolSchemaCount: 0,
          agentRounds: 1,
          toolCalls: 0,
        },
      },
    ];
    const postReplySummary = calculateContextUsage({
      messages: afterReply,
      selectedModel: makeModel({ model: 'gemma3:latest', contextLength: 131072, capabilities: [] }),
      contextWindow: 32000,
      toolSchemas: [],
    });
    expect(postReplySummary.usedTokens).toBe(420);
    expect(postReplySummary.isEstimated).toBe(false);
    expect(postReplySummary.sourceLabel).toBe('Exact (last Ollama turn)');
  });
});
