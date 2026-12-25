import { afterEach, describe, expect, it, jest } from '@jest/globals';

const mockState: any = {
  activeConversationId: 'conv-1',
  isTemporaryChat: false,
  isCompacting: false,
  activeMessages: [],
};

jest.mock('../store/store', () => ({
  __esModule: true,
  default: mockState,
  storeService: {
    pushMessageToUI: jest.fn((msg: any) => {
      mockState.activeMessages = [...mockState.activeMessages, msg];
    }),
    commitMessageToDB: jest.fn(async () => {}),
    removeMessagesFrom: jest.fn(async (ids: string[]) => {
      const idSet = new Set(ids);
      mockState.activeMessages = mockState.activeMessages.filter((msg: any) => !idSet.has(msg.id));
    }),
  },
}));

let idSeq = 0;
jest.mock('nanoid', () => ({ nanoid: () => `compact-id-${++idSeq}` }));

const mockSettingsState: any = {
  contextWindow: 8192,
  top_p: 0.9,
  top_k: 40,
  compactionModel: '',
};
jest.mock('./settings.service', () => ({
  settingsState: mockSettingsState,
}));

jest.mock('./cloud-pricing.service', () => ({
  cloudPricingService: {
    resolvePricingForModel: jest.fn(() => ({
      model: 'deepseek-v3.1',
      inputPerMillion: 1,
      cachedInputPerMillion: 0.25,
      outputPerMillion: 2,
      source: 'bundled',
      updatedAt: '2026-01-01T00:00:00Z',
    })),
    scheduleBalanceRefresh: jest.fn(),
  },
}));

import { storeService } from '../store/store';
import type { Message, OllamaModel } from '../types/interfaces';
import { cloudPricingService } from './cloud-pricing.service';
import { CompactionService } from './compaction.service';
import { ollamaService } from './ollama.service';

const localModel: OllamaModel = {
  details: {},
  digest: 'sha256:local',
  formattedSize: '5.2 GB',
  label: 'qwen3:8b | 5.2 GB',
  model: 'qwen3:8b',
  modified_at: '2026-01-01T00:00:00Z',
  size: 5_200_000_000,
  capabilities: ['tools'],
  contextLength: 32768,
};

const cloudModel: OllamaModel = {
  ...localModel,
  model: 'deepseek-v3.1:cloud',
  label: 'deepseek-v3.1:cloud | Cloud',
  formattedSize: 'Cloud',
  isCloud: true,
};

function makeSseStream(events: any[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode(events.map(e => `data: ${JSON.stringify(e)}\n\n`).join('')));
      controller.close();
    },
  });
}

