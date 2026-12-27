import { ollamaService } from './ollama.service';
import type { ConversationFileEntry } from '../utils/conversation-files';

export const PYODIDE_VERSION = '314.0.8';
export const PYODIDE_CDN_BASE = `https://cdn.jsdelivr.net/pyodide/v${PYODIDE_VERSION}/full/`;

const DEFAULT_TIMEOUT_SECONDS = 10;
const MAX_TIMEOUT_SECONDS = 30;
const PYODIDE_BOOT_TIMEOUT_MS = 120_000;
const MAX_CODE_LENGTH = 256 * 1024;
const MAX_OUTPUT_CHARS_PER_STREAM = 1024 * 1024;
const TRUNCATION_NOTICE = '\n... [output truncated: exceeded 1 MB limit]\n';

const SENSITIVE_EXACT_NAMES = new Set([
  '.env',
  '.npmrc',
  '.pypirc',
  '.netrc',
  'id_rsa',
  'id_ed25519',
  'id_ecdsa',
  'id_dsa',
  'credentials.json',
  'secrets.json',
]);
const SENSITIVE_SUFFIXES = new Set(['.pem', '.key', '.p12', '.pfx', '.jks', '.kdbx']);

export interface WasmMountedFileInfo {
  fileName: string;
  originalName: string;
  path: string;
  sizeBytes: number;
}

export interface WasmCodeExecutionResult {
  language: string;
  stdout: string;
  stderr: string;
  exit_code: number | null;
  success: boolean;
  error: string | null;
  duration_ms: number;
  sandbox: 'wasm';
  mounted_files?: WasmMountedFileInfo[];
  running?: boolean;
}

interface MountedFilePayload {
  safeName: string;
  bytes: Uint8Array;
  info: WasmMountedFileInfo;
}

export function isSensitiveMountedFilename(filename: string): boolean {
  const base = String(filename || '')
    .split(/[\\/]/)
    .pop()
    ?.trim()
    .toLowerCase() ?? '';
  if (!base) return false;
  if (SENSITIVE_EXACT_NAMES.has(base) || base.startsWith('.env.')) return true;
  const dotIdx = base.lastIndexOf('.');
  if (dotIdx >= 0) {
    return SENSITIVE_SUFFIXES.has(base.slice(dotIdx));
  }
  return false;
}

function sanitizeMountedName(name: string, usedNames: Set<string>): string {
  const base = String(name || 'file')
    .split(/[\\/]/)
    .pop()
    ?.replace(/[^A-Za-z0-9._ -]+/g, '_')
    .trim() || 'file';

  let candidate = base;
  if (usedNames.has(candidate.toLowerCase())) {
    const dotIdx = base.lastIndexOf('.');
    const stem = dotIdx > 0 ? base.slice(0, dotIdx) : base;
    const ext = dotIdx > 0 ? base.slice(dotIdx) : '';
    let n = 2;
    while (usedNames.has(`${stem}_${n}${ext}`.toLowerCase())) {
      n++;
    }
    candidate = `${stem}_${n}${ext}`;
  }
  usedNames.add(candidate.toLowerCase());
  return candidate;
}

function normalizeTimeoutSeconds(raw: unknown): number {
  if (raw === undefined || raw === null) return DEFAULT_TIMEOUT_SECONDS;
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) {
    throw new Error('timeout_seconds must be a finite number greater than zero.');
  }
  return Math.min(raw, MAX_TIMEOUT_SECONDS);
}

