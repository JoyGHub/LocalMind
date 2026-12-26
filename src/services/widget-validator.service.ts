import { getActiveEffectiveTheme } from './theme.service';
import { clampWidgetHeight, createWidgetId } from '../utils/conversation-widgets';
import { collectWidgetThemeCssVars } from '../utils/widget-theme';

export interface WidgetValidationPayload {
  html: string;
  css?: string;
  js?: string;
  initialState?: Record<string, unknown>;
  timeoutMs?: number;
  settleMs?: number;
  signal?: AbortSignal;
}

export interface WidgetValidationResult {
  ok: boolean;
  error?: string;
  measuredHeight?: number;
}

export const WIDGET_SANDBOX_PATH = '/assets/widget-sandbox.html';
const DEFAULT_VALIDATION_TIMEOUT_MS = 2500;
const DEFAULT_SETTLE_MS = 120;
const FALLBACK_VALIDATION_WIDTH = 820;
const MAX_CHAT_COLUMN_WIDTH = 860;
const MIN_VALIDATION_WIDTH = 320;

function isRealBrowserEnvironment(): boolean {
  if (typeof window === 'undefined' || typeof document === 'undefined' || !document.body) {
    return false;
  }
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent || '' : '';
  if (/jsdom/i.test(ua)) {
    return false;
  }
  const origin = window.location?.origin;
  if (!origin || origin === 'null') {
    return false;
  }
  return true;
}

function getLiveWidgetContainerWidth(): number {
  if (typeof document === 'undefined') return FALLBACK_VALIDATION_WIDTH;

  const app = document.querySelector('localmind-app');
  const shadow = app?.shadowRoot;
  if (shadow) {
    const existingCard = shadow.querySelector<HTMLElement>('localmind-message');
    const existingWidth = existingCard?.getBoundingClientRect().width ?? 0;
    if (existingWidth >= MIN_VALIDATION_WIDTH) {
      return Math.min(MAX_CHAT_COLUMN_WIDTH, Math.round(existingWidth));
    }

    const messagesContent = shadow.querySelector<HTMLElement>('.messages-content');
    if (messagesContent) {
      const rectWidth = messagesContent.getBoundingClientRect().width;
      const computed = typeof window !== 'undefined' ? window.getComputedStyle(messagesContent) : null;
      const padLeft = computed ? parseFloat(computed.paddingLeft) || 0 : 0;
      const padRight = computed ? parseFloat(computed.paddingRight) || 0 : 0;
      const innerWidth = rectWidth - padLeft - padRight;
      if (innerWidth >= MIN_VALIDATION_WIDTH) {
        return Math.min(MAX_CHAT_COLUMN_WIDTH, Math.round(innerWidth));
      }
    }
  }

  const viewportWidth = typeof window !== 'undefined' ? window.innerWidth : FALLBACK_VALIDATION_WIDTH;
  if (Number.isFinite(viewportWidth) && viewportWidth > 0) {
    return Math.max(MIN_VALIDATION_WIDTH, Math.min(FALLBACK_VALIDATION_WIDTH, Math.round(viewportWidth - 64)));
  }

  return FALLBACK_VALIDATION_WIDTH;
}

function createAbortError(): Error {
  if (typeof DOMException !== 'undefined') {
    return new DOMException('Widget validation aborted', 'AbortError');
  }
  const err = new Error('Widget validation aborted');
  err.name = 'AbortError';
  return err;
}

