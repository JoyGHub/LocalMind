const LOCAL_BACKEND_ORIGINS = new Set([
  'http://localhost:5000',
  'http://127.0.0.1:5000',
  'http://[::1]:5000',
  'http://localhost:8000',
  'http://127.0.0.1:8000',
  'http://[::1]:8000',
]);

declare global {
  interface Window {
    __LOCALMIND_API_TOKEN__?: string;
    __LOCALMIND_FETCH_PATCHED__?: boolean;
  }
}

export function getLocalMindApiToken(): string {
  if (typeof window === 'undefined') return '';
  const token = window.__LOCALMIND_API_TOKEN__;
  return typeof token === 'string' ? token.trim() : '';
}

export function isLocalBackendUrl(input: RequestInfo | URL): boolean {
  try {
    const rawUrl = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (!rawUrl) return false;
    const base = typeof window !== 'undefined' && window.location?.href ? window.location.href : 'http://localhost:3333';
    const parsed = new URL(rawUrl, base);
    return LOCAL_BACKEND_ORIGINS.has(parsed.origin);
  } catch {
    return false;
  }
}

export function getLocalAuthHeaders(): Record<string, string> {
  const token = getLocalMindApiToken();
  return token ? { 'X-LocalMind-Token': token } : {};
}

export function installLocalApiFetchAuth(): void {
  if (typeof window === 'undefined' || typeof window.fetch !== 'function') return;
  if (window.__LOCALMIND_FETCH_PATCHED__) return;

  const originalFetch = window.fetch.bind(window);
  window.fetch = (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const token = getLocalMindApiToken();
    if (!token || !isLocalBackendUrl(input)) {
      return originalFetch(input, init);
    }

    const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
    if (!headers.has('X-LocalMind-Token')) {
      headers.set('X-LocalMind-Token', token);
    }

    return originalFetch(input, {
      ...init,
      headers,
    });
  };

  window.__LOCALMIND_FETCH_PATCHED__ = true;
}
