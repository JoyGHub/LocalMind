import { newSpecPage } from '@stencil/core/testing';
import { describe, expect, it, jest } from '@jest/globals';

jest.mock('../../services/settings.service', () => ({
  settingsState: {
    instructions: [],
    contextWindow: 32000,
    saveMemories: true,
    readMemories: true,
    imageGenEnabled: false,
    upscalerEnabled: false,
    codeExecutionEnabled: true,
    codeExecutionSandboxMode: 'wasm',
    allowPackageInstall: false,
    geolocationEnabled: true,
    interactiveWidgetsEnabled: true,
    pdfGenerationEnabled: true,
    serpapiEnabled: false,
    serpapiApiKey: '',
    blockLocalToolsOnCloud: false,
    defaultUnitSystem: 'metric',
  },
}));
jest.mock('../../services/tools/generate-pdf.tool', () => ({
  generatePdfTool: {
    name: 'generate_pdf',
    description: 'mock pdf tool',
    parameters: { type: 'object', properties: {}, required: [] },
    execute: jest.fn(),
  },
}));

import type { Message, OllamaModel } from '../../types/interfaces';
import { LocalMindContextIndicator } from './localmind-context-indicator';

const sampleModel: OllamaModel = {
  details: {},
  digest: 'sha256:123',
  formattedSize: '16.2 GB',
  label: 'gemma4:26b | 16.2 GB',
  model: 'gemma4:26b',
  modified_at: '2026-01-01T00:00:00Z',
  size: 16_200_000_000,
  capabilities: ['tools', 'vision'],
  contextLength: 131072,
};