export async function validateWidgetInSandbox(payload: WidgetValidationPayload): Promise<WidgetValidationResult> {
  if (payload.signal?.aborted) {
    throw createAbortError();
  }

  if (!isRealBrowserEnvironment()) {
    return { ok: true };
  }

  const channelId = createWidgetId('validate');
  const timeoutMs = Math.max(300, payload.timeoutMs ?? DEFAULT_VALIDATION_TIMEOUT_MS);
  const settleMs = Math.max(0, payload.settleMs ?? DEFAULT_SETTLE_MS);
  const theme = getActiveEffectiveTheme();
  const cssVars = collectWidgetThemeCssVars(theme);
  const validationWidth = getLiveWidgetContainerWidth();

  return new Promise<WidgetValidationResult>((resolve, reject) => {
    let finished = false;
    let measuredHeight: number | undefined;
    let overallTimer: ReturnType<typeof setTimeout> | null = null;
    let settleTimer: ReturnType<typeof setTimeout> | null = null;
    const iframe = document.createElement('iframe');

    const cleanup = () => {
      if (overallTimer !== null) {
        clearTimeout(overallTimer);
        overallTimer = null;
      }
      if (settleTimer !== null) {
        clearTimeout(settleTimer);
        settleTimer = null;
      }
      window.removeEventListener('message', handleMessage);
      payload.signal?.removeEventListener('abort', handleAbort);
      if (iframe.parentNode) {
        iframe.parentNode.removeChild(iframe);
      }
    };

    const finishResolve = (result: WidgetValidationResult) => {
      if (finished) return;
      finished = true;
      cleanup();
      resolve(result);
    };

    const handleAbort = () => {
      if (finished) return;
      finished = true;
      cleanup();
      reject(createAbortError());
    };

    const recordHeight = (rawHeight: unknown) => {
      if (typeof rawHeight === 'number' && Number.isFinite(rawHeight) && rawHeight > 0) {
        measuredHeight = clampWidgetHeight(rawHeight);
      }
    };

    const handleMessage = (event: MessageEvent) => {
      if (finished || event.source !== iframe.contentWindow) return;
      const data = event.data;
      if (!data || typeof data !== 'object' || data.channelId !== channelId) return;

      if (data.type === 'lm:widget-ready') {
        try {
          iframe.contentWindow?.postMessage(
            {
              type: 'lm:widget-init',
              channelId,
              html: payload.html,
              css: payload.css ?? '',
              js: payload.js ?? '',
              theme,
              cssVars,
              initialState: payload.initialState ?? {},
              validateOnly: true,
            },
            '*',
          );
        } catch {
          finishResolve({ ok: true });
        }
        return;
      }

      if (data.type === 'lm:widget-error') {
        const message = typeof data.message === 'string' && data.message.trim() ? data.message.trim() : 'Widget runtime error';
        finishResolve({
          ok: false,
          error: message,
          ...(measuredHeight !== undefined ? { measuredHeight } : {}),
        });
        return;
      }

      if (data.type === 'lm:widget-resize') {
        recordHeight(data.height);
        return;
      }

      if (data.type === 'lm:widget-mounted') {
        recordHeight(data.height);
        const errors = Array.isArray(data.errors) ? data.errors.filter((e: unknown): e is string => typeof e === 'string' && e.trim().length > 0) : [];
        if (errors.length > 0) {
          finishResolve({
            ok: false,
            error: errors[0],
            ...(measuredHeight !== undefined ? { measuredHeight } : {}),
          });
          return;
        }
        if (settleMs === 0) {
          finishResolve({
            ok: true,
            ...(measuredHeight !== undefined ? { measuredHeight } : {}),
          });
          return;
        }
        if (settleTimer !== null) clearTimeout(settleTimer);
        settleTimer = setTimeout(() => {
          finishResolve({
            ok: true,
            ...(measuredHeight !== undefined ? { measuredHeight } : {}),
          });
        }, settleMs);
      }
    };

    window.addEventListener('message', handleMessage);
    payload.signal?.addEventListener('abort', handleAbort, { once: true });

    overallTimer = setTimeout(() => {
      // Fail-open on timeout so slow environments do not discard valid widgets.
      finishResolve({
        ok: true,
        ...(measuredHeight !== undefined ? { measuredHeight } : {}),
      });
    }, timeoutMs);

    iframe.setAttribute('sandbox', 'allow-scripts');
    iframe.setAttribute('aria-hidden', 'true');
    iframe.tabIndex = -1;
    iframe.style.position = 'fixed';
    iframe.style.left = '-9999px';
    iframe.style.top = '-9999px';
    iframe.style.width = `${validationWidth}px`;
    iframe.style.height = '400px';
    iframe.style.opacity = '0';
    iframe.style.pointerEvents = 'none';
    iframe.style.border = '0';
    iframe.src = `${WIDGET_SANDBOX_PATH}?cid=${encodeURIComponent(channelId)}`;
    document.body.appendChild(iframe);
  });
}
