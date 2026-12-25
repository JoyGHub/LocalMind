import { ollamaService } from '../ollama.service';
import { resolveConversationFile } from '../../utils/conversation-files';
import { ToolDefinition } from './tool.interface';

interface QueryTabularArgs {
  file_id?: string;
  mode?: 'tables' | 'preview' | 'describe' | 'sql' | 'formulas';
  table?: string;
  sql?: string;
  limit?: number;
  offset?: number;
}

function createAbortError(): Error {
  const error = new Error('The operation was aborted.');
  error.name = 'AbortError';
  return error;
}

export const queryTabularDataTool: ToolDefinition = {
  name: 'query_tabular_data',
  description:
    'Analyze attached CSV, TSV, Excel (.xlsx/.xlsm/.xls/.xlsb), ODS, Parquet, JSON/JSONL, and SQLite (.sqlite/.sqlite3/.db) files accurately using read-only SQL (DuckDB/SQLite), table/sheet listings, previews, statistical column profiles (describe), and Excel formula inspection. Always prefer this over eyeballing rows for counts, sums, averages, filters, grouping, or joins. Call with mode="tables" first for multi-sheet workbooks or SQLite databases.',
  parameters: {
    type: 'object',
    properties: {
      file_id: {
        type: 'string',
        description: 'ID or name of the attached tabular/database file (e.g., "file_1", "latest", or "sales.xlsx"). Defaults to the most recent attached file.',
      },
      mode: {
        type: 'string',
        enum: ['tables', 'preview', 'describe', 'sql', 'formulas'],
        description: 'Operation mode: "tables" (list sheets/tables & schema), "preview" (sample/paginated rows), "describe" (column stats), "sql" (read-only SELECT/WITH query), or "formulas" (.xlsx/.xlsm cell formulas).',
      },
      table: {
        type: 'string',
        description: 'Optional sheet or table name (used by preview, describe, and formulas). For single-table CSV/Parquet/JSON files the table name is "data".',
      },
      sql: {
        type: 'string',
        description: 'Read-only SQL query (SELECT/WITH/DESCRIBE/SUMMARIZE/SHOW/EXPLAIN) when mode="sql". Single statement only; external file/network access is disabled.',
      },
      limit: {
        type: 'integer',
        description: 'Maximum rows to return (1–500; defaults to 50).',
      },
      offset: {
        type: 'integer',
        description: 'Zero-based row offset for paginating preview or sql results (defaults to 0).',
      },
    },
    required: [],
  },
  execute: async (args: QueryTabularArgs = {}, context) => {
    try {
      if (context?.signal?.aborted) {
        throw createAbortError();
      }

      const files = context?.conversationFiles ?? [];
      const requested = typeof args?.file_id === 'string' && args.file_id.trim() ? args.file_id.trim() : undefined;
      const target = requested
        ? resolveConversationFile(requested, files)
        : context?.activeFileId
          ? [...files].reverse().find(entry => entry.fileId === context.activeFileId || entry.id === context.activeFileId) ?? files[files.length - 1]
          : files[files.length - 1];

      if (!target) {
        return {
          status: 'error',
          message: requested
            ? `File "${requested}" was not found in this conversation.`
            : 'No attached tabular file was found in this conversation.',
        };
      }

      context?.onProgress?.({
        running: true,
        status: 'querying data',
        fileId: target.id,
      });

      const response = await fetch(`${ollamaService.proxyUrl}/tools/query_tabular_data`, {
        method: 'POST',
        signal: context?.signal,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          file_id: target.fileName,
          original_name: target.originalName,
          ...(args.mode ? { mode: args.mode } : {}),
          ...(args.table ? { table: args.table } : {}),
          ...(args.sql ? { sql: args.sql } : {}),
          ...(args.limit !== undefined ? { limit: args.limit } : {}),
          ...(args.offset !== undefined ? { offset: args.offset } : {}),
        }),
      });

      if (!response.ok) {
        const errBody = await response.json().catch(() => ({}));
        throw new Error(typeof errBody?.error === 'string' ? errBody.error : `Tabular query failed (${response.status}).`);
      }

      const data = await response.json();
      if (context?.signal?.aborted) {
        throw createAbortError();
      }
      return {
        ...data,
        id: target.id,
        originalName: target.originalName,
      };
    } catch (error: any) {
      if (context?.signal?.aborted || error?.name === 'AbortError') {
        if (error?.name === 'AbortError') throw error;
        throw createAbortError();
      }
      return {
        status: 'error',
        message: error?.message || 'Tabular query failed.',
      };
    }
  },
};
