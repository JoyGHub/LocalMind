import { ollamaService } from '../ollama.service';
import { resolveConversationFile } from '../../utils/conversation-files';
import { resolveConversationImage } from '../../utils/conversation-images';
import { ToolDefinition } from './tool.interface';

interface ExtractVideoFramesArgs {
  file_id?: string;
  mode?: 'interval' | 'timestamps' | 'scene_change';
  timestamps?: number[];
  start_seconds?: number;
  end_seconds?: number;
  max_frames?: number;
  max_dimension?: number;
}

interface ExtractedFrame {
  imageId: string;
  fileName: string;
  imageUrl: string;
  width: number;
  height: number;
  timestampSeconds?: number;
  formattedTime?: string;
}

function createAbortError(): Error {
  const error = new Error('The operation was aborted.');
  error.name = 'AbortError';
  return error;
}

function resolveAbsoluteUrl(url: string): string {
  if (!url) return url;
  if (url.startsWith('http://') || url.startsWith('https://')) return url;
  const origin = ollamaService.proxyUrl.replace(/\/api\/?$/, '');
  return `${origin}${url.startsWith('/') ? '' : '/'}${url}`;
}

export const extractVideoFramesTool: ToolDefinition = {
  name: 'extract_video_frames',
  description:
    'Extract frames from an attached video (or animated GIF/multi-page TIFF) locally via PyAV for inspection. Supports evenly spaced interval sampling, explicit timestamps (seconds), or scene-change keyframe detection (max 12 frames). Extracted frames are registered as conversation images (img_N) so vision models can see them directly on the next round and non-vision models can run extract_image_text (OCR) or inspect_file on them.',
  parameters: {
    type: 'object',
    properties: {
      file_id: {
        type: 'string',
        description: 'ID or name of the attached video file (e.g., "file_1", "latest", or "demo.mp4") or animated image ("img_1"). Defaults to the most recent attached video file.',
      },
      mode: {
        type: 'string',
        enum: ['interval', 'timestamps', 'scene_change'],
        description: 'Sampling mode: "interval" (evenly spaced, default), "timestamps" (exact seconds list), or "scene_change" (visual keyframes).',
      },
      timestamps: {
        type: 'array',
        description: 'Optional list of timestamps in seconds when mode="timestamps" (max 12).',
        items: { type: 'number' },
      },
      start_seconds: {
        type: 'number',
        description: 'Optional start time in seconds for interval or scene_change modes.',
      },
      end_seconds: {
        type: 'number',
        description: 'Optional end time in seconds for interval or scene_change modes.',
      },
      max_frames: {
        type: 'integer',
        description: 'Maximum number of frames to extract (1–12; defaults to 6).',
      },
      max_dimension: {
        type: 'integer',
        description: 'Maximum width or height in pixels for extracted frames (320–1920; defaults to 1280).',
      },
    },
    required: [],
  },
  execute: async (args: ExtractVideoFramesArgs = {}, context) => {
    try {
      if (context?.signal?.aborted) {
        throw createAbortError();
      }

      const files = context?.conversationFiles ?? [];
      const images = context?.conversationImages ?? [];
      const requested = typeof args?.file_id === 'string' && args.file_id.trim() ? args.file_id.trim() : undefined;

      let requestBody: Record<string, unknown>;
      let displayId: string;
      let originalName: string;

      const requestedIsImage = Boolean(requested && /^img_\d+$/i.test(requested));
      const matchedFile = !requestedIsImage
        ? requested
          ? resolveConversationFile(requested, files)
          : [...files].reverse().find(f => f.category === 'video') ?? files[files.length - 1]
        : undefined;

      if (matchedFile) {
        displayId = matchedFile.id;
        originalName = matchedFile.originalName;
        requestBody = {
          file_id: matchedFile.fileName,
          original_name: matchedFile.originalName,
        };
      } else {
        const matchedImg = requested ? resolveConversationImage(requested, images) : undefined;
        if (!matchedImg) {
          return {
            status: 'error',
            message: requested
              ? `Video or animated image "${requested}" was not found in this conversation.`
              : 'No attached video file was found in this conversation.',
          };
        }
        displayId = matchedImg.id;
        originalName = matchedImg.fileName || matchedImg.id;
        if (matchedImg.stagedImageId) {
          requestBody = {
            source_image_id: matchedImg.stagedImageId,
            original_name: originalName,
          };
        } else if (matchedImg.imageData?.startsWith('data:')) {
          requestBody = {
            image_base64: matchedImg.imageData,
            original_name: originalName,
          };
        } else {
          return {
            status: 'error',
            message: `Image "${displayId}" is not available locally for frame extraction.`,
          };
        }
      }

      context?.onProgress?.({
        running: true,
        status: 'extracting video frames',
        fileId: displayId,
      });

      const response = await fetch(`${ollamaService.proxyUrl}/tools/extract_video_frames`, {
        method: 'POST',
        signal: context?.signal,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...requestBody,
          ...(args.mode ? { mode: args.mode } : {}),
          ...(Array.isArray(args.timestamps) ? { timestamps: args.timestamps } : {}),
          ...(args.start_seconds !== undefined ? { start_seconds: args.start_seconds } : {}),
          ...(args.end_seconds !== undefined ? { end_seconds: args.end_seconds } : {}),
          ...(args.max_frames !== undefined ? { max_frames: args.max_frames } : {}),
          ...(args.max_dimension !== undefined ? { max_dimension: args.max_dimension } : {}),
        }),
      });

      if (!response.ok) {
        const errBody = await response.json().catch(() => ({}));
        throw new Error(typeof errBody?.error === 'string' ? errBody.error : `Frame extraction failed (${response.status}).`);
      }

      const data = await response.json();
      const rawFrames: ExtractedFrame[] = Array.isArray(data?.frames) ? data.frames : [];
      const frames = rawFrames.map(frame => ({
        ...frame,
        imageUrl: resolveAbsoluteUrl(frame.imageUrl),
      }));

      if (context?.signal?.aborted) {
        return {
          ...data,
          id: displayId,
          originalName,
          frames,
        };
      }

      return {
        ...data,
        id: displayId,
        originalName,
        frames,
        message: `Extracted ${frames.length} frame(s) from ${originalName}. They are now indexed as conversation images (img_N) for visual inspection or OCR.`,
      };
    } catch (error: any) {
      if (context?.signal?.aborted || error?.name === 'AbortError') {
        if (error?.name === 'AbortError') throw error;
        throw createAbortError();
      }
      return {
        status: 'error',
        message: error?.message || 'Frame extraction failed.',
      };
    }
  },
};
