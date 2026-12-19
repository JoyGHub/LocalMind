import type {
  CloudModelPricing,
  CustomCloudModelRate,
  Message,
  MessageCostBreakdown,
  OllamaModel,
} from '../types/interfaces';

export function normalizeCloudModelKey(modelName: string): string {
  if (!modelName) return '';
  const cleaned = modelName.trim().toLowerCase();
  if (cleaned.endsWith(':cloud')) return cleaned.slice(0, -':cloud'.length);
  if (cleaned.endsWith('-cloud')) return cleaned.slice(0, -'-cloud'.length);
  return cleaned;
}

export function getBaseCloudModelName(modelName: string): string {
  const normalized = normalizeCloudModelKey(modelName);
  const colonIdx = normalized.indexOf(':');
  return colonIdx >= 0 ? normalized.slice(0, colonIdx).trim() : normalized;
}

export function getCloudModelLookupKeys(modelName: string): string[] {
  if (!modelName) return [];
  const raw = modelName.trim().toLowerCase();
  const normalized = normalizeCloudModelKey(raw);
  const base = getBaseCloudModelName(raw);
  const keys: string[] = [];
  for (const key of [raw, normalized, base]) {
    if (key && !keys.includes(key)) {
      keys.push(key);
    }
  }
  return keys;
}

export function isCloudModelName(modelName?: string | null, modelObj?: Partial<OllamaModel> | null): boolean {
  if (modelObj?.isCloud === true) return true;
  if (modelObj?.remote_host || modelObj?.remote_model) return true;
  const name = (modelName || modelObj?.model || '').trim().toLowerCase();
  return name.endsWith(':cloud') || name.endsWith('-cloud');
}

export function resolvePricingFromMaps(
  modelName: string,
  pricingMap: Record<string, CloudModelPricing>,
  customOverrides?: Record<string, CustomCloudModelRate>,
): CloudModelPricing | null {
  const candidates = getCloudModelLookupKeys(modelName);
  if (candidates.length === 0) return null;

  if (customOverrides) {
    for (const key of candidates) {
      const override = customOverrides[key];
      if (
        override &&
        typeof override.inputPerMillion === 'number' &&
        Number.isFinite(override.inputPerMillion) &&
        typeof override.outputPerMillion === 'number' &&
        Number.isFinite(override.outputPerMillion)
      ) {
        return {
          model: key,
          inputPerMillion: Math.max(0, override.inputPerMillion),
          cachedInputPerMillion:
            typeof override.cachedInputPerMillion === 'number' && Number.isFinite(override.cachedInputPerMillion)
              ? Math.max(0, override.cachedInputPerMillion)
              : undefined,
          outputPerMillion: Math.max(0, override.outputPerMillion),
          source: 'custom',
          updatedAt: new Date().toISOString(),
        };
      }
    }
  }

  for (const key of candidates) {
    const entry = pricingMap[key];
    if (entry) return entry;
  }

  return null;
}

export interface TokenCostInput {
  inputTokens?: number;
  cachedInputTokens?: number;
  outputTokens?: number;
  hasExplicitCachedCount?: boolean;
}

export function calculateMessageCost(
  tokens: TokenCostInput,
  pricing: CloudModelPricing,
): MessageCostBreakdown | null {
  if (tokens.inputTokens === undefined && tokens.outputTokens === undefined) {
    return null;
  }

  const totalInput = Math.max(0, tokens.inputTokens ?? 0);
  const rawCached = Math.max(0, tokens.cachedInputTokens ?? 0);
  const cachedInputTokens = Math.min(totalInput, rawCached);
  const uncachedInputTokens = Math.max(0, totalInput - cachedInputTokens);
  const outputTokens = Math.max(0, tokens.outputTokens ?? 0);

  const inputRate = Math.max(0, pricing.inputPerMillion);
  const cachedRate = pricing.cachedInputPerMillion !== undefined ? Math.max(0, pricing.cachedInputPerMillion) : inputRate;
  const outputRate = Math.max(0, pricing.outputPerMillion);

  const inputUsd = (uncachedInputTokens * inputRate) / 1_000_000;
  const cachedInputUsd = (cachedInputTokens * cachedRate) / 1_000_000;
  const outputUsd = (outputTokens * outputRate) / 1_000_000;
  const totalUsd = inputUsd + cachedInputUsd + outputUsd;

  const coldInputUsd = (totalInput * inputRate) / 1_000_000;
  const cacheSavingsUsd = Math.max(0, coldInputUsd - (inputUsd + cachedInputUsd));

  const isEstimated = !tokens.hasExplicitCachedCount && pricing.cachedInputPerMillion !== undefined && totalInput > 0;

  return {
    totalUsd,
    inputUsd,
    cachedInputUsd,
    outputUsd,
    cacheSavingsUsd,
    uncachedInputTokens,
    cachedInputTokens,
    outputTokens,
    isEstimated,
    roundCount: 1,
    pricingSnapshot: {
      inputPerMillion: pricing.inputPerMillion,
      ...(pricing.cachedInputPerMillion !== undefined ? { cachedInputPerMillion: pricing.cachedInputPerMillion } : {}),
      outputPerMillion: pricing.outputPerMillion,
      source: pricing.source,
    },
  };
}

