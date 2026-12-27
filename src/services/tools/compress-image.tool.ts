import { ollamaService } from '../ollama.service';
import { ToolDefinition } from './tool.interface';
import { ConversationImageEntry, resolveConversationImage } from '../../utils/conversation-images';
import { formatBytes } from '../../utils/utils';

type CompressImageFormat = 'webp' | 'jpeg' | 'png';

interface CompressImageArgs {
  image_id?: string;
  format?: 'webp' | 'jpeg' | 'jpg' | 'png';
  quality?: number;
  max_width?: number;
  max_height?: number;
  target_size_kb?: number;
  strip_metadata?: boolean;
}

interface BackendCompressResponse {
  status: 'success';
  imageId: string;
  fileName: string;
  imageUrl: string;
  format: CompressImageFormat;
  originalFormat: string | null;
  originalBytes: number;
  compressedBytes: number;
  savedBytes: number;
  savedPercent: number;
  originalWidth: number;
  originalHeight: number;
  width: number;
  height: number;
  quality: number | null;
  metadataStripped: boolean;
  targetSizeKb: number | null;
  targetMet: boolean | null;
}

const VALID_FORMATS = new Set(['webp', 'jpeg', 'jpg', 'png']);

function createAbortError(): Error {
  const error = new Error('The operation was aborted.');
  error.name = 'AbortError';
  return error;
}

