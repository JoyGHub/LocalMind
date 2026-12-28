import { createStore } from '@stencil/store';
import type { ImageGenProviderId, WebSearchProviderId } from '../types/interfaces';

export type SecretKey =
  | 'ollama_cloud_api_key'
  | 'serpapi_api_key'
  | 'web_search_tavily'
  | 'web_search_brave'
  | 'web_search_serper'
  | 'web_search_searxng'
  | 'image_gen_openrouter_api_key'
  | 'image_gen_openai_api_key'
  | 'image_gen_gemini_api_key'
  | 'printing_thingiverse_api_key';

export interface SecretStatusEntry {
  configured: boolean;
  last4: string;
}

export interface SecretsStoreState {
  backend: 'keyring' | 'file' | 'unknown';
  loaded: boolean;
  status: Record<SecretKey, SecretStatusEntry>;
}

const EMPTY_STATUS: Record<SecretKey, SecretStatusEntry> = {
  ollama_cloud_api_key: { configured: false, last4: '' },
  serpapi_api_key: { configured: false, last4: '' },
  web_search_tavily: { configured: false, last4: '' },
  web_search_brave: { configured: false, last4: '' },
  web_search_serper: { configured: false, last4: '' },
  web_search_searxng: { configured: false, last4: '' },
  image_gen_openrouter_api_key: { configured: false, last4: '' },
  image_gen_openai_api_key: { configured: false, last4: '' },
  image_gen_gemini_api_key: { configured: false, last4: '' },
  printing_thingiverse_api_key: { configured: false, last4: '' },
};

const { state: secretsState } = createStore<SecretsStoreState>({
  backend: 'unknown',
  loaded: false,
  status: { ...EMPTY_STATUS },
});

const SECRETS_API_URL = 'http://localhost:5000/api/secrets';

export function getWebSearchSecretKey(provider: WebSearchProviderId): SecretKey | null {
  switch (provider) {
    case 'tavily':
      return 'web_search_tavily';
    case 'brave':
      return 'web_search_brave';
    case 'serper':
      return 'web_search_serper';
    case 'searxng':
      return 'web_search_searxng';
    default:
      return null;
  }
}

export function getImageGenSecretKey(provider: ImageGenProviderId): SecretKey | null {
  switch (provider) {
    case 'openrouter':
      return 'image_gen_openrouter_api_key';
    case 'openai':
      return 'image_gen_openai_api_key';
    case 'gemini':
      return 'image_gen_gemini_api_key';
    default:
      return null;
  }
}

function applyServerResponse(payload: unknown): void {
  if (!payload || typeof payload !== 'object') return;
  const data = payload as Record<string, unknown>;
  if (data.backend === 'keyring' || data.backend === 'file') {
    secretsState.backend = data.backend;
  }
  const rawSecrets = data.secrets;
  if (rawSecrets && typeof rawSecrets === 'object') {
    const nextStatus = { ...EMPTY_STATUS };
    (Object.keys(EMPTY_STATUS) as SecretKey[]).forEach(key => {
      const entry = (rawSecrets as Record<string, unknown>)[key];
      if (entry && typeof entry === 'object') {
        const rec = entry as Record<string, unknown>;
        nextStatus[key] = {
          configured: Boolean(rec.configured),
          last4: typeof rec.last4 === 'string' ? rec.last4 : '',
        };
      }
    });
    secretsState.status = nextStatus;
  }
  secretsState.loaded = true;
}

class SecretsService {
  private pendingLoad?: Promise<void>;

  isConfigured(key: SecretKey): boolean {
    return Boolean(secretsState.status[key]?.configured);
  }

  getLast4(key: SecretKey): string {
    return secretsState.status[key]?.last4 || '';
  }

  async loadStatus(force = false): Promise<void> {
    if (typeof fetch !== 'function') return;
    if (secretsState.loaded && !force) return;
    if (this.pendingLoad && !force) return this.pendingLoad;

    this.pendingLoad = (async () => {
      try {
        const response = await fetch(SECRETS_API_URL);
        if (!response.ok) return;
        const payload = await response.json().catch(() => null);
        applyServerResponse(payload);
      } catch {
        // Backend may not be running yet (e.g. during unit tests or startup); keep default status.
      } finally {
        this.pendingLoad = undefined;
      }
    })();

    return this.pendingLoad;
  }

  async saveSecrets(updates: Partial<Record<SecretKey, string | null>>): Promise<boolean> {
    if (typeof fetch !== 'function') return false;
    const entries = Object.entries(updates).filter(([, value]) => value !== undefined);
    if (entries.length === 0) return true;

    try {
      const response = await fetch(SECRETS_API_URL, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ secrets: Object.fromEntries(entries) }),
      });
      if (!response.ok) return false;
      const payload = await response.json().catch(() => null);
      applyServerResponse(payload);
      return true;
    } catch {
      return false;
    }
  }

  async deleteSecret(key: SecretKey): Promise<boolean> {
    if (typeof fetch !== 'function') return false;
    try {
      const response = await fetch(`${SECRETS_API_URL}/${encodeURIComponent(key)}`, {
        method: 'DELETE',
      });
      if (!response.ok) return false;
      const payload = await response.json().catch(() => null);
      applyServerResponse(payload);
      return true;
    } catch {
      return false;
    }
  }
}

export const secretsService = new SecretsService();
export { secretsState };
