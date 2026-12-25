import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';

let mockIdCounter = 0;
jest.mock('nanoid', () => ({ nanoid: () => `approval-id-${++mockIdCounter}` }));
jest.mock('./tools/generate-pdf.tool', () => ({
  generatePdfTool: {
    name: 'generate_pdf_report',
    description: 'mock pdf tool',
    parameters: { type: 'object', properties: {}, required: [] },
    execute: jest.fn(),
  },
}));
jest.mock('./alert.service', () => ({
  Alert: { error: jest.fn(), success: jest.fn() },
}));

import { settingsState } from './settings.service';
import { getOllamaToolsSchema } from './tools';
import { installCodeModuleTool } from './tools/install-code-module.tool';
import { chatService } from './chat.service';
import { ollamaService } from './ollama.service';
import { toolService } from './tool.service';
import state, { storeService } from '../store/store';
import { analyzeCodeRisks, getPendingApprovalCalls, hasUntrustedContext } from '../utils/tool-approval';
import type { Message, OllamaModel } from '../types/interfaces';

function sseStreamFromChunks(chunks: Array<Record<string, unknown>>): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(chunk)}\n\n`));
      }
      controller.close();
    },
  });
}

describe('Code execution & package install gating and approval flow', () => {
  const originalCodeExecEnabled = settingsState.codeExecutionEnabled;
  const originalSandboxMode = settingsState.codeExecutionSandboxMode;
  const originalAllowPkgInstall = settingsState.allowPackageInstall;
  const originalAutoInstallUpscaler = settingsState.autoInstallUpscaler;

  beforeEach(() => {
    settingsState.codeExecutionEnabled = true;
    settingsState.codeExecutionSandboxMode = 'wasm';
    settingsState.allowPackageInstall = false;
    settingsState.autoInstallUpscaler = false;
    state.activeConversationId = 'conv-approval';
    state.activeMessages = [];
    state.activeProjectId = null;
    state.activeProjectSources = [];
    state.isTemporaryChat = false;
  });

  afterEach(() => {
    settingsState.codeExecutionEnabled = originalCodeExecEnabled;
    settingsState.codeExecutionSandboxMode = originalSandboxMode;
    settingsState.allowPackageInstall = originalAllowPkgInstall;
    settingsState.autoInstallUpscaler = originalAutoInstallUpscaler;
    jest.restoreAllMocks();
  });

  it('gates install_code_module off by default and in wasm mode, and gates execute_code by settings', () => {
    const defaultNames = getOllamaToolsSchema().map(item => item.function.name);
    expect(defaultNames).toContain('execute_code');
    expect(defaultNames).not.toContain('install_code_module');

    // Even if allowPackageInstall is enabled, install_code_module stays hidden in Browser WASM mode
    settingsState.allowPackageInstall = true;
    const wasmNames = getOllamaToolsSchema().map(item => item.function.name);
    expect(wasmNames).not.toContain('install_code_module');

    // In auto/local mode with allowPackageInstall enabled, install_code_module is exposed
    settingsState.codeExecutionSandboxMode = 'auto';
    const optedInNames = getOllamaToolsSchema().map(item => item.function.name);
    expect(optedInNames).toContain('install_code_module');

    settingsState.codeExecutionEnabled = false;
    const disabledNames = getOllamaToolsSchema().map(item => item.function.name);
    expect(disabledNames).not.toContain('execute_code');
    expect(disabledNames).not.toContain('install_code_module');
  });

  it('rejects installCodeModuleTool without explicit approval before making network calls', async () => {
    const fetchSpy = jest.spyOn(globalThis, 'fetch');
    await expect(
      installCodeModuleTool.execute({ language: 'python', package: 'pytest' }, {}),
    ).rejects.toThrow(/explicit user approval/i);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('pauses chat workflow for user approval when execute_code is called and does not auto-execute', async () => {
    const model: OllamaModel = {
      model: 'qwen3:8b',
      label: 'qwen3:8b',
      capabilities: ['tools'],
      details: {},
      digest: 'sha256:1',
      formattedSize: '4 GB',
      modified_at: '',
      size: 0,
    };

    state.activeMessages = [
      { id: 'u1', conversationId: 'conv-approval', role: 'user', content: 'Run python', timestamp: 1 },
    ];

    jest.spyOn(storeService, 'commitMessageToDB').mockResolvedValue(undefined as any);
    const executeToolsSpy = jest.spyOn(toolService, 'executeToolCalls').mockResolvedValue([]);
    jest.spyOn(ollamaService, 'chat').mockResolvedValue(
      sseStreamFromChunks([
        {
          model: 'qwen3:8b',
          message: {
            role: 'assistant',
            content: '',
            tool_calls: [{ function: { name: 'execute_code', arguments: { language: 'python', code: 'print(2+2)' } } }],
          },
          done: true,
        },
      ]),
    );

    const onComplete = jest.fn();
    await chatService.executeWorkflow(model, 'off', onComplete, [model]);

    // Workflow must pause without calling toolService.executeToolCalls for execute_code
    expect(executeToolsSpy).not.toHaveBeenCalled();
    expect(onComplete).toHaveBeenCalledTimes(1);

    const pending = getPendingApprovalCalls(state.activeMessages);
    expect(pending).toHaveLength(1);
    expect(pending[0].toolName).toBe('execute_code');
  });

  it('records denial without executing and resumes workflow when user denies approval', async () => {
    const model: OllamaModel = {
      model: 'qwen3:8b',
      label: 'qwen3:8b',
      capabilities: ['tools'],
      details: {},
      digest: 'sha256:1',
      formattedSize: '4 GB',
      modified_at: '',
      size: 0,
    };

    const assistantMsg: Message = {
      id: 'a1',
      conversationId: 'conv-approval',
      role: 'assistant',
      content: '',
      timestamp: 2,
      workflowId: 'wf-1',
      tool_calls: [{ function: { name: 'execute_code', arguments: { language: 'python', code: 'print(1)' } } }],
    };
    state.activeMessages = [
      { id: 'u1', conversationId: 'conv-approval', role: 'user', content: 'Run python', timestamp: 1 },
      assistantMsg,
    ];

    jest.spyOn(storeService, 'commitMessageToDB').mockResolvedValue(undefined as any);
    const executeToolsSpy = jest.spyOn(toolService, 'executeToolCalls').mockResolvedValue([]);
    const workflowSpy = jest.spyOn(chatService, 'executeWorkflow').mockResolvedValue(undefined);

    await chatService.resolveToolApproval('a1', 0, false, model, 'off', jest.fn(), [model]);

    expect(executeToolsSpy).not.toHaveBeenCalled();
    expect(workflowSpy).toHaveBeenCalledTimes(1);
    const deniedToolMsg = state.activeMessages.find(m => m.role === 'tool' && m.name === 'execute_code');
    expect(deniedToolMsg).toBeDefined();
    expect(JSON.parse(deniedToolMsg!.content).denied).toBe(true);
    expect(getPendingApprovalCalls(state.activeMessages)).toHaveLength(0);
  });

  it('detects untrusted context from web tools, uploaded files, and project sources', () => {
    const clean = hasUntrustedContext([{ id: '1', role: 'user', content: '2+2', timestamp: 1 }], 0);
    expect(clean.untrusted).toBe(false);

    const dirty = hasUntrustedContext(
      [
        { id: '1', role: 'user', content: 'Check this', timestamp: 1, attachedFiles: [{ name: 'doc.pdf', size: 10, type: 'application/pdf' }] },
        { id: '2', role: 'tool', name: 'fetch_web_page', content: '{}', timestamp: 2 },
      ],
      2,
    );
    expect(dirty.untrusted).toBe(true);
    expect(dirty.reasons).toEqual(expect.arrayContaining(['project sources', 'fetched web content', 'uploaded files']));
  });

  it('tailors execute_code description based on sandbox mode and allowPackageInstall setting', () => {
    settingsState.codeExecutionSandboxMode = 'wasm';
    const wasmTool = getOllamaToolsSchema().find(item => item.function.name === 'execute_code');
    expect(wasmTool?.function.description).toMatch(/WebAssembly sandbox/i);
    expect(wasmTool?.function.description).toMatch(/Pyodide/i);

    settingsState.codeExecutionSandboxMode = 'auto';
    settingsState.allowPackageInstall = false;
    const offTool = getOllamaToolsSchema().find(item => item.function.name === 'execute_code');
    expect(offTool?.function.description).toMatch(/Package installation is disabled/i);
    expect(offTool?.function.description).toMatch(/Never attempt to run pip/i);
    expect(offTool?.function.description).not.toMatch(/Use install_code_module first/i);

    settingsState.allowPackageInstall = true;
    const onTool = getOllamaToolsSchema().find(item => item.function.name === 'execute_code');
    expect(onTool?.function.description).toMatch(/Use install_code_module first/i);
    expect(onTool?.function.description).toMatch(/never run pip/i);
  });

  it('detects risky patterns in code for approval card badges', () => {
    expect(analyzeCodeRisks('python', 'import math\nprint(math.sqrt(16))')).toEqual([]);

    const risky = analyzeCodeRisks(
      'python',
      [
        'import subprocess, requests',
        'subprocess.check_call([sys.executable, "-m", "pip", "install", "numpy"])',
        'open("/tmp/out.py", "w").write("hi")',
      ].join('\n'),
    );
    expect(risky.map(item => item.id)).toEqual(
      expect.arrayContaining(['package_manager', 'subprocess', 'network', 'external_path']),
    );
  });
});
