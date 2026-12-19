import { describe, expect, it } from '@jest/globals';
import type { CloudModelPricing, Message } from '../types/interfaces';
import {
  calculateConversationCostSummary,
  calculateMessageCost,
  estimateNextInputCost,
  formatUsd,
  isCloudModelName,
  mergeCostBreakdowns,
  normalizeCloudModelKey,
  resolvePricingFromMaps,
} from './cloud-cost';

const BEAM_PRICING: CloudModelPricing = {
  model: 'beam',
  inputPerMillion: 0.125,
  cachedInputPerMillion: 0.015,
  outputPerMillion: 0.4,
  source: 'ollama',
  updatedAt: '2026-12-19T00:00:00Z',
};

describe('cloud-cost utils', () => {
  it('normalizes and detects cloud model names', () => {
    expect(normalizeCloudModelKey('beam:cloud')).toBe('beam');
    expect(normalizeCloudModelKey('qwen3-coder:480b-cloud')).toBe('qwen3-coder:480b');
    expect(isCloudModelName('beam:cloud')).toBe(true);
    expect(isCloudModelName('gemma3:12b')).toBe(false);
    expect(isCloudModelName('custom-model', { remote_host: 'https://ollama.com' })).toBe(true);
  });

  it('computes exact cost with cached prompt tokens and savings', () => {
    const cost = calculateMessageCost(
      {
        inputTokens: 12000,
        cachedInputTokens: 9600,
        outputTokens: 850,
        hasExplicitCachedCount: true,
      },
      BEAM_PRICING,
    );

    expect(cost).not.toBeNull();
    expect(cost!.uncachedInputTokens).toBe(2400);
    expect(cost!.cachedInputTokens).toBe(9600);
    expect(cost!.outputTokens).toBe(850);
    expect(cost!.inputUsd).toBeCloseTo(0.0003, 6);
    expect(cost!.cachedInputUsd).toBeCloseTo(0.000144, 6);
    expect(cost!.outputUsd).toBeCloseTo(0.00034, 6);
    expect(cost!.totalUsd).toBeCloseTo(0.000784, 6);
    expect(cost!.cacheSavingsUsd).toBeCloseTo(0.001056, 6);
    expect(cost!.isEstimated).toBe(false);
  });

  it('marks cost as estimated when cached count is missing on a model with cached pricing', () => {
    const cost = calculateMessageCost(
      {
        inputTokens: 5000,
        outputTokens: 500,
        hasExplicitCachedCount: false,
      },
      BEAM_PRICING,
    );
    expect(cost?.isEstimated).toBe(true);
    expect(cost?.cachedInputTokens).toBe(0);
    expect(cost?.uncachedInputTokens).toBe(5000);
  });

  it('prioritizes custom overrides over live pricing maps', () => {
    const resolved = resolvePricingFromMaps(
      'beam:cloud',
      { beam: BEAM_PRICING },
      { beam: { inputPerMillion: 0.2, cachedInputPerMillion: 0.02, outputPerMillion: 0.5 } },
    );
    expect(resolved?.source).toBe('custom');
    expect(resolved?.inputPerMillion).toBe(0.2);
  });

  it('merges multi-round workflow costs and summarizes conversations', () => {
    const round1 = calculateMessageCost({ inputTokens: 1000, outputTokens: 200, hasExplicitCachedCount: true }, BEAM_PRICING)!;
    const round2 = calculateMessageCost({ inputTokens: 2000, cachedInputTokens: 1000, outputTokens: 300, hasExplicitCachedCount: true }, BEAM_PRICING)!;
    const merged = mergeCostBreakdowns(round1, round2);

    expect(merged.roundCount).toBe(2);
    expect(merged.totalUsd).toBeCloseTo(round1.totalUsd + round2.totalUsd, 8);

    const messages: Message[] = [
      { id: '1', role: 'user', content: 'hi', timestamp: 1 },
      {
        id: '2',
        role: 'assistant',
        content: 'step 1',
        timestamp: 2,
        generationStats: {
          model: 'beam:cloud',
          toolSchemaCount: 0,
          agentRounds: 1,
          toolCalls: 1,
          isCloudModel: true,
          cost: round1,
        },
      },
      {
        id: '3',
        role: 'assistant',
        content: 'final',
        timestamp: 3,
        generationStats: {
          model: 'beam:cloud',
          toolSchemaCount: 0,
          agentRounds: 2,
          toolCalls: 1,
          isCloudModel: true,
          cost: round2,
        },
      },
    ];

    const summary = calculateConversationCostSummary(messages);
    expect(summary.cloudResponseCount).toBe(2);
    expect(summary.totalUsd).toBeCloseTo(round1.totalUsd + round2.totalUsd, 8);
    expect(summary.byModel[0].model).toBe('beam:cloud');
    expect(summary.byModel[0].responses).toBe(2);
  });

  it('formats USD values and estimates next-turn input cost', () => {
    expect(formatUsd(0)).toBe('$0.00');
    expect(formatUsd(0.00004)).toBe('<$0.0001');
    expect(formatUsd(0.000784)).toBe('$0.00078');
    expect(formatUsd(1.423)).toBe('$1.42');

    const est = estimateNextInputCost(10000, BEAM_PRICING);
    expect(est.coldUsd).toBeCloseTo(0.00125, 6);
    expect(est.cachedUsd).toBeCloseTo(0.00015, 6);
  });
});
