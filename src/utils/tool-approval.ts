import type { Message, ToolCall } from '../types/interfaces';

export const APPROVAL_REQUIRED_TOOLS = new Set(['execute_code', 'install_code_module']);

export const isApprovalRequiredTool = (toolName: string): boolean => APPROVAL_REQUIRED_TOOLS.has(toolName);

export interface PendingApprovalCall {
  assistantMessage: Message;
  call: ToolCall;
  callIndex: number;
  toolName: string;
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
]);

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

export function getPendingApprovalCalls(messages: Message[]): PendingApprovalCall[] {
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index];
    if (message.role !== 'assistant' || !message.tool_calls?.length) continue;

    const pending: PendingApprovalCall[] = [];
    message.tool_calls.forEach((call, callIndex) => {
      if (!isApprovalRequiredTool(call.function.name)) return;
      if (!getToolCallResolutionMessage(messages, message, callIndex)) {
        pending.push({
          assistantMessage: message,
          call,
          callIndex,
          toolName: call.function.name,
        });
      }
    });

    if (pending.length > 0) {
      return pending;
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
      if (msg.name === 'fetch_web_page' || msg.name === 'search_web' || msg.name === 'get_wikipedia_summary' || msg.name === 'reverse_image_search') {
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

