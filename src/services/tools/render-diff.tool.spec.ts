import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';

let mockId = 0;
jest.mock('nanoid', () => ({ nanoid: () => `diff-test-${++mockId}` }));
jest.mock('html2pdf.js', () => ({}));

import { renderDiffTool } from './render-diff.tool';
import { toolService } from '../tool.service';
import state, { storeService } from '../../store/store';
import type { ConversationFileEntry } from '../../utils/conversation-files';

describe('render_diff tool', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    mockId = 0;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  it('renders a diff attachment from raw before/after strings', async () => {
    const result = await renderDiffTool.execute({
      title: 'Update config',
      before: '{\n  "port": 3000\n}\n',
      after: '{\n  "port": 5000,\n  "host": "127.0.0.1"\n}\n',
      before_label: 'config.old.json',
      after_label: 'config.new.json',
      view_mode: 'unified',
    });

    expect(result.status).toBe('rendered');
    expect(result.additions).toBe(2);
    expect(result.deletions).toBe(1);
    expect(result.isIdentical).toBe(false);
    expect(result.attachment).toMatchObject({
      type: 'diff',
      title: 'Update config',
      beforeLabel: 'config.old.json',
      afterLabel: 'config.new.json',
      language: 'json',
      viewMode: 'unified',
      additions: 2,
      deletions: 1,
    });
  });

  it('loads and diffs two staged conversation files via read_document', async () => {
    const files: ConversationFileEntry[] = [
      {
        id: 'file_1',
        fileId: 'srv_1',
        fileName: 'srv_1.py',
        originalName: 'app_v1.py',
        fileUrl: '/api/files/srv_1.py',
        extension: 'py',
        mimeType: 'text/x-python',
        category: 'code',
        sizeBytes: 42,
        messageId: 'm1',
        role: 'user',
      },
      {
        id: 'file_2',
        fileId: 'srv_2',
        fileName: 'srv_2.py',
        originalName: 'app_v2.py',
        fileUrl: '/api/files/srv_2.py',
        extension: 'py',
        mimeType: 'text/x-python',
        category: 'code',
        sizeBytes: 48,
        messageId: 'm1',
        role: 'user',
      },
    ];

    globalThis.fetch = jest.fn(async (_url: any, init: any) => {
      const body = JSON.parse(String(init?.body || '{}'));
      const content = body.file_id === 'srv_1.py' ? 'def greet():\n    return "hi"\n' : 'def greet():\n    return "hello"\n';
      return {
        ok: true,
        status: 200,
        json: async () => ({ content, truncated: false, nextStartIndex: null }),
      } as any;
    }) as any;

    const result = await renderDiffTool.execute(
      {
        title: 'Compare app versions',
        before_file_id: 'file_1',
        after_file_id: 'file_2',
      },
      { conversationFiles: files },
    );

    expect(result.status).toBe('rendered');
    expect(result.beforeLabel).toBe('app_v1.py');
    expect(result.afterLabel).toBe('app_v2.py');
    expect(result.additions).toBe(1);
    expect(result.deletions).toBe(1);
    expect(result.attachment?.language).toBe('python');
  });

  it('returns an error for missing input or unknown file ID', async () => {
    const missing = await renderDiffTool.execute({ title: 'Broken', before: 'only before' });
    expect(missing.error).toMatch(/missing/i);

    const unknownFile = await renderDiffTool.execute(
      { title: 'Missing file', before_file_id: 'file_99', after: 'text' },
      { conversationFiles: [] },
    );
    expect(unknownFile.error).toMatch(/not found/i);
  });

  it('omits large diff attachment payload from tool log message while returning it as message attachment', async () => {
    state.activeConversationId = 'conv-diff';
    state.activeMessages = [];
    jest.spyOn(storeService, 'commitMessageToDB').mockResolvedValue(undefined as any);

    const attachments = await toolService.executeToolCalls(
      [
        {
          function: {
            name: 'render_diff',
            arguments: { title: 'Test diff', before: 'a\n', after: 'b\n' },
          },
        },
      ],
      'conv-diff',
      'wf-diff',
    );

    expect(attachments).toHaveLength(1);
    expect(attachments[0].type).toBe('diff');

    const toolMsg = state.activeMessages.find(m => m.role === 'tool' && m.name === 'render_diff');
    expect(toolMsg).toBeDefined();
    const parsed = JSON.parse(toolMsg!.content);
    expect(parsed.status).toBe('rendered');
    expect(parsed.attachment).toBeUndefined();
  });
});
