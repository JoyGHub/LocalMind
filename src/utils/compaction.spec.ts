import { describe, expect, it } from '@jest/globals';
import type { Message, OllamaModel } from '../types/interfaces';
import {
  buildCompactionPrompt,
  buildCompactionSummarySystemMessage,
  chunkSerializedTranscript,
  getDisplayAnchorMessageIdForCompaction,
  getPostCompactionMessages,
  getTrailingMessageIdsForTruncation,
  groupIntoTurnUnits,
  planCompactionSplit,
  resolveEffectiveCompactionModel,
  serializeMessageForCompaction,
  shouldAutoCompact,
} from './compaction';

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

const smallLocalModel: OllamaModel = {
  ...localModel,
  model: 'llama3.2:3b',
  label: 'llama3.2:3b | 2.0 GB',
  formattedSize: '2.0 GB',
  contextLength: 8192,
};

const cloudModel: OllamaModel = {
  ...localModel,
  model: 'deepseek-v3.1:cloud',
  label: 'deepseek-v3.1:cloud | Cloud',
  formattedSize: 'Cloud',
  isCloud: true,
};

function makeMsg(id: string, role: Message['role'], content: string, extra: Partial<Message> = {}): Message {
  return { id, role, content, timestamp: 1000, ...extra };
}

