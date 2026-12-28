import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';

let mockIdCounter = 0;
jest.mock('nanoid', () => ({ nanoid: () => `expand-test-${++mockIdCounter}` }));
jest.mock('./generate-pdf.tool', () => ({
  generatePdfTool: {
    name: 'generate_pdf',
    description: 'mock pdf tool',
    parameters: { type: 'object', properties: {}, required: [] },
    execute: jest.fn(),
  },
}));
jest.mock('../alert.service', () => ({
  Alert: { error: jest.fn(), success: jest.fn() },
}));

import { settingsState } from '../settings.service';
import {
  AVAILABLE_TOOLS,
  buildDeferredToolsCatalog,
  CLOUD_LOCAL_RESTRICTED_TOOLS,
  expandToolsTool,
  getActiveOllamaToolsSchema,
  getOllamaToolsSchema,
  resolveToolMetadata,
  TOOL_CATALOG_METADATA,
} from './index';
import { chatService } from '../chat.service';
import { ollamaService } from '../ollama.service';
import state, { storeService } from '../../store/store';
import { buildChatSystemPrompt, getExpandedToolNamesFromMessages } from '../../utils/system-prompt';
import { calculateContextUsage, estimateTextTokens } from '../../utils/context-window';
import { hasFileAnalysisTools } from '../../utils/conversation-files';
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

const toolModel: OllamaModel = {
  model: 'qwen3:8b',
  label: 'qwen3:8b',
  capabilities: ['tools'],
  details: {},
  digest: 'sha256:test',
  formattedSize: '5 GB',
  modified_at: '',
  size: 5_000_000_000,
  contextLength: 32768,
};

