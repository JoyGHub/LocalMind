import type { Message, ToolCall } from '../types/interfaces';

export type ToolRiskTier = 'read_only' | 'external_or_privacy' | 'high_risk';

export const ALWAYS_APPROVAL_REQUIRED_TOOLS = new Set([
  'execute_code',
  'install_code_module',
  'reverse_image_search',
  'delete_memory',
]);

export const CONDITIONAL_APPROVAL_TOOLS = new Set([
  'add_memory',
  'fetch_web_page',
]);

export const APPROVAL_REQUIRED_TOOLS = new Set([
  ...ALWAYS_APPROVAL_REQUIRED_TOOLS,
  ...CONDITIONAL_APPROVAL_TOOLS,
]);

export const TOOL_RISK_TIERS: Record<string, ToolRiskTier> = {
  expand_tools: 'read_only',
  calculator: 'read_only',
  convert_units: 'read_only',
  convert_timestamp_to_date: 'read_only',
  get_world_time: 'read_only',
  render_diagram: 'read_only',
  render_chart: 'read_only',
  plot_math: 'read_only',
  render_widget: 'read_only',
  render_diff: 'read_only',
  render_map: 'read_only',
  compress_image: 'read_only',
  inspect_3d_model: 'read_only',
  image_to_stl: 'read_only',
  slice_3d_model: 'read_only',
  inspect_3mf: 'read_only',
  patch_3mf_settings: 'read_only',
  ask_user: 'read_only',
  get_country_info: 'read_only',
  get_crypto_price: 'read_only',
  get_weather: 'read_only',
  get_wikipedia_summary: 'read_only',
  generate_pdf: 'read_only',
  search_web: 'external_or_privacy',
  fetch_web_page: 'external_or_privacy',
  search_nearby_places: 'external_or_privacy',
  search_place_by_query: 'external_or_privacy',
  get_user_latitude_and_longitude: 'external_or_privacy',
  get_all_memories: 'external_or_privacy',
  search_memories: 'external_or_privacy',
  get_system_info: 'external_or_privacy',
  reverse_image_search: 'external_or_privacy',
  search_3d_models: 'external_or_privacy',
  execute_code: 'high_risk',
  install_code_module: 'high_risk',
  add_memory: 'high_risk',
  update_memory: 'high_risk',
  delete_memory: 'high_risk',
};

export const isApprovalRequiredTool = (toolName: string): boolean => ALWAYS_APPROVAL_REQUIRED_TOOLS.has(toolName);

export const isGatedApprovalTool = (toolName: string): boolean => APPROVAL_REQUIRED_TOOLS.has(toolName);

export interface PendingApprovalCall {
  assistantMessage: Message;
  call: ToolCall;
  callIndex: number;
  toolName: string;
  reason?: string;
}

const UNTRUSTED_TOOL_NAMES = new Set([
  'fetch_web_page',
  'search_web',
  'get_wikipedia_summary',
  'read_document',
  'search_document',
  'inspect_file',
  'query_tabular_data',
  'extract_image_text',
  'reverse_image_search',
  'inspect_3d_model',
  'inspect_3mf',
  'slice_3d_model',
  'search_3d_models',
]);

const URL_IN_TEXT_RE = /https?:\/\/[^\s<>"{}|\\^`[\]]+/gi;

export function normalizeUrlForTrustCheck(rawUrl: unknown): string | null {
  if (typeof rawUrl !== 'string') return null;
  const cleaned = rawUrl.trim().replace(/[.,;:!?)]+$/, '');
  if (!cleaned) return null;
  try {
    const parsed = new URL(cleaned);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    parsed.hash = '';
    const pathname = parsed.pathname.replace(/\/+$/, '') || '/';
    return `${parsed.protocol.toLowerCase()}//${parsed.host.toLowerCase()}${pathname}${parsed.search}`;
  } catch {
    return null;
  }
}

export function collectTrustedUrls(messages: Message[]): Set<string> {
  const trusted = new Set<string>();

  const addUrl = (candidate: unknown) => {
    const norm = normalizeUrlForTrustCheck(candidate);
    if (norm) trusted.add(norm);
  };

  for (const msg of messages) {
    if (msg.role === 'user' && typeof msg.content === 'string') {
      const matches = msg.content.match(URL_IN_TEXT_RE) || [];
      for (const match of matches) {
        addUrl(match);
      }
    } else if (msg.role === 'tool' && (msg.name === 'search_web' || msg.name === 'reverse_image_search')) {
      try {
        const parsed = JSON.parse(msg.content);
        if (parsed && typeof parsed === 'object') {
          if (Array.isArray(parsed.results)) {
            for (const item of parsed.results) {
              if (item && typeof item === 'object') addUrl((item as Record<string, unknown>).url);
            }
          }
          for (const key of ['exactMatches', 'visualMatches', 'relatedSearches']) {
            const arr = (parsed as Record<string, unknown>)[key];
            if (Array.isArray(arr)) {
              for (const item of arr) {
                if (item && typeof item === 'object') addUrl((item as Record<string, unknown>).url);
              }
            }
          }
          if (Array.isArray(parsed.knowledgeGraph)) {
            for (const item of parsed.knowledgeGraph) {
              if (item && typeof item === 'object') {
                addUrl((item as Record<string, unknown>).link);
                addUrl((item as Record<string, unknown>).sourceLink);
              }
            }
          }
        }
      } catch {
        // Ignore unparseable tool output
      }
    }
  }

  return trusted;
}

