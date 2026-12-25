import { afterEach, describe, expect, it, jest } from '@jest/globals';
import {
  PYODIDE_CDN_BASE,
  WasmCodeExecutionService,
  buildJavaScriptWorkerSource,
  buildPythonWorkerSource,
  isSensitiveMountedFilename,
} from './wasm-code-execution.service';

describe('WasmCodeExecutionService', () => {
  const originalWorker = (globalThis as any).Worker;
  const originalCreateObjectURL = URL.createObjectURL;
  const originalRevokeObjectURL = URL.revokeObjectURL;

  afterEach(() => {
    (globalThis as any).Worker = originalWorker;
    URL.createObjectURL = originalCreateObjectURL;
    URL.revokeObjectURL = originalRevokeObjectURL;
    jest.restoreAllMocks();
  });

  it('generates hardened Python Pyodide worker source with network lockdown and pinned CDN', () => {
    const src = buildPythonWorkerSource(PYODIDE_CDN_BASE);
    expect(src).toContain(PYODIDE_CDN_BASE);
    expect(src).toContain('loadPackagesFromImports');
    expect(src).toContain('disableNetworkApis()');
    expect(src).toContain("Object.defineProperty(self, 'fetch'");
    expect(src).toContain("Object.defineProperty(self, 'WebSocket'");
    expect(src).toContain('pyodide.FS.chmod(target, 0o444)');
  });

  it('generates hardened JavaScript worker source with network/storage APIs disabled and no eval()', () => {
    const src = buildJavaScriptWorkerSource('console.log(2 + 2);', []);
    expect(src).toContain("'fetch', 'XMLHttpRequest', 'WebSocket', 'EventSource', 'importScripts', 'BroadcastChannel'");
    expect(src).toContain("'indexedDB'");
    expect(src).toContain("'caches'");
    expect(src).not.toContain('new Function(');
    expect(src).not.toContain('eval(');
    expect(src).toContain('console.log(2 + 2);');
  });

  it('blocks sensitive mounted filenames by default', () => {
    expect(isSensitiveMountedFilename('.env')).toBe(true);
    expect(isSensitiveMountedFilename('.env.production')).toBe(true);
    expect(isSensitiveMountedFilename('id_rsa')).toBe(true);
    expect(isSensitiveMountedFilename('cert.pem')).toBe(true);
    expect(isSensitiveMountedFilename('sales.csv')).toBe(false);
  });

  it('executes via Web Worker, streams stdout/stderr, and terminates cleanly', async () => {
    let terminated = false;
    class MockWorker {
      onmessage: ((event: MessageEvent) => void) | null = null;
      onerror: ((event: ErrorEvent) => void) | null = null;
      constructor(_url: string) {
        setTimeout(() => {
          this.onmessage?.({ data: { type: 'ready' } } as MessageEvent);
          this.onmessage?.({ data: { type: 'output', stream: 'stdout', text: 'hello wasm\n' } } as MessageEvent);
          this.onmessage?.({ data: { type: 'complete', exitCode: 0 } } as MessageEvent);
        }, 0);
      }
      postMessage(_data: unknown) {}
      terminate() {
        terminated = true;
      }
    }

    (globalThis as any).Worker = MockWorker;
    URL.createObjectURL = jest.fn(() => 'blob:mock-worker');
    URL.revokeObjectURL = jest.fn();

    const service = new WasmCodeExecutionService();
    const progressEvents: any[] = [];
    const result = await service.execute({
      language: 'javascript',
      code: 'console.log("hello wasm");',
      onProgress: ev => progressEvents.push(ev),
    });

    expect(result.success).toBe(true);
    expect(result.sandbox).toBe('wasm');
    expect(result.exit_code).toBe(0);
    expect(result.stdout).toBe('hello wasm\n');
    expect(terminated).toBe(true);
    expect(progressEvents.length).toBeGreaterThanOrEqual(2);
  });

  it('terminates runaway worker on timeout', async () => {
    let terminated = false;
    class HangingWorker {
      onmessage: ((event: MessageEvent) => void) | null = null;
      onerror: ((event: ErrorEvent) => void) | null = null;
      constructor(_url: string) {}
      postMessage(_data: unknown) {}
      terminate() {
        terminated = true;
      }
    }

    (globalThis as any).Worker = HangingWorker;
    URL.createObjectURL = jest.fn(() => 'blob:mock-hang');
    URL.revokeObjectURL = jest.fn();

    const service = new WasmCodeExecutionService();
    const result = await service.execute({
      language: 'javascript',
      code: 'while (true) {}',
      timeoutSeconds: 0.05,
    });

    expect(result.success).toBe(false);
    expect(result.exit_code).toBeNull();
    expect(result.error).toMatch(/timed out/i);
    expect(terminated).toBe(true);
  });
});
