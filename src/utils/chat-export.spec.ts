import { describe, expect, it } from '@jest/globals';
import { buildExportFileName, formatConversationAsMarkdown } from './chat-export';
import type { Conversation, Message } from '../types/interfaces';

describe('chat-export Markdown formatting', () => {
  it('builds a clean sanitized .md filename', () => {
    const fileName = buildExportFileName('Install Python Deps & Run Script?!', new Date(2026, 11, 26));
    expect(fileName).toBe('install-python-deps-run-script-2026-12-26.md');

    const fallback = buildExportFileName('   !!!   ', new Date(2026, 0, 5));
    expect(fallback).toBe('localmind-chat-2026-01-05.md');
  });

  it('exports full conversation including thinking, tool calls, nested code fences, and denied executions', () => {
    const conversation: Conversation = {
      id: 'conv-42',
      name: 'Python Sandbox Test',
      createdAt: Date.UTC(2026, 11, 26, 0, 0, 0),
      updatedAt: Date.UTC(2026, 11, 26, 0, 5, 0),
      isTemporary: false,
      projectId: 'proj-1',
    };

    const messages: Message[] = [
      {
        id: 'm1',
        conversationId: 'conv-42',
        role: 'user',
        content: 'Run a quick python test.',
        timestamp: Date.UTC(2026, 11, 26, 0, 1, 0),
        attachedFiles: [{ name: 'data.csv', size: 2048, type: 'text/csv' }],
      },
      {
        id: 'm2',
        conversationId: 'conv-42',
        role: 'assistant',
        content: 'Let me run that.',
        timestamp: Date.UTC(2026, 11, 26, 0, 2, 0),
        generationStats: {
          model: 'qwen3:8b',
          totalTokens: 250,
          totalDurationSeconds: 1.5,
          speedTokensPerSecond: 40,
          toolSchemaCount: 10,
          agentRounds: 1,
          toolCalls: 1,
        },
        parts: [
          { type: 'thinking', content: 'I will run a simple print statement.' },
          {
            type: 'tool_call',
            call: {
              function: {
                name: 'execute_code',
                arguments: {
                  language: 'python',
                  code: 'print("```hello```")',
                },
              },
            },
          },
        ],
      },
      {
        id: 'm3',
        conversationId: 'conv-42',
        role: 'tool',
        name: 'execute_code',
        content: JSON.stringify({
          language: 'python',
          stdout: '',
          stderr: '',
          exit_code: null,
          success: false,
          denied: true,
          sandbox: 'local',
          error: 'Code execution was denied by the user.',
          duration_ms: 0,
        }),
        timestamp: Date.UTC(2026, 11, 26, 0, 3, 0),
      },
    ];

    const md = formatConversationAsMarkdown(conversation, messages, {
      projectName: 'Security Audit',
      exportedAt: new Date(Date.UTC(2026, 11, 26, 0, 10, 0)),
    });

    expect(md).toContain('# Python Sandbox Test');
    expect(md).toContain('- **Project:** Security Audit');
    expect(md).toContain('`data.csv`');
    expect(md).toContain('## Assistant (`qwen3:8b`)');
    expect(md).toContain('<summary>Thinking</summary>');
    expect(md).toContain('#### Tool Call: `execute_code` (python)');
    // Code containing triple backticks must use a 4-backtick outer fence
    expect(md).toContain('````python\nprint("```hello```")\n````');
    expect(md).toContain('### Tool Result: `execute_code`');
    expect(md).toContain('- **Status:** Denied by user');
    expect(md).toContain('- **Sandbox:** `local`');
  });

  it('exports interactive widget attachments with title, current state, and fenced HTML/CSS/JS', () => {
    const conversation: Conversation = {
      id: 'conv-widget',
      name: 'Widget Export',
      createdAt: Date.UTC(2026, 11, 26, 0, 0, 0),
      updatedAt: Date.UTC(2026, 11, 26, 0, 2, 0),
      isTemporary: false,
    };

    const messages: Message[] = [
      {
        id: 'm1',
        conversationId: 'conv-widget',
        role: 'assistant',
        content: 'Use the comparator below.',
        timestamp: Date.UTC(2026, 11, 26, 0, 1, 0),
        attachments: [
          {
            type: 'widget',
            id: 'w-exp-1',
            title: 'Corner Comparator',
            subtitle: 'Compare border-radius curves',
            html: '<div id="box"></div>',
            css: '#box { padding: 8px; }',
            js: 'window.lm.saveState({ radius: 42 });',
            initialState: { radius: 24 },
            state: { radius: 42 },
          },
        ],
      },
    ];

    const md = formatConversationAsMarkdown(conversation, messages, {
      exportedAt: new Date(Date.UTC(2026, 11, 26, 0, 3, 0)),
    });

    expect(md).toContain('- Interactive widget: **Corner Comparator** — Compare border-radius curves');
    expect(md).toContain('State: `{"radius":42}`');
    expect(md).toContain('```html\n<div id="box"></div>\n```');
    expect(md).toContain('```css\n#box { padding: 8px; }\n```');
    expect(md).toContain('```javascript\nwindow.lm.saveState({ radius: 42 });\n```');
  });

  it('exports unified map attachments cleanly', () => {
    const conversation: Conversation = {
      id: 'conv-map',
      name: 'Map Export',
      createdAt: Date.UTC(2026, 11, 26, 0, 0, 0),
      updatedAt: Date.UTC(2026, 11, 26, 0, 2, 0),
      isTemporary: false,
    };
    const messages: Message[] = [
      {
        id: 'm-map',
        conversationId: 'conv-map',
        role: 'assistant',
        content: 'Found cafes above.',
        timestamp: Date.UTC(2026, 11, 26, 0, 1, 0),
        attachments: [
          {
            type: 'map',
            mapData: {
              center: [2.35, 48.85],
              userLocation: null,
              places: [
                {
                  id: 'flore-1',
                  name: 'Cafe Flore',
                  category: 'cafe',
                  address: '172 Bd Saint-Germain, Paris',
                  opening_hours: '07:30-01:30',
                  lat: 48.854,
                  lon: 2.332,
                },
              ],
            },
          },
        ],
      },
    ];

    const md = formatConversationAsMarkdown(conversation, messages, {
      exportedAt: new Date(Date.UTC(2026, 11, 26, 0, 3, 0)),
    });

    expect(md).toContain('- Map Results (1)');
    expect(md).toContain('  - Cafe Flore');
    expect(md).not.toContain('PDF attachment');
  });
});