export function buildPythonWorkerSource(pyodideBaseUrl: string): string {
  return `
const PYODIDE_BASE = ${JSON.stringify(pyodideBaseUrl)};

function emit(msg) {
  self.postMessage(msg);
}

function disableNetworkApis() {
  const blocked = () => {
    throw new Error('Network access is disabled inside the Browser WASM sandbox.');
  };
  try { Object.defineProperty(self, 'fetch', { value: blocked, writable: false, configurable: false }); } catch {}
  try { Object.defineProperty(self, 'XMLHttpRequest', { value: function () { blocked(); }, writable: false, configurable: false }); } catch {}
  try { Object.defineProperty(self, 'WebSocket', { value: function () { blocked(); }, writable: false, configurable: false }); } catch {}
  try { Object.defineProperty(self, 'EventSource', { value: function () { blocked(); }, writable: false, configurable: false }); } catch {}
  try { Object.defineProperty(self, 'importScripts', { value: blocked, writable: false, configurable: false }); } catch {}
  try { Object.defineProperty(self, 'BroadcastChannel', { value: function () { blocked(); }, writable: false, configurable: false }); } catch {}
}

self.onmessage = async (event) => {
  const { code, mountedFiles } = event.data;
  try {
    importScripts(PYODIDE_BASE + 'pyodide.js');
    const pyodide = await loadPyodide({
      indexURL: PYODIDE_BASE,
      stdout: (text) => emit({ type: 'output', stream: 'stdout', text: String(text) + '\\n' }),
      stderr: (text) => emit({ type: 'output', stream: 'stderr', text: String(text) + '\\n' }),
    });

    // Load prebuilt Pyodide scientific packages (numpy, pandas, scipy, etc.) referenced by imports.
    await pyodide.loadPackagesFromImports(code);

    // Mount read-only input files into /workspace/inputs/ (and symlink /inputs -> /workspace/inputs for convenience)
    pyodide.FS.mkdirTree('/workspace/inputs');
    try {
      pyodide.FS.symlink('/workspace/inputs', '/inputs');
    } catch {}
    for (const file of mountedFiles || []) {
      const target = '/workspace/inputs/' + file.safeName;
      pyodide.FS.writeFile(target, new Uint8Array(file.bytes));
      try {
        pyodide.FS.chmod(target, 0o444);
      } catch {}
    }

    // Lock down all browser network APIs before executing untrusted user/LLM Python code.
    disableNetworkApis();

    emit({ type: 'ready' });

    pyodide.globals.set('__localmind_user_code__', code);
    const runnerScript = [
      'import os, sys, traceback',
      'os.chdir("/workspace")',
      '__lm_exit_code__ = 0',
      'try:',
      '    exec(compile(__localmind_user_code__, "main.py", "exec"), {"__name__": "__main__", "__file__": "/workspace/main.py"})',
      'except SystemExit as _e:',
      '    if isinstance(_e.code, int):',
      '        __lm_exit_code__ = _e.code',
      '    elif _e.code is None:',
      '        __lm_exit_code__ = 0',
      '    else:',
      '        print(_e.code, file=sys.stderr)',
      '        __lm_exit_code__ = 1',
      'except BaseException:',
      '    traceback.print_exc()',
      '    __lm_exit_code__ = 1',
      '__lm_exit_code__',
    ].join('\\n');

    const exitCode = Number(await pyodide.runPythonAsync(runnerScript));
    emit({ type: 'complete', exitCode: Number.isFinite(exitCode) ? exitCode : 0 });
  } catch (err) {
    const detail = err && err.message ? String(err.message) : String(err);
    emit({ type: 'output', stream: 'stderr', text: detail + '\\n' });
    emit({ type: 'complete', exitCode: 1, error: detail });
  }
};
`;
}

export function buildJavaScriptWorkerSource(userCode: string, mountedFiles: Array<{ safeName: string; bytes: number[] }>): string {
  const serializedFiles = JSON.stringify(mountedFiles);
  return `
(async () => {
  const __post = self.postMessage.bind(self);

  const __blocked = (apiName) => () => {
    throw new Error(apiName + ' is disabled inside the Browser WASM sandbox.');
  };
  for (const name of ['fetch', 'XMLHttpRequest', 'WebSocket', 'EventSource', 'importScripts', 'BroadcastChannel']) {
    try {
      Object.defineProperty(self, name, { value: __blocked(name), writable: false, configurable: false });
    } catch {}
  }
  try { Object.defineProperty(self, 'indexedDB', { value: undefined, writable: false, configurable: false }); } catch {}
  try { Object.defineProperty(self, 'caches', { value: undefined, writable: false, configurable: false }); } catch {}

  const __formatArg = (val) => {
    if (typeof val === 'string') return val;
    if (val instanceof Error) return val.stack || val.message;
    try { return JSON.stringify(val); } catch { return String(val); }
  };

  const __write = (stream, args) => {
    __post({ type: 'output', stream, text: args.map(__formatArg).join(' ') + '\\n' });
  };

  console.log = (...args) => __write('stdout', args);
  console.info = (...args) => __write('stdout', args);
  console.debug = (...args) => __write('stdout', args);
  console.warn = (...args) => __write('stderr', args);
  console.error = (...args) => __write('stderr', args);

  const __rawFiles = ${serializedFiles};
  const __inputMap = new Map();
  for (const f of __rawFiles) {
    __inputMap.set(f.safeName, new Uint8Array(f.bytes));
  }
  globalThis.INPUT_FILES = __inputMap;
  globalThis.readInputFile = (name, encoding = 'utf-8') => {
    const cleaned = String(name || '').replace(/^\\.?\\/?inputs\\//, '');
    const data = __inputMap.get(cleaned);
    if (!data) throw new Error('Mounted input file not found: ' + name);
    if (encoding === 'binary') return new Uint8Array(data);
    return new TextDecoder(encoding).decode(data);
  };

  __post({ type: 'ready' });

  try {
${userCode}
    __post({ type: 'complete', exitCode: 0 });
  } catch (err) {
    const msg = err && err.stack ? String(err.stack) : String(err);
    __post({ type: 'output', stream: 'stderr', text: msg + '\\n' });
    __post({ type: 'complete', exitCode: 1 });
  }
})();
`;
}

