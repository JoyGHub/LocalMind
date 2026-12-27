import { ollamaService } from '../ollama.service';
import type { DiffAttachment } from '../../types/interfaces';
import { ConversationFileEntry, resolveConversationFile } from '../../utils/conversation-files';
import { computeDiffModel, normalizeDiffText } from '../../utils/diff';
import type { ToolDefinition, ToolExecutionContext } from './tool.interface';

let diffIdCounter = 0;

function createDiffId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `diff_${crypto.randomUUID()}`;
  }
  return `diff_${Date.now().toString(36)}_${++diffIdCounter}`;
}

export const MAX_DIFF_CHARS_PER_SIDE = 150_000;
const READ_CHUNK_SIZE = 50_000;

interface RenderDiffArgs {
  title: string;
  before?: string;
  after?: string;
  before_file_id?: string;
  after_file_id?: string;
  before_label?: string;
  after_label?: string;
  language?: string;
  view_mode?: 'split' | 'unified';
}

const EXTENSION_LANGUAGE_MAP: Record<string, string> = {
  ts: 'typescript',
  tsx: 'typescript',
  js: 'javascript',
  jsx: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  py: 'python',
  json: 'json',
  yaml: 'yaml',
  yml: 'yaml',
  toml: 'toml',
  xml: 'xml',
  html: 'html',
  htm: 'html',
  css: 'css',
  scss: 'scss',
  md: 'markdown',
  markdown: 'markdown',
  sql: 'sql',
  sh: 'bash',
  bash: 'bash',
  ps1: 'powershell',
  go: 'go',
  rs: 'rust',
  java: 'java',
  kt: 'kotlin',
  c: 'c',
  h: 'c',
  cpp: 'cpp',
  hpp: 'cpp',
  cs: 'csharp',
  rb: 'ruby',
  php: 'php',
  swift: 'swift',
  csv: 'csv',
  txt: 'text',
  log: 'text',
  ini: 'ini',
  env: 'env',
};

function createAbortError(): Error {
  const error = new Error('The operation was aborted.');
  error.name = 'AbortError';
  return error;
}

function inferLanguageFromLabel(label?: string): string | undefined {
  if (!label) return undefined;
  const trimmed = label.trim();
  const dotIdx = trimmed.lastIndexOf('.');
  if (dotIdx <= 0 || dotIdx === trimmed.length - 1) return undefined;
  const ext = trimmed.slice(dotIdx + 1).toLowerCase();
  return EXTENSION_LANGUAGE_MAP[ext];
}

async function readStagedFileText(
  fileEntry: ConversationFileEntry,
  signal?: AbortSignal,
): Promise<{ text: string; truncated: boolean }> {
  let content = '';
  let startIndex = 0;
  let truncated = false;

  while (content.length < MAX_DIFF_CHARS_PER_SIDE) {
    if (signal?.aborted) {
      throw createAbortError();
    }
    const remaining = MAX_DIFF_CHARS_PER_SIDE - content.length;
    const chunkLimit = Math.min(READ_CHUNK_SIZE, Math.max(500, remaining));
    const response = await fetch(`${ollamaService.proxyUrl}/tools/read_document`, {
      method: 'POST',
      signal,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        file_id: fileEntry.fileName,
        original_name: fileEntry.originalName,
        start_index: startIndex,
        max_length: chunkLimit,
      }),
    });

    if (!response.ok) {
      const errBody = await response.json().catch(() => ({}));
      throw new Error(
        typeof errBody?.error === 'string'
          ? errBody.error
          : `Failed to read attached file "${fileEntry.originalName}" (${response.status}).`,
      );
    }

    const data = await response.json();
    const piece = typeof data?.content === 'string' ? data.content : '';
    content += piece;

    if (!data?.truncated || typeof data?.nextStartIndex !== 'number' || data.nextStartIndex <= startIndex) {
      truncated = Boolean(data?.truncated);
      break;
    }

    startIndex = data.nextStartIndex;
    if (content.length >= MAX_DIFF_CHARS_PER_SIDE) {
      truncated = true;
      break;
    }
  }

  if (content.length > MAX_DIFF_CHARS_PER_SIDE) {
    content = content.slice(0, MAX_DIFF_CHARS_PER_SIDE);
    truncated = true;
  }

  return { text: content, truncated };
}

async function resolveDiffSide(
  rawText: unknown,
  rawFileId: unknown,
  rawLabel: unknown,
  fallbackLabel: string,
  context?: ToolExecutionContext,
): Promise<{ text: string; label: string; truncated: boolean; detectedFileName?: string }> {
  const fileRef = typeof rawFileId === 'string' && rawFileId.trim() ? rawFileId.trim() : undefined;
  const customLabel = typeof rawLabel === 'string' && rawLabel.trim() ? rawLabel.trim() : undefined;

  if (fileRef) {
    const files = context?.conversationFiles ?? [];
    const entry = resolveConversationFile(fileRef, files);
    if (!entry) {
      throw new Error(`Attached file "${fileRef}" was not found in this conversation.`);
    }
    const { text, truncated } = await readStagedFileText(entry, context?.signal);
    return {
      text: normalizeDiffText(text),
      label: customLabel || entry.originalName || entry.id,
      truncated,
      detectedFileName: entry.originalName,
    };
  }

  if (typeof rawText === 'string') {
    const normalized = normalizeDiffText(rawText);
    const truncated = normalized.length > MAX_DIFF_CHARS_PER_SIDE;
    return {
      text: truncated ? normalized.slice(0, MAX_DIFF_CHARS_PER_SIDE) : normalized,
      label: customLabel || fallbackLabel,
      truncated,
    };
  }

  throw new Error(
    `Missing "${fallbackLabel.toLowerCase()}" input. Provide either raw text or an attached file ID.`,
  );
}