export function mergeCostBreakdowns(a: MessageCostBreakdown, b: MessageCostBreakdown): MessageCostBreakdown {
  return {
    totalUsd: a.totalUsd + b.totalUsd,
    inputUsd: a.inputUsd + b.inputUsd,
    cachedInputUsd: a.cachedInputUsd + b.cachedInputUsd,
    outputUsd: a.outputUsd + b.outputUsd,
    cacheSavingsUsd: a.cacheSavingsUsd + b.cacheSavingsUsd,
    uncachedInputTokens: a.uncachedInputTokens + b.uncachedInputTokens,
    cachedInputTokens: a.cachedInputTokens + b.cachedInputTokens,
    outputTokens: a.outputTokens + b.outputTokens,
    isEstimated: a.isEstimated || b.isEstimated,
    roundCount: (a.roundCount ?? 1) + (b.roundCount ?? 1),
    pricingSnapshot: b.pricingSnapshot,
  };
}

export interface ConversationModelCost {
  model: string;
  responses: number;
  totalUsd: number;
  cacheSavingsUsd: number;
  uncachedInputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
}

export interface ConversationCostSummary {
  totalUsd: number;
  totalCacheSavingsUsd: number;
  totalUncachedInputTokens: number;
  totalCachedInputTokens: number;
  totalOutputTokens: number;
  cloudResponseCount: number;
  hasEstimatedEntries: boolean;
  byModel: ConversationModelCost[];
}

export function calculateConversationCostSummary(messages: Message[]): ConversationCostSummary {
  const byModelMap = new Map<string, ConversationModelCost>();
  let totalUsd = 0;
  let totalCacheSavingsUsd = 0;
  let totalUncachedInputTokens = 0;
  let totalCachedInputTokens = 0;
  let totalOutputTokens = 0;
  let cloudResponseCount = 0;
  let hasEstimatedEntries = false;

  for (const message of messages) {
    if (message.role !== 'assistant') continue;
    const stats = message.generationStats;
    const cost = stats?.cost;
    if (!cost) continue;

    cloudResponseCount += 1;
    totalUsd += cost.totalUsd;
    totalCacheSavingsUsd += cost.cacheSavingsUsd;
    totalUncachedInputTokens += cost.uncachedInputTokens;
    totalCachedInputTokens += cost.cachedInputTokens;
    totalOutputTokens += cost.outputTokens;
    if (cost.isEstimated) hasEstimatedEntries = true;

    const modelKey = stats.model || message.modelUsed?.model || 'unknown';
    const existing = byModelMap.get(modelKey);
    if (existing) {
      existing.responses += 1;
      existing.totalUsd += cost.totalUsd;
      existing.cacheSavingsUsd += cost.cacheSavingsUsd;
      existing.uncachedInputTokens += cost.uncachedInputTokens;
      existing.cachedInputTokens += cost.cachedInputTokens;
      existing.outputTokens += cost.outputTokens;
    } else {
      byModelMap.set(modelKey, {
        model: modelKey,
        responses: 1,
        totalUsd: cost.totalUsd,
        cacheSavingsUsd: cost.cacheSavingsUsd,
        uncachedInputTokens: cost.uncachedInputTokens,
        cachedInputTokens: cost.cachedInputTokens,
        outputTokens: cost.outputTokens,
      });
    }
  }

  return {
    totalUsd,
    totalCacheSavingsUsd,
    totalUncachedInputTokens,
    totalCachedInputTokens,
    totalOutputTokens,
    cloudResponseCount,
    hasEstimatedEntries,
    byModel: Array.from(byModelMap.values()).sort((a, b) => b.totalUsd - a.totalUsd),
  };
}

export function estimateNextInputCost(
  estimatedInputTokens: number,
  pricing: CloudModelPricing,
): { coldUsd: number; cachedUsd: number } {
  const safeTokens = Math.max(0, estimatedInputTokens);
  const inputRate = Math.max(0, pricing.inputPerMillion);
  const cachedRate = pricing.cachedInputPerMillion !== undefined ? Math.max(0, pricing.cachedInputPerMillion) : inputRate;
  return {
    coldUsd: (safeTokens * inputRate) / 1_000_000,
    cachedUsd: (safeTokens * cachedRate) / 1_000_000,
  };
}

export function formatUsd(amount?: number, options?: { compact?: boolean }): string {
  if (amount === undefined || !Number.isFinite(amount)) return '—';
  const abs = Math.abs(amount);
  const sign = amount < 0 ? '-' : '';
  if (abs === 0) return '$0.00';
  if (abs < 0.0001) return `${sign}<$0.0001`;
  if (abs < 0.01) {
    return `${sign}$${abs.toFixed(options?.compact ? 4 : 5).replace(/0+$/, '').replace(/\.$/, '')}`;
  }
  if (abs < 1) {
    return `${sign}$${abs.toFixed(options?.compact ? 3 : 4)}`;
  }
  return `${sign}$${abs.toFixed(2)}`;
}

export function formatUsdExact(amount?: number): string {
  if (amount === undefined || !Number.isFinite(amount)) return '—';
  return `$${amount.toFixed(6)}`;
}

export function formatRateCompact(pricing: CloudModelPricing): string {
  const fmt = (val: number) => (val >= 1 ? `$${val.toFixed(2)}` : `$${val.toFixed(3).replace(/0+$/, '').replace(/\.$/, '')}`);
  return `${fmt(pricing.inputPerMillion)}/${fmt(pricing.outputPerMillion)}`;
}