export class WasmCodeExecutionService {
  isSupported(): boolean {
    return typeof Worker !== 'undefined' && typeof Blob !== 'undefined' && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function';
  }

  private async fetchMountedFiles(
    entries: ConversationFileEntry[],
    signal?: AbortSignal,
  ): Promise<MountedFilePayload[]> {
    const results: MountedFilePayload[] = [];
    const usedNames = new Set<string>();
    const origin = ollamaService.proxyUrl.replace(/\/api\/?$/, '');

    for (const entry of entries) {
      if (isSensitiveMountedFilename(entry.originalName) || isSensitiveMountedFilename(entry.fileName)) {
        throw new Error(`Mounting sensitive file "${entry.originalName || entry.fileName}" is blocked by default.`);
      }
      const fileUrl = entry.fileUrl.startsWith('http') ? entry.fileUrl : `${origin}${entry.fileUrl}`;
      const response = await fetch(fileUrl, { signal });
      if (!response.ok) {
        throw new Error(`Failed to load attached file "${entry.originalName}" (${response.status}).`);
      }
      const buffer = await response.arrayBuffer();
      const safeName = sanitizeMountedName(entry.originalName || entry.fileName, usedNames);
      results.push({
        safeName,
        bytes: new Uint8Array(buffer),
        info: {
          fileName: entry.fileName,
          originalName: entry.originalName,
          path: `inputs/${safeName}`,
          sizeBytes: buffer.byteLength,
        },
      });
    }

    return results;
  }

