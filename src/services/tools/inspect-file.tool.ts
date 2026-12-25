import { ollamaService } from '../ollama.service';
import { ConversationFileEntry, resolveConversationFile } from '../../utils/conversation-files';
import { ConversationImageEntry, resolveConversationImage } from '../../utils/conversation-images';
import { ToolDefinition } from './tool.interface';

interface InspectFileArgs {
  file_id?: string;
}

interface BackendInspectResponse {
  status: 'success';
  kind: string;
  fileName?: string;
  extension: string;
  sizeBytes: number;
  summary: string;
  details: Record<string, unknown>;
  note?: string;
}

function createAbortError(): Error {
  const error = new Error('The operation was aborted.');
  error.name = 'AbortError';
  return error;
}

async function fetchUrlAsBase64(url: string, signal?: AbortSignal): Promise<string> {
  const response = await fetch(url, { signal });
  if (!response.ok) {
    throw new Error(`Could not fetch source image (${response.status}).`);
  }
  const blob = await response.blob();
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(reader.error ?? new Error('Failed to encode image.'));
    reader.readAsDataURL(blob);
  });
}

async function callBackendInspect(
  payload: Record<string, string>,
  signal?: AbortSignal,
): Promise<BackendInspectResponse> {
  const response = await fetch(`${ollamaService.proxyUrl}/tools/inspect_file`, {
    method: 'POST',
    signal,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });

  if (!response.ok) {
    const errBody = await response.json().catch(() => ({}));
    const errMessage = typeof errBody?.error === 'string' ? errBody.error : `File inspection failed (${response.status}).`;
    throw new Error(errMessage);
  }

  return (await response.json()) as BackendInspectResponse;
}

function resolveTarget(
  files: ConversationFileEntry[],
  images: ConversationImageEntry[],
  activeFileId?: string,
  activeImageId?: string,
  requestedId?: string,
): { kind: 'file'; entry: ConversationFileEntry } | { kind: 'image'; entry: ConversationImageEntry } | undefined {
  const trimmed = typeof requestedId === 'string' ? requestedId.trim() : '';
  if (trimmed) {
    const lower = trimmed.toLowerCase();
    const looksLikeImageAlias =
      /^img_\d+$/i.test(lower) ||
      lower === 'latest_image' ||
      lower === 'latest_upload' ||
      lower === 'last_upload' ||
      lower === 'latest_generated' ||
      lower === 'last_generated';

    if (looksLikeImageAlias) {
      const normalizedImgRef = lower === 'latest_image' ? 'latest' : trimmed;
      const byStaged = [...images].reverse().find(entry => entry.stagedImageId === normalizedImgRef);
      const imageMatch = byStaged ?? resolveConversationImage(normalizedImgRef, images);
      if (imageMatch) return { kind: 'image', entry: imageMatch };
      return undefined;
    }

    const fileMatch = resolveConversationFile(trimmed, files);
    if (fileMatch) return { kind: 'file', entry: fileMatch };

    const byStagedImg = [...images].reverse().find(entry => entry.stagedImageId === trimmed);
    const imgMatch = byStagedImg ?? resolveConversationImage(trimmed, images);
    if (imgMatch) return { kind: 'image', entry: imgMatch };
    return undefined;
  }

  if (files.length > 0) {
    if (activeFileId) {
      const activeMatch = [...files].reverse().find(entry => entry.fileId === activeFileId || entry.id === activeFileId);
      if (activeMatch) return { kind: 'file', entry: activeMatch };
    }
    return { kind: 'file', entry: files[files.length - 1] };
  }

  if (images.length > 0) {
    if (activeImageId) {
      const activeImg = [...images].reverse().find(
        entry => entry.stagedImageId === activeImageId || entry.id === activeImageId,
      );
      if (activeImg) return { kind: 'image', entry: activeImg };
    }
    return { kind: 'image', entry: images[images.length - 1] };
  }

  return undefined;
}

export const inspectFileTool: ToolDefinition = {
  name: 'inspect_file',
  description:
    'Inspect metadata, structure, and a compact overview of an attached file or image (e.g., "file_1", "img_1", "latest", or filename). Returns PDF page count, metadata, outline/TOC, embedded images, and scanned-page detection; CSV/TSV delimiter, encoding, row/column counts, inferred types, min/max, and sample rows; JSON/YAML schema and keys; XML/SVG/HTML structure and headings; Markdown outline; log severity counts and timestamp range; source code symbols; redacted .env/.ini key/section names; and image dimensions plus EXIF/GPS metadata.',
  parameters: {
    type: 'object',
    properties: {
      file_id: {
        type: 'string',
        description:
          'ID or name of the attached file or image to inspect (e.g., "file_1", "img_1", "latest", "latest_upload", or original filename). Defaults to the most recent attached file (or image if no files are attached).',
      },
    },
    required: [],
  },
  execute: async (args: InspectFileArgs = {}, context) => {
    try {
      if (context?.signal?.aborted) {
        throw createAbortError();
      }

      const conversationFiles = context?.conversationFiles ?? [];
      const conversationImages = context?.conversationImages ?? [];
      const target = resolveTarget(
        conversationFiles,
        conversationImages,
        context?.activeFileId,
        context?.activeImageId,
        args?.file_id,
      );

      if (!target) {
        return {
          status: 'error',
          message: args?.file_id
            ? `File or image "${args.file_id}" was not found in this conversation.`
            : 'No attached file or image was found in this conversation to inspect.',
        };
      }

      context?.onProgress?.({
        running: true,
        status: 'inspecting file',
        fileId: target.entry.id,
      });

      let result: BackendInspectResponse;
      if (target.kind === 'file') {
        result = await callBackendInspect(
          {
            file_id: target.entry.fileName,
            original_name: target.entry.originalName,
          },
          context?.signal,
        );
      } else {
        const displayName = target.entry.fileName || '';
        const sourceImageId = target.entry.stagedImageId;
        if (sourceImageId) {
          try {
            result = await callBackendInspect(
              {
                source_image_id: sourceImageId,
                ...(displayName ? { original_name: displayName } : {}),
              },
              context?.signal,
            );
          } catch (err: any) {
            if (err?.name === 'AbortError' || context?.signal?.aborted) {
              throw err;
            }
            const msg = String(err?.message || '').toLowerCase();
            if (msg.includes('not found') && target.entry.imageData) {
              const imageBase64 = target.entry.imageData.startsWith('data:')
                ? target.entry.imageData
                : await fetchUrlAsBase64(target.entry.imageData, context?.signal);
              result = await callBackendInspect(
                {
                  image_base64: imageBase64,
                  ...(displayName ? { original_name: displayName } : {}),
                },
                context?.signal,
              );
            } else {
              throw err;
            }
          }
        } else {
          const imageBase64 = target.entry.imageData.startsWith('data:')
            ? target.entry.imageData
            : await fetchUrlAsBase64(target.entry.imageData, context?.signal);
          result = await callBackendInspect(
            {
              image_base64: imageBase64,
              ...(displayName ? { original_name: displayName } : {}),
            },
            context?.signal,
          );
        }
      }

      if (context?.signal?.aborted) {
        throw createAbortError();
      }

      return {
        ...result,
        id: target.entry.id,
        ...(target.kind === 'file' ? { originalName: target.entry.originalName } : {}),
      };
    } catch (error: any) {
      if (context?.signal?.aborted || error?.name === 'AbortError') {
        if (error?.name === 'AbortError') {
          throw error;
        }
        throw createAbortError();
      }
      return {
        status: 'error',
        message: error?.message || 'Failed to inspect file.',
      };
    }
  },
};
