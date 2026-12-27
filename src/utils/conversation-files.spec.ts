import { describe, expect, it } from '@jest/globals';
import type { Message, StagedFileInfo } from '../types/interfaces';
import {
  collectConversationFiles,
  extractServerFilePathsFromMessages,
  formatConversationFilesContext,
  hasFileAnalysisTools,
  normalizeLocalServerFilePath,
  resolveConversationFile,
} from './conversation-files';

const pdfFile: StagedFileInfo = {
  fileId: 'aaa111',
  fileName: 'aaa111.pdf',
  originalName: 'Q4 Report.pdf',
  fileUrl: 'http://localhost:5000/api/files/aaa111.pdf',
  extension: 'pdf',
  mimeType: 'application/pdf',
  category: 'document',
  sizeBytes: 2048,
  pageCount: 12,
};

const csvFile: StagedFileInfo = {
  fileId: 'bbb222',
  fileName: 'bbb222.csv',
  originalName: 'sales.csv',
  fileUrl: '/api/files/bbb222.csv',
  extension: 'csv',
  mimeType: 'text/csv',
  category: 'text',
  sizeBytes: 512,
  lineCount: 25,
};

describe('conversation-files utilities', () => {
  it('normalizes and extracts deduplicated local backend file paths', () => {
    expect(normalizeLocalServerFilePath('http://localhost:5000/api/files/aaa111.pdf')).toBe('/api/files/aaa111.pdf');
    expect(normalizeLocalServerFilePath('/api/files/bbb222.csv?dl=1')).toBe('/api/files/bbb222.csv');
    expect(normalizeLocalServerFilePath('https://evil.example/api/files/aaa111.pdf')).toBeUndefined();
    expect(normalizeLocalServerFilePath('data:text/plain;base64,abc')).toBeUndefined();

    const messages: Message[] = [
      { id: 'u1', role: 'user', content: '', timestamp: 1, stagedFiles: [pdfFile, csvFile] },
      { id: 'u2', role: 'user', content: '', timestamp: 2, stagedFiles: [pdfFile] },
    ];
    expect(extractServerFilePathsFromMessages(messages)).toEqual(['/api/files/aaa111.pdf', '/api/files/bbb222.csv']);
  });

  it('indexes staged files chronologically and resolves by id, alias, server id, and filename', () => {
    const messages: Message[] = [
      { id: 'u1', role: 'user', content: 'analyze', timestamp: 1, stagedFiles: [pdfFile] },
      { id: 'a1', role: 'assistant', content: 'ok', timestamp: 2 },
      { id: 'u2', role: 'user', content: 'check csv', timestamp: 3, stagedFiles: [csvFile] },
    ];

    const { entries, byMessageId } = collectConversationFiles(messages);
    expect(entries.map(entry => entry.id)).toEqual(['file_1', 'file_2']);
    expect(byMessageId.get('u1')?.[0].originalName).toBe('Q4 Report.pdf');
    expect(byMessageId.get('u2')?.[0].originalName).toBe('sales.csv');

    expect(resolveConversationFile('file_1', entries)?.fileId).toBe('aaa111');
    expect(resolveConversationFile('2', entries)?.fileId).toBe('bbb222');
    expect(resolveConversationFile('latest', entries)?.fileId).toBe('bbb222');
    expect(resolveConversationFile('aaa111', entries)?.originalName).toBe('Q4 Report.pdf');
    expect(resolveConversationFile('bbb222.csv', entries)?.id).toBe('file_2');
    expect(resolveConversationFile('q4 report.pdf', entries)?.id).toBe('file_1');
    expect(resolveConversationFile('missing.pdf', entries)).toBeUndefined();
  });

  it('formats a compact catalog and detects file analysis tools', () => {
    const { entries } = collectConversationFiles([
      { id: 'u1', role: 'user', content: '', timestamp: 1, stagedFiles: [pdfFile, csvFile] },
    ]);

    const text = formatConversationFilesContext(entries, { hasFileTools: true });
    expect(text).toContain('file_1: "Q4 Report.pdf"');
    expect(text).toContain('12 pages');
    expect(text).toContain('file_2: "sales.csv"');
    expect(text).toContain('25 lines');
    expect(text).toContain('[most recent]');
    expect(text).toContain('untrusted reference data');
    expect(text).toContain('actual filenames');

    const inspectOnlyText = formatConversationFilesContext(entries, { hasInspectTool: true });
    expect(inspectOnlyText).toContain('`inspect_file`');

    expect(hasFileAnalysisTools([{ function: { name: 'search_web' } }])).toBe(false);
    expect(hasFileAnalysisTools([{ function: { name: 'inspect_file' } }])).toBe(false);
    expect(hasFileAnalysisTools([{ function: { name: 'read_document' } }])).toBe(true);
    expect(hasFileAnalysisTools([{ function: { name: 'query_tabular_data' } }])).toBe(true);
  });

  it('marks files whose full content is already inlined in hiddenContext', () => {
    const { entries } = collectConversationFiles([
      {
        id: 'u1',
        role: 'user',
        content: '',
        timestamp: 1,
        stagedFiles: [pdfFile, csvFile],
        hiddenContext: '\n--- START OF FILE: sales.csv ---\na,b\n1,2\n--- END OF FILE: sales.csv ---\n',
      },
    ]);

    expect(entries[0].inlinedInContext).toBeUndefined();
    expect(entries[1].inlinedInContext).toBe(true);

    const text = formatConversationFilesContext(entries, { hasFileTools: true });
    expect(text).toContain('full content already provided inline');
    expect(text).toContain('do not need to call `inspect_file` or `read_document`');
  });
});