describe('Lazy tool schema loading (expand_tools)', () => {
  const savedSettings = {
    imageGenEnabled: settingsState.imageGenEnabled,
    upscalerEnabled: settingsState.upscalerEnabled,
    codeExecutionEnabled: settingsState.codeExecutionEnabled,
    pdfGenerationEnabled: settingsState.pdfGenerationEnabled,
    saveMemories: settingsState.saveMemories,
    readMemories: settingsState.readMemories,
    blockLocalToolsOnCloud: settingsState.blockLocalToolsOnCloud,
    instructions: [...settingsState.instructions],
  };

  beforeEach(() => {
    settingsState.imageGenEnabled = true;
    settingsState.upscalerEnabled = true;
    settingsState.codeExecutionEnabled = true;
    settingsState.pdfGenerationEnabled = true;
    settingsState.saveMemories = true;
    settingsState.readMemories = true;
    settingsState.blockLocalToolsOnCloud = false;
    settingsState.instructions = [];
    state.activeConversationId = 'conv-expand';
    state.activeMessages = [];
    state.activeProjectId = null;
    state.activeProjectSources = [];
    state.isTemporaryChat = false;
  });

  afterEach(() => {
    Object.assign(settingsState, savedSettings);
    settingsState.instructions = [...savedSettings.instructions];
    jest.restoreAllMocks();
  });

  it('classifies every registered tool with metadata and keeps baseline schema set minimal', () => {
    for (const tool of AVAILABLE_TOOLS) {
      expect(TOOL_CATALOG_METADATA[tool.name]).toBeDefined();
      const meta = resolveToolMetadata(tool);
      expect(meta.category).toBeTruthy();
      expect(meta.shortDescription.length).toBeGreaterThan(8);
      expect(meta.shortDescription.length).toBeLessThanOrEqual(110);
    }

    const fullSchemas = getOllamaToolsSchema({ isCloudModel: false });
    const activeSchemas = getActiveOllamaToolsSchema({ isCloudModel: false });
    expect(fullSchemas.length).toBeGreaterThanOrEqual(35);
    expect(activeSchemas.map(t => t.function.name)).toEqual(['expand_tools', 'search_web']);

    const fullChars = JSON.stringify(fullSchemas).length;
    const activeChars = JSON.stringify(activeSchemas).length;
    expect(activeChars).toBeLessThan(fullChars * 0.1);

    const catalog = buildDeferredToolsCatalog({ isCloudModel: false });
    expect(catalog).toContain('get_weather');
    expect(catalog).toContain('calculator');
    expect(catalog).not.toContain('- search_web:');
    expect(catalog).not.toContain('"properties"');

    const systemPrompt = buildChatSystemPrompt({
      hasTools: true,
      isCloudModel: false,
      readMemories: true,
      saveMemories: true,
      deferredToolsCatalog: catalog,
    })!;
    const totalBaselineTokens = estimateTextTokens(systemPrompt) + estimateTextTokens(JSON.stringify(activeSchemas));
    expect(totalBaselineTokens).toBeLessThan(2000);
  });

  it('excludes disabled and cloud-restricted tools from catalog, active schemas, and expand_tools', async () => {
    settingsState.imageGenEnabled = false;
    settingsState.codeExecutionEnabled = false;
    settingsState.saveMemories = false;

    const catalog = buildDeferredToolsCatalog({ isCloudModel: false });
    expect(catalog).not.toContain('generate_image');
    expect(catalog).not.toContain('execute_code');
    expect(catalog).not.toContain('add_memory');

    const active = getActiveOllamaToolsSchema({
      isCloudModel: false,
      expandedToolNames: ['generate_image', 'execute_code', 'calculator'],
    });
    expect(active.map(t => t.function.name)).toEqual(['expand_tools', 'search_web', 'calculator']);

    const disabledRes = await expandToolsTool.execute({ tools: ['generate_image', 'execute_code'] }, { isCloudModel: false });
    expect(disabledRes.expanded).toEqual([]);
    expect(disabledRes.unknown_tools).toEqual(['generate_image', 'execute_code']);
    expect(disabledRes.valid_tools).not.toContain('generate_image');
    expect(disabledRes.error).toMatch(/Unknown or disabled/i);

    // Cloud privacy restriction
    settingsState.blockLocalToolsOnCloud = true;
    const cloudCatalog = buildDeferredToolsCatalog({ isCloudModel: true });
    for (const restricted of CLOUD_LOCAL_RESTRICTED_TOOLS) {
      expect(cloudCatalog).not.toContain(`- ${restricted}:`);
    }
    const cloudRes = await expandToolsTool.execute({ tools: ['read_document', 'get_all_memories'] }, { isCloudModel: true });
    expect(cloudRes.expanded).toEqual([]);
    expect(cloudRes.unknown_tools).toEqual(['read_document', 'get_all_memories']);
  });

  it('supports expanding by exact names, categories, deduplication, and invalid name errors', async () => {
    const activeSet = new Set(['expand_tools', 'search_web']);

    // Expand by exact tool names
    const res1 = await expandToolsTool.execute(
      { tools: ['get_weather', 'calculator', 'get_weather'] },
      { isCloudModel: false, activeToolNames: activeSet },
    );
    expect(res1.expanded).toEqual(['get_weather', 'calculator']);
    expect(res1.already_active).toEqual([]);
    expect(res1.error).toBeUndefined();

    // Idempotent re-expansion of already-active tools
    activeSet.add('get_weather');
    activeSet.add('calculator');
    const res2 = await expandToolsTool.execute(
      { tools: ['get_weather', 'search_web'] },
      { isCloudModel: false, activeToolNames: activeSet },
    );
    expect(res2.expanded).toEqual([]);
    expect(res2.already_active).toEqual(['get_weather', 'search_web']);
    expect(res2.error).toBeUndefined();

    // Expand by category
    const resCat = await expandToolsTool.execute(
      { categories: ['places'] },
      { isCloudModel: false, activeToolNames: activeSet },
    );
    expect(resCat.expanded).toEqual(
      expect.arrayContaining(['get_user_latitude_and_longitude', 'search_nearby_places', 'search_place_by_query', 'render_map']),
    );

    // Unknown tool name returns corrective error with valid names
    const resBad = await expandToolsTool.execute(
      { tools: ['teleport_pizza'] },
      { isCloudModel: false, activeToolNames: activeSet },
    );
    expect(resBad.expanded).toEqual([]);
    expect(resBad.unknown_tools).toEqual(['teleport_pizza']);
    expect(resBad.valid_tools).toContain('calculator');
    expect(resBad.valid_categories).toContain('utilities');
    expect(resBad.error).toMatch(/teleport_pizza/);

    // Active schema preserves append-only order without duplicates
    const schemas = getActiveOllamaToolsSchema({
      isCloudModel: false,
      expandedToolNames: ['calculator', 'get_weather', 'calculator'],
    });
    expect(schemas.map(t => t.function.name)).toEqual(['expand_tools', 'search_web', 'calculator', 'get_weather']);
  });

  it('reconstructs expanded tool names post-compaction and resets on compaction summary', () => {
    const messages: Message[] = [
      { id: 'u1', role: 'user', content: 'Calc', timestamp: 1 },
      { id: 't1', role: 'tool', name: 'expand_tools', content: JSON.stringify({ expanded: ['calculator', 'get_weather'] }), timestamp: 2 },
      { id: 'a1', role: 'assistant', content: 'Done', timestamp: 3 },
    ];
    expect(getExpandedToolNamesFromMessages(messages)).toEqual(['calculator', 'get_weather']);

    const afterCompaction: Message[] = [
      ...messages,
      {
        id: 'c1',
        role: 'system',
        content: 'Summary of earlier turns',
        timestamp: 4,
        isCompactionSummary: true,
        compaction: {
          upToMessageId: 'a1',
          compactedMessageCount: 3,
          keptRecentMessageCount: 0,
          originalTokens: 5000,
          summaryTokens: 100,
          model: 'qwen3:8b',
          createdAt: 4,
          trigger: 'manual',
        },
      },
      { id: 'u2', role: 'user', content: 'Hi again', timestamp: 5 },
    ];
    expect(getExpandedToolNamesFromMessages(afterCompaction)).toEqual([]);
  });

  it('runs fresh greeting, follow-up, and deferred tool expansion end-to-end without leaking schemas into history', async () => {
    jest.spyOn(storeService, 'commitMessageToDB').mockResolvedValue(undefined as any);
    const chatSpy = jest
      .spyOn(ollamaService, 'chat')
      // Turn 1: fresh "hi"
      .mockResolvedValueOnce(
        sseStreamFromChunks([
          {
            model: 'qwen3:8b',
            message: { role: 'assistant', content: 'Hello! How can I help?' },
            prompt_eval_count: 1350,
            eval_count: 10,
            done: true,
          },
        ]),
      )
      // Turn 2: follow-up "how are you?"
      .mockResolvedValueOnce(
        sseStreamFromChunks([
          {
            model: 'qwen3:8b',
            message: { role: 'assistant', content: "I'm doing well, thanks!" },
            prompt_eval_count: 1380,
            eval_count: 12,
            done: true,
          },
        ]),
      )
      // Turn 3, Round 1: model calls expand_tools for calculator
      .mockResolvedValueOnce(
        sseStreamFromChunks([
          {
            model: 'qwen3:8b',
            message: {
              role: 'assistant',
              content: '',
              tool_calls: [{ function: { name: 'expand_tools', arguments: { tools: ['calculator'] } } }],
            },
            prompt_eval_count: 1410,
            eval_count: 18,
            done: true,
          },
        ]),
      )
      // Turn 3, Round 2: model calls calculator now that its schema is loaded
      .mockResolvedValueOnce(
        sseStreamFromChunks([
          {
            model: 'qwen3:8b',
            message: {
              role: 'assistant',
              content: '',
              tool_calls: [{ function: { name: 'calculator', arguments: { expression: '12 * 34' } } }],
            },
            prompt_eval_count: 1640,
            eval_count: 20,
            done: true,
          },
        ]),
      )
      // Turn 3, Round 3: final answer
      .mockResolvedValueOnce(
        sseStreamFromChunks([
          {
            model: 'qwen3:8b',
            message: { role: 'assistant', content: '12 × 34 = 408.' },
            prompt_eval_count: 1690,
            eval_count: 12,
            done: true,
          },
        ]),
      );

    // Turn 1: fresh "hi"
    state.activeMessages = [{ id: 'u1', conversationId: 'conv-expand', role: 'user', content: 'hi', timestamp: 1 }];
    await chatService.executeWorkflow(toolModel, 'off', jest.fn(), [toolModel]);

    const turn1Tools = chatSpy.mock.calls[0][3] ?? [];
    expect(turn1Tools.map((t: any) => t.function.name)).toEqual(['expand_tools', 'search_web']);
    const turn1Assistant = state.activeMessages.find(m => m.role === 'assistant');
    expect(turn1Assistant?.generationStats?.toolSchemaCount).toBe(2);

    // Turn 2: follow-up "how are you?"
    state.activeMessages = [
      ...state.activeMessages,
      { id: 'u2', conversationId: 'conv-expand', role: 'user', content: 'how are you?', timestamp: 2 },
    ];
    await chatService.executeWorkflow(toolModel, 'off', jest.fn(), [toolModel]);

    const turn2Tools = chatSpy.mock.calls[1][3] ?? [];
    expect(turn2Tools.map((t: any) => t.function.name)).toEqual(['expand_tools', 'search_web']);

    // Turn 3: deferred tool prompt
    state.activeMessages = [
      ...state.activeMessages,
      { id: 'u3', conversationId: 'conv-expand', role: 'user', content: 'What is 12 * 34?', timestamp: 3 },
    ];
    await chatService.executeWorkflow(toolModel, 'off', jest.fn(), [toolModel]);

    expect(chatSpy).toHaveBeenCalledTimes(5);
    const turn3Round1Tools = chatSpy.mock.calls[2][3] ?? [];
    const turn3Round2Tools = chatSpy.mock.calls[3][3] ?? [];
    const turn3Round3Tools = chatSpy.mock.calls[4][3] ?? [];
    expect(turn3Round1Tools.map((t: any) => t.function.name)).toEqual(['expand_tools', 'search_web']);
    expect(turn3Round2Tools.map((t: any) => t.function.name)).toEqual(['expand_tools', 'search_web', 'calculator']);
    expect(turn3Round3Tools.map((t: any) => t.function.name)).toEqual(['expand_tools', 'search_web', 'calculator']);

    // Verify calculator actually executed and returned 408
    const calcToolMsg = state.activeMessages.find(m => m.role === 'tool' && m.name === 'calculator');
    expect(calcToolMsg).toBeDefined();
    expect(JSON.parse(calcToolMsg!.content).result).toBe('408');

    // Verify NO full tool JSON schema was ever persisted in message history
    for (const msg of state.activeMessages) {
      expect(msg.content).not.toContain('"properties"');
      expect(msg.content).not.toContain('"required"');
    }

    // Verify context-window tracker matches the active outgoing payload
    const activeSchemas = getActiveOllamaToolsSchema({
      isCloudModel: false,
      expandedToolNames: getExpandedToolNamesFromMessages(state.activeMessages),
    });
    const systemPrompt = buildChatSystemPrompt({
      hasTools: true,
      isCloudModel: false,
      readMemories: true,
      saveMemories: true,
      deferredToolsCatalog: buildDeferredToolsCatalog({ isCloudModel: false }),
    });
    const ctx = calculateContextUsage({
      messages: state.activeMessages,
      selectedModel: toolModel,
      contextWindow: 32768,
      systemPromptText: systemPrompt,
      toolSchemas: activeSchemas,
      hasFileTools: hasFileAnalysisTools(getOllamaToolsSchema({ isCloudModel: false })),
    });
    expect(ctx.usedTokens).toBe(1702); // Exact from last Ollama turn (1690 + 12)
    expect(ctx.isEstimated).toBe(false);
    expect(ctx.baselineEstimateTokens).toBeLessThan(2200);
    expect(ctx.baselineEstimateTokens).toBeGreaterThan(1000);
  });

  it('handles invalid expand_tools requests gracefully and prevents infinite expand_tools loops', async () => {
    jest.spyOn(storeService, 'commitMessageToDB').mockResolvedValue(undefined as any);
    const chatSpy = jest
      .spyOn(ollamaService, 'chat')
      // Round 1: invalid tool name
      .mockResolvedValueOnce(
        sseStreamFromChunks([
          {
            model: 'qwen3:8b',
            message: {
              role: 'assistant',
              content: '',
              tool_calls: [{ function: { name: 'expand_tools', arguments: { tools: ['does_not_exist'] } } }],
            },
            done: true,
          },
        ]),
      )
      // Round 2: another invalid tool name (2nd consecutive no-op)
      .mockResolvedValueOnce(
        sseStreamFromChunks([
          {
            model: 'qwen3:8b',
            message: {
              role: 'assistant',
              content: '',
              tool_calls: [{ function: { name: 'expand_tools', arguments: { tools: ['still_fake'] } } }],
            },
            done: true,
          },
        ]),
      )
      // Round 3: expand_tools is now removed from active tools so model answers directly
      .mockResolvedValueOnce(
        sseStreamFromChunks([
          {
            model: 'qwen3:8b',
            message: { role: 'assistant', content: 'That tool is not available, so here is a direct answer.' },
            done: true,
          },
        ]),
      );

    state.activeMessages = [
      { id: 'u1', conversationId: 'conv-expand', role: 'user', content: 'Call does_not_exist tool', timestamp: 1 },
    ];
    await chatService.executeWorkflow(toolModel, 'off', jest.fn(), [toolModel]);

    expect(chatSpy).toHaveBeenCalledTimes(3);
    // Round 1 and 2 have expand_tools; Round 3 omits expand_tools after 2 consecutive no-ops
    expect((chatSpy.mock.calls[0][3] ?? []).map((t: any) => t.function.name)).toContain('expand_tools');
    expect((chatSpy.mock.calls[1][3] ?? []).map((t: any) => t.function.name)).toContain('expand_tools');
    expect((chatSpy.mock.calls[2][3] ?? []).map((t: any) => t.function.name)).not.toContain('expand_tools');

    const expandMsgs = state.activeMessages.filter(m => m.role === 'tool' && m.name === 'expand_tools');
    expect(expandMsgs).toHaveLength(2);
    expect(JSON.parse(expandMsgs[0].content).unknown_tools).toEqual(['does_not_exist']);
    expect(JSON.parse(expandMsgs[0].content).valid_tools).toContain('calculator');

    // Also verify expanding many tools in a single batch succeeds without any per-turn cap
    state.activeMessages = [
      { id: 'u2', conversationId: 'conv-expand', role: 'user', content: 'Expand many', timestamp: 10 },
    ];
    const toolsToExpand = ['calculator', 'get_weather', 'convert_units', 'get_world_time', 'get_country_info'];
    const batchCalls = toolsToExpand.map(name => ({
      function: { name: 'expand_tools', arguments: { tools: [name] } },
    }));
    chatSpy
      .mockResolvedValueOnce(
        sseStreamFromChunks([
          { model: 'qwen3:8b', message: { role: 'assistant', content: '', tool_calls: batchCalls }, done: true },
        ]),
      )
      .mockResolvedValueOnce(
        sseStreamFromChunks([
          { model: 'qwen3:8b', message: { role: 'assistant', content: 'Done.' }, done: true },
        ]),
      );

    await chatService.executeWorkflow(toolModel, 'off', jest.fn(), [toolModel]);
    const toolMsgs = state.activeMessages.filter(m => m.role === 'tool' && m.name === 'expand_tools');
    expect(toolMsgs).toHaveLength(toolsToExpand.length);
    for (const msg of toolMsgs) {
      expect(JSON.parse(msg.content).limit_reached).toBeUndefined();
    }
    const afterBatchTools = chatSpy.mock.calls[chatSpy.mock.calls.length - 1][3] ?? [];
    for (const name of toolsToExpand) {
      expect(afterBatchTools.map((t: any) => t.function.name)).toContain(name);
    }
  });
});
