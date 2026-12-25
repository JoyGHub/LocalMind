import { afterEach, describe, expect, it, jest } from '@jest/globals';

jest.mock('../ollama.service', () => ({
  ollamaService: {
    proxyUrl: 'http://localhost:5000/api',
  },
}));

import { executeCodeTool } from './execute-code.tool';
import { queryTabularDataTool } from './query-tabular-data.tool';
import { readDocumentTool } from './read-document.tool';
import { searchDocumentTool } from './search-document.tool';

describe('Step 3 file analysis tools', () => {
  const originalFetch = globalThis.fetch;

  const pdfFile = {
    id: 'file_1',
    messageId: 'u1',
    role: 'user' as const,
    fileId: 'aaa111',
    fileName: 'aaa111.pdf',
    originalName: 'report.pdf',
    fileUrl: 'http://localhost:5000/api/files/aaa111.pdf',
    extension: 'pdf',
    mimeType: 'application/pdf',
    category: 'document' as const,
    sizeBytes: 2048,
  };

  const xlsxFile = {
    id: 'file_2',
    messageId: 'u1',
    role: 'user' as const,
    fileId: 'bbb222',
    fileName: 'bbb222.xlsx',
    originalName: 'sales.xlsx',
    fileUrl: 'http://localhost:5000/api/files/bbb222.xlsx',
    extension: 'xlsx',
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    category: 'spreadsheet' as const,
    sizeBytes: 4096,
  };

  afterEach(() => {
    globalThis.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  it('calls read_document with pagination and returns file id metadata', async () => {
    const fetchMock = jest.fn<typeof fetch>(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ status: 'success', kind: 'pdf', content: '## Page 2\nHello' }),
    } as Response));
    globalThis.fetch = fetchMock;

    const result = await readDocumentTool.execute(
      { file_id: 'file_1', start_page: 2, end_page: 3, ocr_fallback: 'auto' },
      { conversationFiles: [pdfFile, xlsxFile] },
    );

    expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toEqual({
      file_id: 'aaa111.pdf',
      original_name: 'report.pdf',
      start_page: 2,
      end_page: 3,
      ocr_fallback: 'auto',
    });
    expect(result).toMatchObject({ status: 'success', id: 'file_1', originalName: 'report.pdf' });
  });

  it('searches staged files via backend and active project sources locally', async () => {
    const fetchMock = jest.fn<typeof fetch>(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        status: 'success',
        filesSearched: 1,
        truncated: false,
        matches: [{ fileId: 'file_1', fileName: 'report.pdf', location: 'page 1', match: 'Policy', snippet: '...Policy update...' }],
      }),
    } as Response));
    globalThis.fetch = fetchMock;

    const result = await searchDocumentTool.execute(
      { query: 'Policy' },
      {
        conversationFiles: [pdfFile],
        projectSources: [
          { id: 'src-1', projectId: 'p1', type: 'text', title: 'Handbook', content: 'Line 1\nCompany policy requires MFA.', createdAt: 1 },
        ],
      },
    );

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(result.matchCount).toBe(2);
    expect(result.projectSourcesSearched).toBe(1);
    expect(result.matches[1]).toMatchObject({
      fileId: 'project_source:src-1',
      fileName: 'Handbook',
      location: 'line 2',
    });
  });

  it('calls query_tabular_data with SQL and table options', async () => {
    const fetchMock = jest.fn<typeof fetch>(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ status: 'success', columns: ['total'], rows: [[150]], rowCount: 1 }),
    } as Response));
    globalThis.fetch = fetchMock;

    const result = await queryTabularDataTool.execute(
      { file_id: 'sales.xlsx', mode: 'sql', sql: 'SELECT SUM(amount) AS total FROM data' },
      { conversationFiles: [pdfFile, xlsxFile] },
    );

    expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toEqual({
      file_id: 'bbb222.xlsx',
      original_name: 'sales.xlsx',
      mode: 'sql',
      sql: 'SELECT SUM(amount) AS total FROM data',
    });
    expect(result).toMatchObject({ status: 'success', id: 'file_2', rows: [[150]] });
  });

  it('resolves files[] for execute_code and fails cleanly on unknown refs', async () => {
    const encoder = new TextEncoder();
    const fetchMock = jest.fn<typeof fetch>(async () => ({
      ok: true,
      status: 200,
      body: new ReadableStream({
        start(controller) {
          controller.enqueue(encoder.encode('data: {"type":"complete","result":{"language":"python","stdout":"60\\n","stderr":"","exit_code":0,"success":true,"error":null,"duration_ms":10}}\n\n'));
          controller.close();
        },
      }),
    } as unknown as Response));
    globalThis.fetch = fetchMock;

    const result = await executeCodeTool.execute(
      { language: 'python', code: 'print(60)', files: ['file_2'] },
      { conversationFiles: [pdfFile, xlsxFile] },
    );

    expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toMatchObject({
      language: 'python',
      files: [{ file_id: 'bbb222.xlsx', original_name: 'sales.xlsx' }],
    });
    expect(result.stdout).toBe('60\n');

    await expect(
      executeCodeTool.execute({ language: 'python', code: 'print(1)', files: ['missing.csv'] }, { conversationFiles: [pdfFile] }),
    ).rejects.toThrow('Attached file "missing.csv" was not found');
  });
});