describe('compaction utilities', () => {
  it('groups tool calls and tool responses into the same atomic turn unit', () => {
    const messages: Message[] = [
      makeMsg('u1', 'user', 'Search the web'),
      makeMsg('a1', 'assistant', '', {
        workflowId: 'wf-1',
        tool_calls: [{ function: { name: 'search_web', arguments: { query: 'hi' } } }],
      }),
      makeMsg('t1', 'tool', '{"results":[]}', { name: 'search_web', workflowId: 'wf-1' }),
      makeMsg('a2', 'assistant', 'Here are the results.', { workflowId: 'wf-1' }),
      makeMsg('u2', 'user', 'Thanks!'),
      makeMsg('a3', 'assistant', 'You are welcome!'),
    ];

    const units = groupIntoTurnUnits(messages);
    expect(units).toHaveLength(2);
    expect(units[0].map(m => m.id)).toEqual(['u1', 'a1', 't1', 'a2']);
    expect(units[1].map(m => m.id)).toEqual(['u2', 'a3']);
  });

  it('keeps the last 2 exchanges verbatim when they fit within 20% of the context window', () => {
    const big = 'x'.repeat(2400); // ~600 tokens each
    const small = 'short message';
    const messages: Message[] = [
      makeMsg('u1', 'user', big),
      makeMsg('a1', 'assistant', big),
      makeMsg('u2', 'user', big),
      makeMsg('a2', 'assistant', big),
      makeMsg('u3', 'user', small),
      makeMsg('a3', 'assistant', small),
      makeMsg('u4', 'user', small),
      makeMsg('a4', 'assistant', small),
    ];

    const plan = planCompactionSplit(messages, 8192, { trigger: 'manual' });
    expect(plan.canCompact).toBe(true);
    expect(plan.messagesToSummarize.map(m => m.id)).toEqual(['u1', 'a1', 'u2', 'a2']);
    expect(plan.keptMessages.map(m => m.id)).toEqual(['u3', 'a3', 'u4', 'a4']);
    expect(plan.upToMessageId).toBe('a2');
  });

  it('preserves the pending trailing user turn during auto compaction and never loops when nothing older exists', () => {
    const onlyOneTurn: Message[] = [makeMsg('u1', 'user', 'a'.repeat(28000))];
    const noPriorPlan = planCompactionSplit(onlyOneTurn, 8192, {
      trigger: 'auto',
      preserveTrailingUserTurn: true,
    });
    expect(noPriorPlan.canCompact).toBe(false);

    const withPriorTurn: Message[] = [
      makeMsg('u1', 'user', 'x'.repeat(10000)),
      makeMsg('a1', 'assistant', 'y'.repeat(10000)),
      makeMsg('u2', 'user', 'Follow-up question'),
    ];
    const validPlan = planCompactionSplit(withPriorTurn, 8192, {
      trigger: 'auto',
      preserveTrailingUserTurn: true,
    });
    expect(validPlan.canCompact).toBe(true);
    expect(validPlan.messagesToSummarize.map(m => m.id)).toEqual(['u1', 'a1']);
    expect(validPlan.keptMessages.map(m => m.id)).toEqual(['u2']);
    expect(validPlan.upToMessageId).toBe('a1');
  });

  it('falls back to keeping fewer exchanges on manual compaction when history fits inside 20%', () => {
    const messages: Message[] = [
      makeMsg('u1', 'user', 'First question'),
      makeMsg('a1', 'assistant', 'First answer'),
      makeMsg('u2', 'user', 'Second question'),
      makeMsg('a2', 'assistant', 'Second answer'),
    ];

    const plan = planCompactionSplit(messages, 32000, { trigger: 'manual' });
    expect(plan.canCompact).toBe(true);
    expect(plan.messagesToSummarize.map(m => m.id)).toEqual(['u1', 'a1']);
    expect(plan.keptMessages.map(m => m.id)).toEqual(['u2', 'a2']);
  });

  it('supports rolling compaction using the previous compaction marker', () => {
    const messages: Message[] = [
      makeMsg('u1', 'user', 'Old question'),
      makeMsg('a1', 'assistant', 'Old answer'),
      makeMsg('u2', 'user', 'Middle question'),
      makeMsg('a2', 'assistant', 'Middle answer'),
      makeMsg('u3', 'user', 'Recent question'),
      makeMsg('a3', 'assistant', 'Recent answer'),
      makeMsg('c1', 'system', 'Prior summary of turn 1', {
        isCompactionSummary: true,
        compaction: {
          upToMessageId: 'a1',
          compactedMessageCount: 2,
          keptRecentMessageCount: 4,
          originalTokens: 500,
          summaryTokens: 100,
          model: 'qwen3:8b',
          createdAt: 2000,
          trigger: 'manual',
        },
      }),
    ];

    expect(getPostCompactionMessages(messages).map(m => m.id)).toEqual(['u2', 'a2', 'u3', 'a3']);
    const plan = planCompactionSplit(messages, 32000, { trigger: 'manual' });
    expect(plan.canCompact).toBe(true);
    expect(plan.previousCompaction?.id).toBe('c1');
    expect(plan.messagesToSummarize.map(m => m.id)).toEqual(['u2', 'a2']);
    expect(plan.keptMessages.map(m => m.id)).toEqual(['u3', 'a3']);
    expect(plan.upToMessageId).toBe('a2');
  });

  it('skips thinking text, truncates oversized tool output, and chunks long transcripts', () => {
    const assistantMsg = makeMsg('a1', 'assistant', 'Final answer', {
      thinking: 'SECRET_VERBOSE_THINKING',
      attachment: { type: 'generated-image', name: 'cat.png', url: '/api/image-gen/images/cat.png', prompt: 'a cat' },
    });
    const toolMsg = makeMsg('t1', 'tool', 'z'.repeat(4000), { name: 'fetch_web_page' });

    const serializedAssistant = serializeMessageForCompaction(assistantMsg);
    expect(serializedAssistant).not.toContain('SECRET_VERBOSE_THINKING');
    expect(serializedAssistant).toContain('Final answer');
    expect(serializedAssistant).toContain('generated image "cat.png"');

    const serializedTool = serializeMessageForCompaction(toolMsg, { maxToolChars: 500 });
    expect(serializedTool).toContain('Tool (fetch_web_page):');
    expect(serializedTool).toContain('truncated');

    const chunks = chunkSerializedTranscript(['a'.repeat(700), 'b'.repeat(700), 'c'.repeat(700)], 1200);
    expect(chunks).toHaveLength(3);
  });

  it('respects local vs cloud defaults and effective compaction model when deciding auto-compact', () => {
    const messages: Message[] = [
      makeMsg('u1', 'user', 'First'),
      makeMsg('a1', 'assistant', 'Reply'),
      makeMsg('u2', 'user', 'New prompt'),
    ];

    // Local active + local default -> triggers at >= 80%
    expect(
      shouldAutoCompact({
        messages,
        activeModel: localModel,
        availableModels: [localModel, smallLocalModel, cloudModel],
        configuredCompactionModel: '',
        autoCompactEnabled: true,
        autoCompactCloudEnabled: false,
        thresholdPercent: 80,
        usedTokens: 6600,
        limitTokens: 8192,
      }),
    ).toBe(true);

    // Below threshold -> does not trigger
    expect(
      shouldAutoCompact({
        messages,
        activeModel: localModel,
        availableModels: [localModel, smallLocalModel, cloudModel],
        configuredCompactionModel: '',
        autoCompactEnabled: true,
        autoCompactCloudEnabled: false,
        thresholdPercent: 80,
        usedTokens: 5000,
        limitTokens: 8192,
      }),
    ).toBe(false);

    // Cloud active + active compaction model -> blocked when autoCompactCloudEnabled is false
    expect(
      shouldAutoCompact({
        messages,
        activeModel: cloudModel,
        availableModels: [localModel, smallLocalModel, cloudModel],
        configuredCompactionModel: '',
        autoCompactEnabled: true,
        autoCompactCloudEnabled: false,
        thresholdPercent: 80,
        usedTokens: 7000,
        limitTokens: 8192,
      }),
    ).toBe(false);

    // Cloud active + explicitly chosen local compaction model -> allowed without cloud billing
    expect(
      shouldAutoCompact({
        messages,
        activeModel: cloudModel,
        availableModels: [localModel, smallLocalModel, cloudModel],
        configuredCompactionModel: smallLocalModel.model,
        autoCompactEnabled: true,
        autoCompactCloudEnabled: false,
        thresholdPercent: 80,
        usedTokens: 7000,
        limitTokens: 8192,
      }),
    ).toBe(true);

    // Local active + explicitly chosen cloud compaction model -> blocked when autoCompactCloudEnabled is false
    expect(
      shouldAutoCompact({
        messages,
        activeModel: localModel,
        availableModels: [localModel, smallLocalModel, cloudModel],
        configuredCompactionModel: cloudModel.model,
        autoCompactEnabled: true,
        autoCompactCloudEnabled: false,
        thresholdPercent: 80,
        usedTokens: 7000,
        limitTokens: 8192,
      }),
    ).toBe(false);
  });

  it('preserves compaction on edits/retries after the boundary and removes it at or before the boundary', () => {
    const messages: Message[] = [
      makeMsg('u1', 'user', 'Turn 1'),
      makeMsg('a1', 'assistant', 'Answer 1'),
      makeMsg('u2', 'user', 'Turn 2'),
      makeMsg('a2', 'assistant', 'Answer 2'),
      makeMsg('u3', 'user', 'Turn 3'),
      makeMsg('a3', 'assistant', 'Answer 3'),
      makeMsg('c1', 'system', 'Summary of turns 1-2', {
        isCompactionSummary: true,
        compaction: {
          upToMessageId: 'a2',
          compactedMessageCount: 4,
          keptRecentMessageCount: 2,
          originalTokens: 1000,
          summaryTokens: 150,
          model: 'qwen3:8b',
          createdAt: 5000,
          trigger: 'manual',
        },
      }),
    ];

    // Editing u3 (index 4) deletes only a3, keeping c1.
    expect(getTrailingMessageIdsForTruncation(messages, 4, { includeTarget: false })).toEqual(['a3']);

    // Retrying a3 (index 5) deletes only a3, keeping c1.
    expect(getTrailingMessageIdsForTruncation(messages, 5, { includeTarget: true })).toEqual(['a3']);

    // Editing u2 (index 2) deletes a2, u3, a3, AND stale c1.
    expect(getTrailingMessageIdsForTruncation(messages, 2, { includeTarget: false })).toEqual(['a2', 'u3', 'a3', 'c1']);

    // Retrying a2 (index 3) deletes a2, u3, a3, AND stale c1.
    expect(getTrailingMessageIdsForTruncation(messages, 3, { includeTarget: true })).toEqual(['a2', 'u3', 'a3', 'c1']);
  });

  it('resolves display anchor for grouped workflow messages and falls back on missing compaction model', () => {
    const activeMessages: Message[] = [
      makeMsg('u1', 'user', 'Hi'),
      makeMsg('a1-first', 'assistant', 'Working...', { workflowId: 'wf-1' }),
      makeMsg('t1', 'tool', '{"ok":true}', { workflowId: 'wf-1', name: 'search_web' }),
      makeMsg('a1-second', 'assistant', 'Done!', { workflowId: 'wf-1' }),
      makeMsg('u2', 'user', 'Next'),
      makeMsg('c1', 'system', 'Summary', {
        isCompactionSummary: true,
        compaction: {
          upToMessageId: 'a1-second',
          compactedMessageCount: 4,
          keptRecentMessageCount: 1,
          originalTokens: 500,
          summaryTokens: 80,
          model: 'qwen3:8b',
          createdAt: 5000,
          trigger: 'manual',
        },
      }),
    ];
    const displayMessages: Message[] = [
      activeMessages[0],
      { ...activeMessages[1], content: 'Working...\n\nDone!' },
      activeMessages[4],
    ];

    expect(getDisplayAnchorMessageIdForCompaction(activeMessages, displayMessages, activeMessages[5])).toBe('a1-first');

    const fallback = resolveEffectiveCompactionModel(localModel, [localModel], 'deleted-model:7b');
    expect(fallback.fellBack).toBe(true);
    expect(fallback.model.model).toBe(localModel.model);

    const prompt = buildCompactionPrompt('User: Hello', 'Previous summary');
    expect(prompt).toContain('<previous_summary>');
    expect(prompt).toContain('<conversation_transcript>');

    const sysMsg = buildCompactionSummarySystemMessage(activeMessages[5]);
    expect(sysMsg.role).toBe('system');
    expect(sysMsg.content).toContain('<conversation_summary>');
    expect(sysMsg.content).toContain('4 earlier messages');
  });

  it('serializes interactive widget attachments compactly without dumping raw HTML/CSS/JS', () => {
    const widgetMsg = makeMsg('a-widget', 'assistant', 'Try the sliders below.', {
      attachments: [
        {
          type: 'widget',
          id: 'w-compact-1',
          title: 'Wave Interference',
          html: '<canvas id="wave"></canvas><div class="HUGE_SECRET_MARKUP"></div>',
          css: '.wave { color: red; }',
          js: 'const secretScript = 123;',
          state: { freq: 3.5, phase: 0.4 },
        },
      ],
    });

    const serialized = serializeMessageForCompaction(widgetMsg);
    expect(serialized).toContain('interactive widget "Wave Interference"');
    expect(serialized).toContain('"freq":3.5');
    expect(serialized).not.toContain('HUGE_SECRET_MARKUP');
    expect(serialized).not.toContain('secretScript');
  });
});
