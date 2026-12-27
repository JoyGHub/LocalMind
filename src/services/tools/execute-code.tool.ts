import { ollamaService } from '../ollama.service';
import { settingsState } from '../settings.service';
import { wasmCodeExecutionService } from '../wasm-code-execution.service';
import { ConversationFileEntry, resolveConversationFile } from '../../utils/conversation-files';
import { ToolDefinition, ToolExecutionContext } from './tool.interface';

interface CodeExecutionResult {
  language: string;
  stdout: string;
  stderr: string;
  exit_code: number | null;
  success: boolean;
  error: string | null;
  duration_ms: number;
  mounted_files?: Array<{ fileName: string; originalName: string; path: string; sizeBytes: number }>;
  running?: boolean;
}

const executeCode = async (args: Record<string, unknown>, context?: ToolExecutionContext): Promise<CodeExecutionResult> => {
  const payload: Record<string, unknown> = {
    language: args.language,
    code: args.code,
    ...(args.timeout_seconds !== undefined ? { timeout_seconds: args.timeout_seconds } : {}),
    ...(settingsState.codeExecutionSandboxMode ? { sandbox_mode: settingsState.codeExecutionSandboxMode } : {}),
  };

  const resolvedEntries: ConversationFileEntry[] = [];
  if (Array.isArray(args.files) && args.files.length > 0) {
    const conversationFiles = context?.conversationFiles ?? [];
    const resolvedFiles: Array<{ file_id: string; original_name: string }> = [];
    for (const rawRef of args.files) {
      const ref = String(rawRef || '').trim();
      if (!ref) continue;
      const entry = resolveConversationFile(ref, conversationFiles);
      if (!entry) {
        throw new Error(`Attached file "${ref}" was not found in this conversation.`);
      }
      resolvedEntries.push(entry);
      resolvedFiles.push({ file_id: entry.fileName, original_name: entry.originalName });
    }
    if (resolvedFiles.length > 0) {
      payload.files = resolvedFiles;
    }
  }

  if (settingsState.codeExecutionSandboxMode === 'wasm' && wasmCodeExecutionService.isSupported()) {
    return wasmCodeExecutionService.execute({
      language: String(args.language ?? ''),
      code: String(args.code ?? ''),
      timeoutSeconds: typeof args.timeout_seconds === 'number' ? args.timeout_seconds : undefined,
      mountedEntries: resolvedEntries,
      signal: context?.signal,
      onProgress: context?.onProgress,
    });
  }

  // Backend supports auto / container / local modes; map wasm fallback to auto if Worker is unavailable.
  if (payload.sandbox_mode === 'wasm') {
    payload.sandbox_mode = 'auto';
  }

  const response = await fetch(`${ollamaService.proxyUrl}/tools/execute_code`, {
    method: 'POST',
    signal: context?.signal,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!response.ok) {
    const result = await response.json();
    throw new Error(result.error || `Code execution failed: ${response.statusText}`);
  }
  if (!response.body) throw new Error('Code execution response did not include a stream.');

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const output: CodeExecutionResult = {
    language: String(args.language),
    stdout: '',
    stderr: '',
    exit_code: null,
    success: false,
    error: null,
    duration_ms: 0,
    running: true,
  };
  let result: CodeExecutionResult | undefined;
  let buffer = '';

  const processLine = (line: string) => {
    if (!line.startsWith('data:')) return;
    const event = JSON.parse(line.slice(5).trimStart());

    if (event.type === 'started') {
      context?.onProgress?.({ ...output });
    } else if (event.type === 'output' && (event.stream === 'stdout' || event.stream === 'stderr')) {
      const streamKey: 'stdout' | 'stderr' = event.stream;
      output[streamKey] += String(event.text || '');
      context?.onProgress?.({ ...output });
    } else if (event.type === 'complete' && event.result && typeof event.result === 'object') {
      result = { ...event.result, running: false } as CodeExecutionResult;
      context?.onProgress?.(result);
    } else {
      throw new Error('Code execution returned an invalid stream event.');
    }
  };

  try {
    while (true) {
      const { done, value } = await reader.read();
      buffer += decoder.decode(value, { stream: !done });
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? '';
      for (const line of lines) processLine(line);
      if (done) {
        if (buffer) processLine(buffer);
        break;
      }
    }
  } finally {
    reader.releaseLock();
  }

  if (!result) throw new Error('Code execution stream ended without a final result.');
  return result;
};

export function validateExecuteCodeArgs(rawArgs: Record<string, unknown> | undefined): { valid: boolean; error?: string } {
  const language = String(rawArgs?.language ?? '').trim().toLowerCase();
  if (language !== 'python' && language !== 'javascript') {
    return {
      valid: false,
      error: `Unsupported language "${String(rawArgs?.language ?? '')}". Set language to "python" or "javascript".`,
    };
  }
  const code = typeof rawArgs?.code === 'string' ? rawArgs.code : '';
  if (!code.trim()) {
    return {
      valid: false,
      error: 'code must be a non-empty string.',
    };
  }
  return { valid: true };
}

export const executeCodeTool: ToolDefinition = {
  name: 'execute_code',
  description:
    'Run a short Python or JavaScript code snippet and inspect its stdout, stderr, exit code, and errors. Use this to calculate, test, verify, debug code, or analyze attached files with custom scripts (pass files: ["file_1", ...] to mount read-only copies under ./inputs/<filename> in working directory /workspace). Set language exactly to "python" or "javascript". Use install_code_module first when a package is missing. Each run starts in a fresh temporary working directory.',
  parameters: {
    type: 'object',
    properties: {
      language: {
        type: 'string',
        description: 'Programming language to run.',
        enum: ['python', 'javascript'],
      },
      code: { type: 'string', description: 'Complete source code to execute.' },
      timeout_seconds: {
        type: 'number',
        description: 'Optional execution timeout in seconds (defaults to 10; maximum 30).',
      },
      files: {
        type: 'array',
        description: 'Optional list of attached file IDs or names (e.g., ["file_1", "sales.csv"], max 5) copied read-only into ./inputs/ for the script to analyze.',
        items: { type: 'string' },
      },
    },
    required: ['language', 'code'],
  },
  execute: async (args, context) => executeCode(args, context),
};
