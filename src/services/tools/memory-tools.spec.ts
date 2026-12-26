import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';

let mockId = 0;
jest.mock('nanoid', () => ({ nanoid: () => `mem-test-${++mockId}` }));
jest.mock('./generate-pdf.tool', () => ({
  generatePdfTool: {
    name: 'generate_pdf_report',
    description: 'mock pdf tool',
    parameters: { type: 'object', properties: {}, required: [] },
    execute: jest.fn(),
  },
}));
jest.mock('../alert.service', () => ({
  Alert: { error: jest.fn(), success: jest.fn() },
}));

import { dbService } from '../database.service';
import { settingsState } from '../settings.service';
import { getOllamaToolsSchema } from './index';
import { updateMemoryTool } from './update-memory.tool';
import { deleteMemoryTool } from './delete-memory.tool';
import { evaluateToolApprovalRequirement, getPendingApprovalCalls, isApprovalRequiredTool } from '../../utils/tool-approval';
import { chatService } from '../chat.service';
import { ollamaService } from '../ollama.service';
import { toolService } from '../tool.service';
import state, { storeService } from '../../store/store';
import type { Message, OllamaModel } from '../../types/interfaces';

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

describe('update_memory and delete_memory tools', () => {
  const originalSaveMemories = settingsState.saveMemories;
  const originalBlockCloud = settingsState.blockLocalToolsOnCloud;

  beforeEach(() => {
    settingsState.saveMemories = true;
    settingsState.blockLocalToolsOnCloud = false;
    state.activeConversationId = 'conv-mem';
    state.activeMessages = [];
    state.activeProjectId = null;
    state.activeProjectSources = [];
    state.isTemporaryChat = false;
  });

  afterEach(() => {
    settingsState.saveMemories = originalSaveMemories;
    settingsState.blockLocalToolsOnCloud = originalBlockCloud;
    jest.restoreAllMocks();
  });

  it('updates an existing memory without requiring approval even with untrusted context', async () => {
    jest.spyOn(dbService, 'getMemory').mockResolvedValue({
      id: 'mem-1',
      content: 'Lives in Seattle',
      createdAt: 1000,
    });
    const updateSpy = jest.spyOn(dbService, 'updateMemory').mockResolvedValue({
      id: 'mem-1',
      content: 'Lives in Portland',
      createdAt: 1000,
    });

    const untrustedHistory: Message[] = [
      { id: 'u1', role: 'user', content: 'Update my city', timestamp: 1 },
      { id: 't1', role: 'tool', name: 'fetch_web_page', content: '{}', timestamp: 2 },
    ];
    expect(
      evaluateToolApprovalRequirement(
        { function: { name: 'update_memory', arguments: { id: 'mem-1', content: 'Lives in Portland' } } },
        untrustedHistory,
        2,
      ).required,
    ).toBe(false);

    const res = await updateMemoryTool.execute({ id: 'mem-1', content: 'Lives in Portland' });
    expect(updateSpy).toHaveBeenCalledWith('mem-1', 'Lives in Portland');
    expect(res).toEqual({
      success: true,
      previousContent: 'Lives in Seattle',
      memory: { id: 'mem-1', content: 'Lives in Portland', createdAt: 1000 },
    });
  });

  it('validates update_memory errors when disabled, missing args, or unknown ID', async () => {
    settingsState.saveMemories = false;
    await expect(updateMemoryTool.execute({ id: 'mem-1', content: 'New' })).rejects.toThrow(/disabled/i);

    settingsState.saveMemories = true;
    await expect(updateMemoryTool.execute({ id: '', content: 'New' })).rejects.toThrow(/ID is required/i);
    await expect(updateMemoryTool.execute({ id: 'mem-1', content: '  ' })).rejects.toThrow(/cannot be empty/i);

    jest.spyOn(dbService, 'getMemory').mockResolvedValue(undefined);
    await expect(updateMemoryTool.execute({ id: 'missing', content: 'New' })).rejects.toThrow(/not found/i);
  });

  it('always requires explicit user approval for delete_memory and deletes once approved', async () => {
    expect(isApprovalRequiredTool('delete_memory')).toBe(true);
    const decision = evaluateToolApprovalRequirement(
      { function: { name: 'delete_memory', arguments: { id: 'mem-1' } } },
      [{ id: 'u1', role: 'user', content: 'Forget that', timestamp: 1 }],
      0,
    );
    expect(decision.required).toBe(true);

    // Direct execution without explicit approval must throw before touching DB
    const deleteSpy = jest.spyOn(dbService, 'deleteMemory').mockResolvedValue(undefined);
    await expect(deleteMemoryTool.execute({ id: 'mem-1' }, {})).rejects.toThrow(/explicit user approval/i);
    expect(deleteSpy).not.toHaveBeenCalled();

    jest.spyOn(dbService, 'getMemory').mockResolvedValue({
      id: 'mem-1',
      content: 'Old preference',
      createdAt: 1000,
    });
    const res = await deleteMemoryTool.execute({ id: 'mem-1' }, { approved: true });
    expect(deleteSpy).toHaveBeenCalledWith('mem-1');
    expect(res).toMatchObject({
      success: true,
      deletedId: 'mem-1',
      deletedContent: 'Old preference',
    });
  });

  it('pauses chat workflow for delete_memory approval and gates both tools by settings and cloud privacy', async () => {
    settingsState.saveMemories = false;
    const disabledNames = getOllamaToolsSchema().map(item => item.function.name);
    expect(disabledNames).not.toContain('update_memory');
    expect(disabledNames).not.toContain('delete_memory');

    settingsState.saveMemories = true;
    settingsState.blockLocalToolsOnCloud = true;
    const cloudNames = getOllamaToolsSchema({ isCloudModel: true }).map(item => item.function.name);
    expect(cloudNames).not.toContain('update_memory');
    expect(cloudNames).not.toContain('delete_memory');

    settingsState.blockLocalToolsOnCloud = false;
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
      { id: 'u1', conversationId: 'conv-mem', role: 'user', content: 'Delete my old memory', timestamp: 1 },
    ];
    jest.spyOn(storeService, 'commitMessageToDB').mockResolvedValue(undefined as any);
    const execSpy = jest.spyOn(toolService, 'executeToolCalls').mockResolvedValue([]);
    jest.spyOn(ollamaService, 'chat').mockResolvedValue(
      sseStreamFromChunks([
        {
          model: 'qwen3:8b',
          message: {
            role: 'assistant',
            content: '',
            tool_calls: [{ function: { name: 'delete_memory', arguments: { id: 'mem-1', reason: 'User requested removal' } } }],
          },
          done: true,
        },
      ]),
    );

    await chatService.executeWorkflow(model, 'off', jest.fn(), [model]);
    expect(execSpy).not.toHaveBeenCalled();

    const pending = getPendingApprovalCalls(state.activeMessages);
    expect(pending).toHaveLength(1);
    expect(pending[0].toolName).toBe('delete_memory');
  });
});