describe('CompactionService', () => {
  afterEach(() => {
    jest.restoreAllMocks();
    mockState.activeMessages = [];
    mockState.activeConversationId = 'conv-1';
    mockState.isCompacting = false;
    mockSettingsState.contextWindow = 8192;
    mockSettingsState.compactionModel = '';
    idSeq = 0;
  });

  it('compacts older messages non-destructively and supersedes any prior compaction marker', async () => {
    const priorCompaction: Message = {
      id: 'c-old',
      conversationId: 'conv-1',
      role: 'system',
      content: 'Old summary',
      timestamp: 50,
      isCompactionSummary: true,
      compaction: {
        upToMessageId: 'a0',
        compactedMessageCount: 2,
        keptRecentMessageCount: 4,
        originalTokens: 400,
        summaryTokens: 60,
        model: 'qwen3:8b',
        createdAt: 50,
        trigger: 'manual',
      },
    };
    mockState.activeMessages = [
      { id: 'u0', conversationId: 'conv-1', role: 'user', content: 'Very old', timestamp: 1 },
      { id: 'a0', conversationId: 'conv-1', role: 'assistant', content: 'Very old reply', timestamp: 2 },
      { id: 'u1', conversationId: 'conv-1', role: 'user', content: 'Middle turn', timestamp: 3 },
      { id: 'a1', conversationId: 'conv-1', role: 'assistant', content: 'Middle reply', timestamp: 4 },
      { id: 'u2', conversationId: 'conv-1', role: 'user', content: 'Recent turn', timestamp: 5 },
      { id: 'a2', conversationId: 'conv-1', role: 'assistant', content: 'Recent reply', timestamp: 6 },
      priorCompaction,
    ];

    const chatSpy = jest.spyOn(ollamaService, 'chat').mockResolvedValue(
      makeSseStream([
        { message: { content: '**User Goal**: Build compaction.' } },
        { model: 'qwen3:8b', prompt_eval_count: 300, eval_count: 40, done: true },
      ]),
    );

    const service = new CompactionService();
    const result = await service.compactConversation({
      trigger: 'manual',
      activeModel: localModel,
      availableModels: [localModel],
    });

    expect(chatSpy).toHaveBeenCalledTimes(1);
    expect(result).not.toBeNull();
    expect(result!.compactionMessage.compaction!.compactedMessageCount).toBe(4);
    expect(result!.compactionMessage.compaction!.upToMessageId).toBe('a1');
    expect(result!.compactionMessage.content).toBe('**User Goal**: Build compaction.');

    // Original messages are untouched; old compaction marker is replaced by the new one.
    expect(mockState.activeMessages.some((m: Message) => m.id === 'u0')).toBe(true);
    expect(mockState.activeMessages.some((m: Message) => m.id === 'a1')).toBe(true);
    expect(mockState.activeMessages.some((m: Message) => m.id === 'c-old')).toBe(false);
    expect(mockState.activeMessages.some((m: Message) => m.id === result!.compactionMessage.id)).toBe(true);
    expect(mockState.isCompacting).toBe(false);
    expect(storeService.commitMessageToDB).toHaveBeenCalled();
  });

  it('chunks large transcripts across multiple sequential summarization calls and sums cloud cost', async () => {
    mockSettingsState.contextWindow = 1024;
    mockState.activeMessages = [
      { id: 'u1', conversationId: 'conv-1', role: 'user', content: 'A'.repeat(2400), timestamp: 1 },
      { id: 'a1', conversationId: 'conv-1', role: 'assistant', content: 'B'.repeat(2400), timestamp: 2 },
      { id: 'u2', conversationId: 'conv-1', role: 'user', content: 'C'.repeat(2400), timestamp: 3 },
      { id: 'a2', conversationId: 'conv-1', role: 'assistant', content: 'D'.repeat(2400), timestamp: 4 },
      { id: 'u3', conversationId: 'conv-1', role: 'user', content: 'short', timestamp: 5 },
      { id: 'a3', conversationId: 'conv-1', role: 'assistant', content: 'short', timestamp: 6 },
    ];

    const chatSpy = jest.spyOn(ollamaService, 'chat').mockImplementation(async () =>
      makeSseStream([
        { message: { content: 'Chunk summary' } },
        { model: 'deepseek-v3.1:cloud', prompt_eval_count: 1000, eval_count: 100, done: true },
      ]),
    );

    const service = new CompactionService();
    const result = await service.compactConversation({
      trigger: 'manual',
      activeModel: cloudModel,
      availableModels: [cloudModel],
    });

    expect(chatSpy.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(result!.compactionMessage.compaction!.isCloudModel).toBe(true);
    expect(result!.compactionMessage.compaction!.cost!.totalUsd).toBeGreaterThan(0);
    expect(result!.compactionMessage.compaction!.cost!.roundCount).toBe(chatSpy.mock.calls.length);
    expect(cloudPricingService.scheduleBalanceRefresh).toHaveBeenCalled();
  });

  it('throws on empty model response without modifying messages and supports undo', async () => {
    mockState.activeMessages = [
      { id: 'u1', conversationId: 'conv-1', role: 'user', content: 'One', timestamp: 1 },
      { id: 'a1', conversationId: 'conv-1', role: 'assistant', content: 'Two', timestamp: 2 },
      { id: 'u2', conversationId: 'conv-1', role: 'user', content: 'Three', timestamp: 3 },
      { id: 'a2', conversationId: 'conv-1', role: 'assistant', content: 'Four', timestamp: 4 },
    ];

    jest.spyOn(ollamaService, 'chat').mockResolvedValue(
      makeSseStream([{ message: { content: '   ' } }, { done: true }]),
    );

    const service = new CompactionService();
    await expect(
      service.compactConversation({
        trigger: 'manual',
        activeModel: localModel,
        availableModels: [localModel],
      }),
    ).rejects.toThrow('empty compaction summary');
    expect(mockState.activeMessages).toHaveLength(4);
    expect(mockState.isCompacting).toBe(false);

    mockState.activeMessages.push({
      id: 'c1',
      role: 'system',
      content: 'Summary',
      timestamp: 5,
      isCompactionSummary: true,
      compaction: {
        upToMessageId: 'a1',
        compactedMessageCount: 2,
        keptRecentMessageCount: 2,
        originalTokens: 100,
        summaryTokens: 20,
        model: 'qwen3:8b',
        createdAt: 5,
        trigger: 'manual',
      },
    });
    await service.undoCompaction('c1');
    expect(mockState.activeMessages.some((m: Message) => m.id === 'c1')).toBe(false);
    expect(mockState.activeMessages).toHaveLength(4);
  });
});