  async execute(params: {
    language: string;
    code: string;
    timeoutSeconds?: number;
    mountedEntries?: ConversationFileEntry[];
    signal?: AbortSignal;
    onProgress?: (progress: WasmCodeExecutionResult) => void;
  }): Promise<WasmCodeExecutionResult> {
    const language = String(params.language || '').trim().toLowerCase();
    if (language !== 'python' && language !== 'javascript') {
      throw new Error(`Unsupported language "${params.language}". Supported languages: python, javascript.`);
    }
    const code = String(params.code || '');
    if (!code.trim()) {
      throw new Error('code must be a non-empty string.');
    }
    if (code.length > MAX_CODE_LENGTH) {
      throw new Error(`code must be at most ${MAX_CODE_LENGTH} characters.`);
    }
    if (!this.isSupported()) {
      throw new Error('Browser Web Worker WASM sandbox is unavailable in this environment.');
    }

    const timeoutSeconds = normalizeTimeoutSeconds(params.timeoutSeconds);
    const mountedPayloads = params.mountedEntries?.length
      ? await this.fetchMountedFiles(params.mountedEntries, params.signal)
      : [];
    const mountedFilesMeta = mountedPayloads.map(item => item.info);

    const startedAt = performance.now();
    const output: WasmCodeExecutionResult = {
      language,
      stdout: '',
      stderr: '',
      exit_code: null,
      success: false,
      error: null,
      duration_ms: 0,
      sandbox: 'wasm',
      ...(mountedFilesMeta.length > 0 ? { mounted_files: mountedFilesMeta } : {}),
      running: true,
    };
    params.onProgress?.({ ...output });

    const truncated = { stdout: false, stderr: false };
    const appendOutput = (stream: 'stdout' | 'stderr', text: string) => {
      if (truncated[stream] || !text) return;
      const remaining = MAX_OUTPUT_CHARS_PER_STREAM - output[stream].length;
      if (remaining <= 0) {
        truncated[stream] = true;
        output[stream] += TRUNCATION_NOTICE;
      } else if (text.length > remaining) {
        output[stream] += text.slice(0, remaining) + TRUNCATION_NOTICE;
        truncated[stream] = true;
      } else {
        output[stream] += text;
      }
      params.onProgress?.({ ...output });
    };

    const workerSource =
      language === 'python'
        ? buildPythonWorkerSource(PYODIDE_CDN_BASE)
        : buildJavaScriptWorkerSource(
            code,
            mountedPayloads.map(item => ({ safeName: item.safeName, bytes: Array.from(item.bytes) })),
          );

    const blob = new Blob([workerSource], { type: 'application/javascript' });
    const workerUrl = URL.createObjectURL(blob);
    const worker = new Worker(workerUrl);

    return new Promise<WasmCodeExecutionResult>((resolve, reject) => {
      let settled = false;
      let bootTimer: ReturnType<typeof setTimeout> | null = null;
      let execTimer: ReturnType<typeof setTimeout> | null = null;

      const cleanup = () => {
        if (bootTimer) clearTimeout(bootTimer);
        if (execTimer) clearTimeout(execTimer);
        params.signal?.removeEventListener('abort', onAbort);
        try {
          worker.terminate();
        } catch {}
        URL.revokeObjectURL(workerUrl);
      };

      const finish = (finalResult: WasmCodeExecutionResult) => {
        if (settled) return;
        settled = true;
        cleanup();
        params.onProgress?.(finalResult);
        resolve(finalResult);
      };

      const onAbort = () => {
        if (settled) return;
        settled = true;
        cleanup();
        const abortErr = new Error('Code execution aborted.');
        abortErr.name = 'AbortError';
        reject(abortErr);
      };

      if (params.signal) {
        if (params.signal.aborted) {
          onAbort();
          return;
        }
        params.signal.addEventListener('abort', onAbort, { once: true });
      }

      const startExecTimeout = () => {
        if (bootTimer) {
          clearTimeout(bootTimer);
          bootTimer = null;
        }
        execTimer = setTimeout(() => {
          finish({
            ...output,
            exit_code: null,
            success: false,
            error: `Execution timed out after ${timeoutSeconds} seconds.`,
            duration_ms: Math.round(performance.now() - startedAt),
            running: false,
          });
        }, timeoutSeconds * 1000);
      };

      if (language === 'python') {
        bootTimer = setTimeout(() => {
          finish({
            ...output,
            exit_code: null,
            success: false,
            error: 'Pyodide WASM runtime initialization timed out. Check your internet connection for first-time download.',
            duration_ms: Math.round(performance.now() - startedAt),
            running: false,
          });
        }, PYODIDE_BOOT_TIMEOUT_MS);
      } else {
        startExecTimeout();
      }

      worker.onmessage = (event: MessageEvent) => {
        const msg = event.data;
        if (!msg || typeof msg !== 'object') return;
        if (msg.type === 'ready') {
          startExecTimeout();
        } else if (msg.type === 'output' && (msg.stream === 'stdout' || msg.stream === 'stderr')) {
          appendOutput(msg.stream, String(msg.text || ''));
        } else if (msg.type === 'complete') {
          const exitCode = typeof msg.exitCode === 'number' ? msg.exitCode : 0;
          finish({
            ...output,
            exit_code: exitCode,
            success: exitCode === 0,
            error: typeof msg.error === 'string' && msg.error ? msg.error : null,
            duration_ms: Math.round(performance.now() - startedAt),
            running: false,
          });
        }
      };

      worker.onerror = (event: ErrorEvent) => {
        const message = event.message || 'Browser WASM worker execution error.';
        appendOutput('stderr', `${message}\n`);
        finish({
          ...output,
          exit_code: 1,
          success: false,
          error: message,
          duration_ms: Math.round(performance.now() - startedAt),
          running: false,
        });
      };

      if (language === 'python') {
        const transferables = mountedPayloads.map(item => item.bytes.buffer);
        worker.postMessage(
          {
            code,
            mountedFiles: mountedPayloads.map(item => ({
              safeName: item.safeName,
              bytes: item.bytes.buffer,
            })),
          },
          transferables,
        );
      }
    });
  }
}

export const wasmCodeExecutionService = new WasmCodeExecutionService();