export function isTrustedFetchUrl(rawUrl: unknown, messages: Message[]): boolean {
  const normalized = normalizeUrlForTrustCheck(rawUrl);
  if (!normalized) return false;
  return collectTrustedUrls(messages).has(normalized);
}

export function evaluateToolApprovalRequirement(
  call: ToolCall,
  messages: Message[],
  projectSourcesCount = 0,
): { required: boolean; reason?: string } {
  const toolName = call?.function?.name;
  if (!toolName) return { required: false };

  if (toolName === 'execute_code') {
    return { required: true, reason: 'Code execution requires your approval.' };
  }
  if (toolName === 'install_code_module') {
    return { required: true, reason: 'Installing packages requires your approval.' };
  }
  if (toolName === 'reverse_image_search') {
    return {
      required: true,
      reason: 'Uploads your local image to SerpApi / Google Lens for reverse search.',
    };
  }
  if (toolName === 'delete_memory') {
    return {
      required: true,
      reason: 'Permanently deleting a saved memory requires your approval.',
    };
  }
  if (toolName === 'add_memory') {
    const untrusted = hasUntrustedContext(messages, projectSourcesCount);
    if (untrusted.untrusted) {
      return {
        required: true,
        reason: `Saving a persistent memory while untrusted external content (${untrusted.reasons.join(', ')}) is present requires approval.`,
      };
    }
    return { required: false };
  }
  if (toolName === 'fetch_web_page') {
    const targetUrl = call.function.arguments?.url;
    if (!isTrustedFetchUrl(targetUrl, messages)) {
      return {
        required: true,
        reason: 'This URL was generated by the model rather than provided by you or returned by web search.',
      };
    }
    return { required: false };
  }
  return { required: false };
}

export function getApprovalToolCallOccurrenceIndex(assistantMessage: Message, targetCallIndex: number): number {
  const calls = assistantMessage.tool_calls ?? [];
  const targetCall = calls[targetCallIndex];
  if (!targetCall) return -1;
  let occurrence = 0;
  for (let i = 0; i < targetCallIndex; i++) {
    if (calls[i]?.function?.name === targetCall.function.name) {
      occurrence++;
    }
  }
  return occurrence;
}

export function getToolCallResolutionMessage(
  messages: Message[],
  assistantMessage: Message,
  callIndex: number,
): Message | undefined {
  const call = assistantMessage.tool_calls?.[callIndex];
  if (!call) return undefined;
  const assistantIndex = messages.findIndex(msg => msg.id === assistantMessage.id);
  if (assistantIndex < 0) return undefined;

  const occurrenceIndex = getApprovalToolCallOccurrenceIndex(assistantMessage, callIndex);
  if (occurrenceIndex < 0) return undefined;

  const matchingToolMessages = messages.slice(assistantIndex + 1).filter(
    msg =>
      msg.role === 'tool' &&
      msg.name === call.function.name &&
      (!assistantMessage.workflowId || !msg.workflowId || msg.workflowId === assistantMessage.workflowId),
  );

  return matchingToolMessages[occurrenceIndex];
}

function isToolResolutionRunning(message: Message | undefined): boolean {
  if (!message || message.role !== 'tool') return false;
  try {
    const parsed = JSON.parse(message.content);
    return Boolean(parsed && typeof parsed === 'object' && (parsed as Record<string, unknown>).running === true);
  } catch {
    return false;
  }
}

