import { ToolDefinition } from './tool.interface';
import { upscalerService } from '../upscaler.service';
import { settingsState } from '../settings.service';
import { ConversationImageEntry, resolveConversationImage } from '../../utils/conversation-images';
import { UpscalerStyle } from '../../types/interfaces';

interface UpscaleImageArgs {
  scale?: number;
  style?: UpscalerStyle;
  image_id?: string;
}

const VALID_STYLES = new Set<UpscalerStyle>(['general', 'artwork', 'anime']);

function resolveTargetImage(
  entries: ConversationImageEntry[],
  activeImageId?: string,
  requestedId?: string,
): ConversationImageEntry | undefined {
  if (entries.length === 0) return undefined;

  if (typeof requestedId === 'string' && requestedId.trim()) {
    const byStaged = [...entries].reverse().find(entry => entry.stagedImageId === requestedId.trim());
    if (byStaged) return byStaged;
    const byConv = resolveConversationImage(requestedId, entries);
    if (byConv) return byConv;
  }

  if (activeImageId) {
    const activeMatch = [...entries].reverse().find(
      entry => entry.stagedImageId === activeImageId || entry.id === activeImageId,
    );
    if (activeMatch) return activeMatch;
  }

  return entries[entries.length - 1];
}

async function fetchUrlAsBase64(url: string): Promise<string> {
  const response = await fetch(url);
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

export const upscaleImageTool: ToolDefinition = {
  name: 'upscale_image',
  description:
    'Upscale and enhance the resolution, sharpness, and quality of an uploaded or previously generated image locally. Use this whenever the user asks to upscale, enlarge, increase resolution, improve image quality, or make an image 2x/3x/4x bigger.',
  parameters: {
    type: 'object',
    properties: {
      scale: {
        type: 'number',
        description:
          'Resolution multiplier requested by the user (e.g., 2 for "twice the size" / "2x", 3 for "3x", 4 for "4x"). Omit or default to the user\'s configured default scale when unspecified.',
      },
      style: {
        type: 'string',
        enum: ['general', 'artwork', 'anime'],
        description:
          'Image content style ("general" for photos/screenshots, "artwork" for illustrations/logos/UI/AI art, "anime" for anime/cartoons/line art).',
      },
    },
    required: [],
  },
  execute: async (args: UpscaleImageArgs = {}, context) => {
    try {
      if (context?.signal?.aborted) {
        const abortError = new Error('The operation was aborted.');
        abortError.name = 'AbortError';
        throw abortError;
      }

      const conversationImages = context?.conversationImages ?? [];
      const targetImage = resolveTargetImage(conversationImages, context?.activeImageId, args?.image_id);
      if (!targetImage) {
        return {
          status: 'error',
          message: 'No uploaded or generated image was found in this conversation to upscale.',
        };
      }

      let requestedScale = settingsState.defaultUpscaleScale ?? 2;
      if (args?.scale !== undefined && args?.scale !== null) {
        const parsedScale = Number(args.scale);
        if (!Number.isFinite(parsedScale) || parsedScale <= 0) {
          return {
            status: 'error',
            message: 'scale must be a positive number (for example 2, 3, or 4).',
          };
        }
        requestedScale = parsedScale;
      }

      const style = typeof args?.style === 'string' && VALID_STYLES.has(args.style as UpscalerStyle)
        ? (args.style as UpscalerStyle)
        : undefined;

      const sourceImageId = targetImage.stagedImageId;
      const baseRequest = {
        scale: requestedScale,
        ...(style ? { style } : {}),
        default_model_id: settingsState.defaultUpscalerModel || 'realesrgan-x4plus',
        tile_size: settingsState.upscalerTileSize ?? 128,
        gpu_id: settingsState.upscalerGpuId || 'auto',
        output_format: settingsState.upscalerOutputFormat || 'png',
        auto_install: settingsState.autoInstallUpscaler ?? true,
      };

      let result;
      if (sourceImageId) {
        try {
          result = await upscalerService.upscaleImage(
            { ...baseRequest, source_image_id: sourceImageId },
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
              : await fetchUrlAsBase64(targetImage.imageData);
            result = await upscalerService.upscaleImage(
              { ...baseRequest, image_base64: imageBase64 },
              context?.signal,
            );
          } else {
            throw err;
          }
        }
      } else {
        const imageBase64 = targetImage.imageData.startsWith('data:')
          ? targetImage.imageData
          : await fetchUrlAsBase64(targetImage.imageData);
        result = await upscalerService.upscaleImage(
          { ...baseRequest, image_base64: imageBase64 },
          context?.signal,
        );
      }

      const fullImageUrl = result.imageUrl.startsWith('http')
        ? result.imageUrl
        : `${upscalerService.baseUrl}${result.imageUrl}`;

      return {
        status: 'success',
        message: `Image upscaled ${result.scale}x from ${result.originalWidth}x${result.originalHeight} to ${result.width}x${result.height} using ${result.modelName}. The upscaled image will be displayed above your reply in the chat UI — briefly confirm the new resolution without outputting markdown image links.`,
        attachment: {
          type: 'generated-image',
          url: fullImageUrl,
          name: result.fileName,
          prompt: `Upscaled ${result.scale}x (${result.width}x${result.height})`,
          modelName: result.modelName,
          width: result.width,
          height: result.height,
        },
      };
    } catch (error: any) {
      if (context?.signal?.aborted || error?.name === 'AbortError') {
        if (error?.name === 'AbortError') {
          throw error;
        }
        const abortError = new Error('The operation was aborted.');
        abortError.name = 'AbortError';
        throw abortError;
      }
      return {
        status: 'error',
        message: error?.message || 'Image upscaling failed.',
      };
    }
  },
};