function resolveTargetImage(
  entries: ConversationImageEntry[],
  activeImageId?: string,
  requestedId?: string,
): ConversationImageEntry | undefined {
  if (entries.length === 0) return undefined;

  if (typeof requestedId === 'string' && requestedId.trim()) {
    const trimmed = requestedId.trim();
    const byStaged = [...entries].reverse().find(entry => entry.stagedImageId === trimmed);
    if (byStaged) return byStaged;
    const byConv = resolveConversationImage(trimmed, entries);
    if (byConv) return byConv;
    return undefined;
  }

  if (activeImageId) {
    const activeMatch = [...entries].reverse().find(
      entry => entry.stagedImageId === activeImageId || entry.id === activeImageId,
    );
    if (activeMatch) return activeMatch;
  }

  return entries[entries.length - 1];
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

function buildBackendOrigin(proxyUrl: string): string {
  try {
    const parsed = new URL(proxyUrl);
    return parsed.origin;
  } catch {
    return 'http://localhost:5000';
  }
}

async function callBackendCompress(
  payload: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<BackendCompressResponse> {
  const response = await fetch(`${ollamaService.proxyUrl}/tools/compress_image`, {
    method: 'POST',
    signal,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });

  if (!response.ok) {
    const errBody = await response.json().catch(() => ({}));
    const errMessage =
      typeof errBody?.error === 'string' ? errBody.error : `Image compression failed (${response.status}).`;
    throw new Error(errMessage);
  }

  return (await response.json()) as BackendCompressResponse;
}

function buildDownloadFileName(originalName: string | undefined, format: CompressImageFormat, fallback: string): string {
  const ext = format === 'jpeg' ? 'jpg' : format;
  if (!originalName || !originalName.trim()) return fallback;
  const trimmed = originalName.trim().replace(/[\\/]/g, '_');
  const dotIdx = trimmed.lastIndexOf('.');
  const stem = dotIdx > 0 ? trimmed.slice(0, dotIdx) : trimmed;
  const cleanStem = stem.replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 64);
  return cleanStem ? `${cleanStem}-compressed.${ext}` : fallback;
}

export const compressImageTool: ToolDefinition = {
  name: 'compress_image',
  description:
    'Compress, optimize, resize, or convert an uploaded or previously generated image locally (WebP, JPEG, or PNG). Supports quality control, optional max_width/max_height downscaling, optional target_size_kb auto-fitting (for example "under 200 KB"), and EXIF metadata stripping while preserving orientation. Use this whenever the user asks to compress, shrink file size, optimize for web, resize down, strip EXIF, or convert an image format.',
  parameters: {
    type: 'object',
    properties: {
      image_id: {
        type: 'string',
        description:
          'ID of the image in the conversation to compress (e.g., "img_1", "latest", "latest_upload", "latest_generated", or a filename). Defaults to the most recent image.',
      },
      format: {
        type: 'string',
        enum: ['webp', 'jpeg', 'png'],
        description: 'Target image format: "webp" (default, best compression), "jpeg", or "png".',
      },
      quality: {
        type: 'integer',
        minimum: 1,
        maximum: 100,
        description: 'Compression quality from 1 to 100 (default 82 for WebP/JPEG; for PNG, values below 95 apply palette quantization).',
      },
      max_width: {
        type: 'integer',
        minimum: 16,
        maximum: 8192,
        description: 'Optional maximum output width in pixels. Preserves aspect ratio and never upscales.',
      },
      max_height: {
        type: 'integer',
        minimum: 16,
        maximum: 8192,
        description: 'Optional maximum output height in pixels. Preserves aspect ratio and never upscales.',
      },
      target_size_kb: {
        type: 'number',
        minimum: 5,
        maximum: 25600,
        description: 'Optional target maximum file size in KB (e.g., 200 for <= 200 KB). Automatically tunes quality (and dimensions if needed) to fit.',
      },
      strip_metadata: {
        type: 'boolean',
        default: true,
        description: 'Strip EXIF, GPS, and camera metadata while preserving image orientation (defaults to true).',
      },
    },
    required: [],
  },
  execute: async (args: CompressImageArgs = {}, context) => {
    try {
      if (context?.signal?.aborted) {
        throw createAbortError();
      }

      const conversationImages = context?.conversationImages ?? [];
      const targetImage = resolveTargetImage(conversationImages, context?.activeImageId, args?.image_id);
      if (!targetImage) {
        return {
          status: 'error',
          message: args?.image_id
            ? `Image "${args.image_id}" was not found in this conversation.`
            : 'No uploaded or generated image was found in this conversation to compress.',
        };
      }

      let format: CompressImageFormat = 'webp';
      if (args?.format !== undefined && args?.format !== null) {
        const rawFmt = String(args.format).trim().toLowerCase();
        if (!VALID_FORMATS.has(rawFmt)) {
          return {
            status: 'error',
            message: 'format must be one of "webp", "jpeg", or "png".',
          };
        }
        format = rawFmt === 'jpg' ? 'jpeg' : (rawFmt as CompressImageFormat);
      }

      const baseOptions: Record<string, unknown> = {
        format,
        ...(args?.quality !== undefined && args?.quality !== null ? { quality: args.quality } : {}),
        ...(args?.max_width !== undefined && args?.max_width !== null ? { max_width: args.max_width } : {}),
        ...(args?.max_height !== undefined && args?.max_height !== null ? { max_height: args.max_height } : {}),
        ...(args?.target_size_kb !== undefined && args?.target_size_kb !== null
          ? { target_size_kb: args.target_size_kb }
          : {}),
        strip_metadata: args?.strip_metadata !== undefined ? Boolean(args.strip_metadata) : true,
      };

      context?.onProgress?.({
        running: true,
        status: 'compressing image',
        imageId: targetImage.id,
        format,
      });

      // Prefer the original uploaded data URI when available so originalBytes and EXIF reflect the user's true file
      // (staged upload files are normalized to PNG on disk). For server-generated images, resolve by source_image_id.
      let result: BackendCompressResponse;
      const hasInlineDataUri = typeof targetImage.imageData === 'string' && targetImage.imageData.startsWith('data:');
      if (targetImage.source === 'upload' && hasInlineDataUri) {
        try {
          result = await callBackendCompress({ ...baseOptions, image_base64: targetImage.imageData }, context?.signal);
        } catch (err: any) {
          if (err?.name === 'AbortError' || context?.signal?.aborted) {
            throw err;
          }
          if (targetImage.stagedImageId) {
            result = await callBackendCompress(
              { ...baseOptions, source_image_id: targetImage.stagedImageId },
              context?.signal,
            );
          } else {
            throw err;
          }
        }
      } else if (targetImage.stagedImageId) {
        try {
          result = await callBackendCompress(
            { ...baseOptions, source_image_id: targetImage.stagedImageId },
            context?.signal,
          );
        } catch (err: any) {
          if (err?.name === 'AbortError' || context?.signal?.aborted) {
            throw err;
          }
          const message = String(err?.message || '');
          if (message.toLowerCase().includes('not found') && targetImage.imageData) {
            const imageBase64 = targetImage.imageData.startsWith('data:')
              ? targetImage.imageData
              : await fetchUrlAsBase64(targetImage.imageData, context?.signal);
            result = await callBackendCompress({ ...baseOptions, image_base64: imageBase64 }, context?.signal);
          } else {
            throw err;
          }
        }
      } else {
        const imageBase64 = hasInlineDataUri
          ? targetImage.imageData
          : await fetchUrlAsBase64(targetImage.imageData, context?.signal);
        result = await callBackendCompress({ ...baseOptions, image_base64: imageBase64 }, context?.signal);
      }

      if (context?.signal?.aborted) {
        throw createAbortError();
      }

      const fullImageUrl = result.imageUrl.startsWith('http')
        ? result.imageUrl
        : `${buildBackendOrigin(ollamaService.proxyUrl)}${result.imageUrl}`;

      const downloadName = buildDownloadFileName(targetImage.fileName, result.format, result.fileName);
      const originalLabel = formatBytes(result.originalBytes);
      const compressedLabel = formatBytes(result.compressedBytes);
      const deltaLabel =
        result.savedBytes >= 0
          ? `saved ${Math.abs(result.savedPercent).toFixed(1)}%`
          : `${Math.abs(result.savedPercent).toFixed(1)}% larger`;
      const targetNote =
        result.targetSizeKb !== null && result.targetMet === false
          ? ` Could not fit strictly under ${result.targetSizeKb} KB without excessive quality loss.`
          : '';

      return {
        status: 'success',
        imageId: result.imageId,
        fileName: downloadName,
        format: result.format,
        originalFormat: result.originalFormat,
        originalBytes: result.originalBytes,
        compressedBytes: result.compressedBytes,
        savedBytes: result.savedBytes,
        savedPercent: result.savedPercent,
        originalWidth: result.originalWidth,
        originalHeight: result.originalHeight,
        width: result.width,
        height: result.height,
        quality: result.quality,
        metadataStripped: result.metadataStripped,
        ...(result.targetSizeKb !== null ? { targetSizeKb: result.targetSizeKb, targetMet: result.targetMet } : {}),
        message: `Compressed ${targetImage.id} to ${result.format.toUpperCase()} (${result.width}x${result.height}): ${originalLabel} → ${compressedLabel} (${deltaLabel}).${targetNote} The compressed image card with direct download will be displayed above your reply in the chat UI — briefly confirm the savings without outputting markdown image links.`,
        attachment: {
          type: 'generated-image',
          url: fullImageUrl,
          name: downloadName,
          size: compressedLabel,
          prompt: `Compressed ${result.format.toUpperCase()} (${originalLabel} → ${compressedLabel})`,
          width: result.width,
          height: result.height,
          compression: {
            format: result.format,
            ...(result.originalFormat ? { originalFormat: result.originalFormat } : {}),
            originalBytes: result.originalBytes,
            compressedBytes: result.compressedBytes,
            savedBytes: result.savedBytes,
            savedPercent: result.savedPercent,
            originalWidth: result.originalWidth,
            originalHeight: result.originalHeight,
            ...(typeof result.quality === 'number' ? { quality: result.quality } : {}),
            metadataStripped: result.metadataStripped,
            ...(result.targetSizeKb !== null ? { targetSizeKb: result.targetSizeKb } : {}),
            ...(result.targetMet !== null ? { targetMet: result.targetMet } : {}),
          },
        },
      };
    } catch (error: any) {
      if (context?.signal?.aborted || error?.name === 'AbortError') {
        if (error?.name === 'AbortError') throw error;
        throw createAbortError();
      }
      return {
        status: 'error',
        message: error?.message || 'Image compression failed.',
      };
    }
  },
};