describe('localmind-context-indicator', () => {
  it('renders 0% for an empty chat and shows configured limit in popover', async () => {
    const page = await newSpecPage({
      components: [LocalMindContextIndicator],
      html: '<localmind-context-indicator></localmind-context-indicator>',
    });
    page.rootInstance.messages = [];
    page.rootInstance.selectedModel = sampleModel;
    page.rootInstance.contextWindow = 32000;
    await page.waitForChanges();

    const pill = page.root!.shadowRoot!.querySelector('.context-pill')!;
    expect(pill.textContent?.trim()).toBe('0%');
    expect(pill.classList.contains('severity-normal')).toBe(true);

    const popoverText = page.root!.shadowRoot!.querySelector('.context-popover')!.textContent!;
    expect(popoverText).toContain('0 / 32k tokens');
    expect(popoverText).toContain('gemma4:26b');
    expect(popoverText).toContain('Model max: 131k');
  });

  it('displays the reduced lazy-loading baseline (~1.8k) on a fresh chat instead of the old full-schema size', async () => {
    const page = await newSpecPage({
      components: [LocalMindContextIndicator],
      html: '<localmind-context-indicator></localmind-context-indicator>',
    });
    page.rootInstance.messages = [];
    page.rootInstance.selectedModel = sampleModel;
    page.rootInstance.contextWindow = 32000;
    await page.waitForChanges();

    const shadow = page.root!.shadowRoot!;
    const rows = Array.from(shadow.querySelectorAll('.breakdown-section .detail-row'));
    const systemAndToolsRow = rows.find(row => row.textContent?.includes('System & tools'));
    expect(systemAndToolsRow).toBeDefined();
    expect(systemAndToolsRow!.textContent).toMatch(/~1\.\dk|~2(\.0)?k/);
  });

  it('displays exact usage from the last assistant message generationStats', async () => {
    const messages: Message[] = [
      { id: 'u1', role: 'user', content: 'Hello', timestamp: 1 },
      {
        id: 'a1',
        role: 'assistant',
        content: 'World',
        timestamp: 2,
        generationStats: {
          model: 'gemma4:26b',
          inputTokens: 12000,
          outputTokens: 1440,
          totalTokens: 13440,
          toolSchemaCount: 15,
          agentRounds: 1,
          toolCalls: 0,
        },
      },
    ];

    const page = await newSpecPage({
      components: [LocalMindContextIndicator],
      html: '<localmind-context-indicator></localmind-context-indicator>',
    });
    page.rootInstance.messages = messages;
    page.rootInstance.selectedModel = sampleModel;
    page.rootInstance.contextWindow = 32000;
    await page.waitForChanges();

    const pill = page.root!.shadowRoot!.querySelector('.context-pill')!;
    expect(pill.textContent?.trim()).toBe('42%');
    expect(pill.classList.contains('severity-normal')).toBe(true);

    const popoverText = page.root!.shadowRoot!.querySelector('.context-popover')!.textContent!;
    expect(popoverText).toContain('13.4k / 32k tokens');
    expect(popoverText).toContain('Exact (last Ollama turn)');
    expect(page.root!.shadowRoot!.querySelector('.warning-banner')).toBeNull();
  });

  it('reflects exact Ollama turn tokens and updated baseline after a deferred tool is expanded', async () => {
    const messages: Message[] = [
      { id: 'u1', role: 'user', content: 'What is 12 * 34?', timestamp: 1 },
      {
        id: 'a1',
        role: 'assistant',
        content: '',
        tool_calls: [{ function: { name: 'expand_tools', arguments: { tools: ['calculator'] } } }],
        timestamp: 2,
      },
      {
        id: 't1',
        role: 'tool',
        name: 'expand_tools',
        content: JSON.stringify({ expanded: ['calculator'] }),
        timestamp: 3,
      },
      {
        id: 'a2',
        role: 'assistant',
        content: '408',
        timestamp: 4,
        generationStats: {
          model: 'gemma4:26b',
          inputTokens: 1720,
          outputTokens: 12,
          totalTokens: 1732,
          toolSchemaCount: 3,
          agentRounds: 2,
          toolCalls: 2,
        },
      },
    ];

    const page = await newSpecPage({
      components: [LocalMindContextIndicator],
      html: '<localmind-context-indicator></localmind-context-indicator>',
    });
    page.rootInstance.messages = messages;
    page.rootInstance.selectedModel = sampleModel;
    page.rootInstance.contextWindow = 32000;
    await page.waitForChanges();

    const shadow = page.root!.shadowRoot!;
    const usageTokens = shadow.querySelector('.usage-tokens')?.textContent?.trim();
    expect(usageTokens).toContain('1.7k / 32k tokens');
  });

  it('shows warning banner at >= 85% and emits compactConversationRequested, newChatRequested, and openModelSettingsRequested', async () => {
    const messages: Message[] = [
      { id: 'u1', role: 'user', content: 'Long conversation', timestamp: 1 },
      {
        id: 'a1',
        role: 'assistant',
        content: 'Reply',
        timestamp: 2,
        generationStats: {
          model: 'gemma4:26b',
          totalTokens: 29120,
          toolSchemaCount: 15,
          agentRounds: 1,
          toolCalls: 0,
        },
      },
    ];

    const page = await newSpecPage({
      components: [LocalMindContextIndicator],
      html: '<localmind-context-indicator></localmind-context-indicator>',
    });
    const compactSpy = jest.fn();
    const newChatSpy = jest.fn();
    const settingsSpy = jest.fn();
    page.root!.addEventListener('compactConversationRequested', compactSpy);
    page.root!.addEventListener('newChatRequested', newChatSpy);
    page.root!.addEventListener('openModelSettingsRequested', settingsSpy);

    page.rootInstance.messages = messages;
    page.rootInstance.selectedModel = sampleModel;
    page.rootInstance.contextWindow = 32000;
    await page.waitForChanges();

    const pill = page.root!.shadowRoot!.querySelector('.context-pill')!;
    expect(pill.textContent?.trim()).toBe('91%');
    expect(pill.classList.contains('severity-high')).toBe(true);

    const warningBanner = page.root!.shadowRoot!.querySelector('.warning-banner');
    expect(warningBanner).not.toBeNull();
    expect(warningBanner!.textContent).toContain('Approaching context limit (91%)');

    const buttons = warningBanner!.querySelectorAll<HTMLElement>('sl-button');
    expect(buttons).toHaveLength(3);
    buttons[0].click();
    buttons[1].click();
    buttons[2].click();

    expect(compactSpy).toHaveBeenCalledTimes(1);
    expect(newChatSpy).toHaveBeenCalledTimes(1);
    expect(settingsSpy).toHaveBeenCalledTimes(1);
  });

  it('shows compacted status row and disables compact button when busy or empty', async () => {
    const messages: Message[] = [
      { id: 'u1', role: 'user', content: 'Earlier', timestamp: 1 },
      { id: 'a1', role: 'assistant', content: 'Earlier reply', timestamp: 2 },
      {
        id: 'c1',
        role: 'system',
        content: 'Summary',
        timestamp: 3,
        isCompactionSummary: true,
        compaction: {
          upToMessageId: 'a1',
          compactedMessageCount: 2,
          keptRecentMessageCount: 0,
          originalTokens: 4000,
          summaryTokens: 120,
          model: 'gemma4:26b',
          createdAt: 3,
          trigger: 'manual',
        },
      },
    ];

    const page = await newSpecPage({
      components: [LocalMindContextIndicator],
      html: '<localmind-context-indicator></localmind-context-indicator>',
    });
    page.rootInstance.messages = messages;
    page.rootInstance.selectedModel = sampleModel;
    page.rootInstance.contextWindow = 32000;
    page.rootInstance.isBusy = true;
    await page.waitForChanges();

    const popoverText = page.root!.shadowRoot!.querySelector('.context-popover')!.textContent!;
    expect(popoverText).toContain('2 msgs summarized');
    const compactBtn = page.root!.shadowRoot!.querySelector<HTMLElement>('sl-button.compact-action-btn')!;
    expect(compactBtn.hasAttribute('disabled')).toBe(true);
  });

  it('notes when configured limit is capped by the selected model native max', async () => {
    const smallModel: OllamaModel = {
      ...sampleModel,
      model: 'small:7b',
      contextLength: 8192,
    };

    const page = await newSpecPage({
      components: [LocalMindContextIndicator],
      html: '<localmind-context-indicator></localmind-context-indicator>',
    });
    page.rootInstance.messages = [];
    page.rootInstance.selectedModel = smallModel;
    page.rootInstance.contextWindow = 131072;
    await page.waitForChanges();

    const popoverText = page.root!.shadowRoot!.querySelector('.context-popover')!.textContent!;
    expect(popoverText).toContain('131k (capped at 8.2k by model)');
  });
});
