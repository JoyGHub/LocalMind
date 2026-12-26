import { createStore } from '@stencil/store';
import type {
  CloudModelPricing,
  OllamaCloudCreditBalance,
  OllamaCloudUsage,
} from '../types/interfaces';
import { resolvePricingFromMaps } from '../utils/cloud-cost';
import { secretsService } from './secrets.service';
import { settingsState } from './settings.service';

interface CloudPricingStoreState {
  pricingMap: Record<string, CloudModelPricing>;
  pricingFetchedAt: string | null;
  pricingSources: string[];
  pricingLoading: boolean;
  pricingError: string | null;
  balance: OllamaCloudCreditBalance | null;
  balanceConfigured: boolean;
  balanceLoading: boolean;
  balanceError: string | null;
  balanceUpdatedAt: number | null;
  usage: OllamaCloudUsage | null;
  usageRange: '24h' | '7d' | '30d';
  usageLoading: boolean;
  usageError: string | null;
}

const { state: cloudPricingState } = createStore<CloudPricingStoreState>({
  pricingMap: {},
  pricingFetchedAt: null,
  pricingSources: [],
  pricingLoading: false,
  pricingError: null,
  balance: null,
  balanceConfigured: false,
  balanceLoading: false,
  balanceError: null,
  balanceUpdatedAt: null,
  usage: null,
  usageRange: '24h',
  usageLoading: false,
  usageError: null,
});

const API_BASE = 'http://localhost:5000/api/cloud';

class CloudPricingService {
  private balanceRefreshTimer?: ReturnType<typeof setTimeout>;
  private lastKnownCloudModels: string[] = [];

  private buildHeaders(): HeadersInit {
    const apiKey = (settingsState.ollamaCloudApiKey || '').trim();
    return apiKey ? { 'X-Ollama-Api-Key': apiKey } : {};
  }

  async loadPricing(options?: { models?: string[]; forceRefresh?: boolean }): Promise<void> {
    if (options?.models) {
      this.lastKnownCloudModels = options.models;
    }
    const models = options?.models ?? this.lastKnownCloudModels;
    cloudPricingState.pricingLoading = true;
    cloudPricingState.pricingError = null;

    try {
      const params = new URLSearchParams();
      if (options?.forceRefresh) params.set('refresh', '1');
      if (models.length > 0) params.set('models', models.join(','));
      const query = params.toString();
      const response = await fetch(`${API_BASE}/pricing${query ? `?${query}` : ''}`);
      if (!response.ok) {
        throw new Error(`Failed to fetch cloud pricing (HTTP ${response.status})`);
      }
      const data = await response.json();
      cloudPricingState.pricingMap = data.models && typeof data.models === 'object' ? data.models : {};
      cloudPricingState.pricingFetchedAt = data.fetchedAt ?? null;
      cloudPricingState.pricingSources = Array.isArray(data.sourcesUsed) ? data.sourcesUsed : [];
    } catch (error) {
      cloudPricingState.pricingError = error instanceof Error ? error.message : String(error);
    } finally {
      cloudPricingState.pricingLoading = false;
    }
  }

  resolvePricingForModel(modelName: string): CloudModelPricing | null {
    return resolvePricingFromMaps(
      modelName,
      cloudPricingState.pricingMap,
      settingsState.customCloudPricing,
    );
  }

  async refreshBalance(forceRefresh = false): Promise<void> {
    cloudPricingState.balanceLoading = true;
    cloudPricingState.balanceError = null;

    try {
      const query = forceRefresh ? '?refresh=1' : '';
      const response = await fetch(`${API_BASE}/balance${query}`, {
        headers: this.buildHeaders(),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(data.error || `Failed to load cloud balance (HTTP ${response.status})`);
      }
      cloudPricingState.balanceConfigured = Boolean(data.configured);
      cloudPricingState.balance = data.balance ?? null;
      cloudPricingState.balanceUpdatedAt = data.configured ? Date.now() : null;
    } catch (error) {
      cloudPricingState.balanceError = error instanceof Error ? error.message : String(error);
    } finally {
      cloudPricingState.balanceLoading = false;
    }
  }

  scheduleBalanceRefresh(delayMs = 2500): void {
    if (
      !(settingsState.ollamaCloudApiKey || '').trim() &&
      !secretsService.isConfigured('ollama_cloud_api_key') &&
      !cloudPricingState.balanceConfigured
    ) {
      return;
    }
    if (this.balanceRefreshTimer) {
      clearTimeout(this.balanceRefreshTimer);
    }
    this.balanceRefreshTimer = setTimeout(() => {
      void this.refreshBalance(false);
    }, delayMs);
  }

  async fetchUsage(range: '24h' | '7d' | '30d' = cloudPricingState.usageRange, forceRefresh = false): Promise<void> {
    cloudPricingState.usageRange = range;
    cloudPricingState.usageLoading = true;
    cloudPricingState.usageError = null;

    try {
      const params = new URLSearchParams({ range });
      if (forceRefresh) params.set('refresh', '1');
      const response = await fetch(`${API_BASE}/usage?${params.toString()}`, {
        headers: this.buildHeaders(),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(data.error || `Failed to load cloud usage (HTTP ${response.status})`);
      }
      cloudPricingState.balanceConfigured = Boolean(data.configured);
      cloudPricingState.usage = data.usage ?? null;
    } catch (error) {
      cloudPricingState.usageError = error instanceof Error ? error.message : String(error);
    } finally {
      cloudPricingState.usageLoading = false;
    }
  }
}

export const cloudPricingService = new CloudPricingService();
export { cloudPricingState };