export const renderDiffTool: ToolDefinition = {
  name: 'render_diff',
  description:
    'Render an interactive visual diff card inline in the chat (side-by-side and unified views, inline word highlights, +/- stats, patch copy/download, and fullscreen mode) to compare two versions of text, code, configs, or attached files. Provide either `before`/`after` strings or `before_file_id`/`after_file_id` (you can also compare an attached `before_file_id` against updated `after` text). Use this tool instead of dumping raw unified diff code fences when showing revisions or comparing files.',
  parameters: {
    type: 'object',
    properties: {
      title: {
        type: 'string',
        description: 'Short descriptive title for the diff card (e.g. "Updated API handler" or "Compare v1.json vs v2.json").',
      },
      before: {
        type: 'string',
        description: 'Original ("before") text content. Required unless `before_file_id` is provided.',
      },
      after: {
        type: 'string',
        description: 'Modified ("after") text content. Required unless `after_file_id` is provided.',
      },
      before_file_id: {
        type: 'string',
        description: 'Attached file ID or filename (e.g. "file_1") to load as the original ("before") side.',
      },
      after_file_id: {
        type: 'string',
        description: 'Attached file ID or filename (e.g. "file_2") to load as the modified ("after") side.',
      },
      before_label: {
        type: 'string',
        description: 'Optional display label/filename for the original side (defaults to file name or "Original").',
      },
      after_label: {
        type: 'string',
        description: 'Optional display label/filename for the modified side (defaults to file name or "Modified").',
      },
      language: {
        type: 'string',
        description: 'Optional language badge hint (e.g. "typescript", "python", "json", "markdown").',
      },
      view_mode: {
        type: 'string',
        enum: ['split', 'unified'],
        description: 'Optional initial diff layout: "split" (side-by-side, default) or "unified".',
      },
    },
    required: ['title'],
  },
  execute: async (args: RenderDiffArgs, context?: ToolExecutionContext) => {
    try {
      if (context?.signal?.aborted) {
        throw createAbortError();
      }

      const title = typeof args?.title === 'string' ? args.title.trim() : '';
      if (!title) {
        return { error: 'A diff title is required.' };
      }

      if (args?.before_file_id || args?.after_file_id) {
        context?.onProgress?.({ running: true, status: 'loading files for diff', title });
      }

      const [beforeSide, afterSide] = await Promise.all([
        resolveDiffSide(args?.before, args?.before_file_id, args?.before_label, 'Original', context),
        resolveDiffSide(args?.after, args?.after_file_id, args?.after_label, 'Modified', context),
      ]);

      if (context?.signal?.aborted) {
        throw createAbortError();
      }

      const language =
        (typeof args?.language === 'string' && args.language.trim() ? args.language.trim().toLowerCase() : undefined) ||
        inferLanguageFromLabel(afterSide.detectedFileName || beforeSide.detectedFileName || afterSide.label || beforeSide.label);
      const viewMode: 'split' | 'unified' = args?.view_mode === 'unified' ? 'unified' : 'split';
      const truncated = beforeSide.truncated || afterSide.truncated;

      const model = computeDiffModel(beforeSide.text, afterSide.text);
      const diffId = createDiffId();

      const attachment: DiffAttachment = {
        type: 'diff',
        id: diffId,
        title,
        beforeLabel: beforeSide.label,
        afterLabel: afterSide.label,
        before: beforeSide.text,
        after: afterSide.text,
        ...(language ? { language } : {}),
        viewMode,
        additions: model.additions,
        deletions: model.deletions,
        hunkCount: model.hunkCount,
        isIdentical: model.isIdentical,
        ...(truncated ? { truncated: true } : {}),
      };

      const summary = model.isIdentical
        ? `Rendered diff "${title}" (${beforeSide.label} vs ${afterSide.label}): no differences found.`
        : `Rendered diff "${title}" (${beforeSide.label} → ${afterSide.label}): +${model.additions} / -${model.deletions} across ${model.hunkCount} hunk${model.hunkCount === 1 ? '' : 's'}.${truncated ? ' Input was truncated to 150,000 characters per side.' : ''}`;

      return {
        status: 'rendered',
        diffId,
        title,
        beforeLabel: beforeSide.label,
        afterLabel: afterSide.label,
        additions: model.additions,
        deletions: model.deletions,
        hunkCount: model.hunkCount,
        isIdentical: model.isIdentical,
        ...(truncated ? { truncated: true } : {}),
        message: `${summary} The diff card will be displayed above your reply in the chat UI.`,
        attachment,
      };
    } catch (error: any) {
      if (context?.signal?.aborted || error?.name === 'AbortError') {
        if (error?.name === 'AbortError') throw error;
        throw createAbortError();
      }
      return {
        error: error?.message || 'Failed to render diff.',
      };
    }
  },
};