export function getPendingApprovalCalls(messages: Message[], projectSourcesCount = 0): PendingApprovalCall[] {
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index];
    if (message.role === 'user') return [];
    if (message.role !== 'assistant' || !message.tool_calls?.length) continue;

    for (let callIndex = 0; callIndex < message.tool_calls.length; callIndex++) {
      const call = message.tool_calls[callIndex];
      const resolution = getToolCallResolutionMessage(messages, message, callIndex);
      if (resolution) {
        if (isToolResolutionRunning(resolution)) {
          // A tool call is currently running; do not surface later approval cards yet.
          return [];
        }
        continue;
      }

      if (call.function.name === 'ask_user') {
        // Paused waiting for ask_user; do not surface later approval cards yet.
        return [];
      }

      const decision = evaluateToolApprovalRequirement(call, messages, projectSourcesCount);
      if (decision.required) {
        return [
          {
            assistantMessage: message,
            call,
            callIndex,
            toolName: call.function.name,
            reason: decision.reason,
          },
        ];
      }

      // First unstarted call does not require approval (queued to run next).
      return [];
    }

    // Only inspect the most recent assistant message with tool calls
    break;
  }
  return [];
}

export function hasUntrustedContext(messages: Message[], projectSourcesCount = 0): { untrusted: boolean; reasons: string[] } {
  const reasons: string[] = [];
  if (projectSourcesCount > 0) {
    reasons.push('project sources');
  }

  let hasWebContent = false;
  let hasUploadedFiles = false;

  for (const msg of messages) {
    if (msg.role === 'tool' && msg.name && UNTRUSTED_TOOL_NAMES.has(msg.name)) {
      if (
        msg.name === 'fetch_web_page' ||
        msg.name === 'search_web' ||
        msg.name === 'get_wikipedia_summary' ||
        msg.name === 'reverse_image_search' ||
        msg.name === 'search_3d_models'
      ) {
        hasWebContent = true;
      } else {
        hasUploadedFiles = true;
      }
    }
    if (msg.attachedFiles?.length || msg.stagedFiles?.length || msg.hiddenContext) {
      hasUploadedFiles = true;
    }
  }

  if (hasWebContent) reasons.push('fetched web content');
  if (hasUploadedFiles) reasons.push('uploaded files');

  return { untrusted: reasons.length > 0, reasons };
}

export function getPackageRegistryUrl(language: string, packageSpec: string): string {
  const normalizedLang = (language || '').trim().toLowerCase();
  const spec = (packageSpec || '').trim();
  if (normalizedLang === 'python') {
    const base = spec.split(/[\[\s=<>!~]/, 1)[0] || spec;
    return `https://pypi.org/project/${encodeURIComponent(base)}/`;
  }
  if (normalizedLang === 'javascript') {
    let base = spec;
    if (spec.startsWith('@')) {
      const slash = spec.indexOf('/');
      const at = slash > 0 ? spec.indexOf('@', slash + 1) : -1;
      base = at > 0 ? spec.slice(0, at) : spec;
    } else {
      const at = spec.indexOf('@');
      base = at > 0 ? spec.slice(0, at) : spec;
    }
    return `https://www.npmjs.com/package/${base}`;
  }
  return '';
}

export interface CodeRiskSignal {
  id: 'package_manager' | 'subprocess' | 'network' | 'external_path';
  label: string;
}

export function analyzeCodeRisks(language: string, code: string): CodeRiskSignal[] {
  const source = String(code || '');
  if (!source.trim()) return [];

  const lang = (language || '').trim().toLowerCase();
  const signals: CodeRiskSignal[] = [];

  const hasPackageManager =
    /\b(pip|pip3|uv|poetry|conda)\b[^\n]*\b(install|download|wheel)\b/i.test(source) ||
    /["']pip["']\s*,\s*["']install["']/i.test(source) ||
    /\b(npm|npx|yarn|pnpm)\b[^\n]*\b(install|add|i)\b/i.test(source);
  if (hasPackageManager) {
    signals.push({ id: 'package_manager', label: 'Package manager' });
  }

  const hasSubprocess =
    lang === 'javascript'
      ? /\b(child_process|execSync|spawnSync|execFile|execFileSync)\b/.test(source)
      : /\b(subprocess|os\.system|os\.popen|os\.exec[lv]|pty\.spawn)\b/.test(source);
  if (hasSubprocess) {
    signals.push({ id: 'subprocess', label: 'Subprocess / shell' });
  }

  const hasNetwork =
    /\b(urllib|requests|httpx|aiohttp|http\.client|socket|ftplib|smtplib|websocket|axios)\b/.test(source) ||
    /\bfetch\s*\(/.test(source) ||
    /https?:\/\/[^\s'"]+/.test(source);
  if (hasNetwork) {
    signals.push({ id: 'network', label: 'Network access' });
  }

  const hasExternalPath =
    /['"`](\/(?:tmp|etc|var|usr|home|Users|root|opt)\/|[A-Za-z]:\\|~\/|\.\.[/\\])/.test(source);
  if (hasExternalPath) {
    signals.push({ id: 'external_path', label: 'External file path' });
  }

  return signals;
}

