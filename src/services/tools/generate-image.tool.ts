import { ToolDefinition } from './tool.interface';
import { imageGenService } from '../image-gen.service';
import { settingsState } from '../settings.service';
import { ConversationImageEntry, resolveConversationImage } from '../../utils/conversation-images';

interface GenerateImageArgs {
  prompt: string;
  input_image?: string;
  reference_images?: string[];
  strength?: number;
  negative_prompt?: string;
  aspect_ratio?: '1:1' | '16:9' | '9:16' | '4:3' | '3:4';
}

function isDirectImagePayload(value: string): boolean {
  const trimmed = value.trim();
  return (
    trimmed.startsWith('data:image/') ||
    trimmed.startsWith('/api/image-gen/images/') ||
    /^https?:\/\/.+\/api\/image-gen\/images\/[^/]+$/i.test(trimmed)
  );
}

function resolveImageInput(reference: string, entries: ConversationImageEntry[]): string | null {
  const match = resolveConversationImage(reference, entries);
  if (match) return match.imageData;
  if (isDirectImagePayload(reference)) return reference.trim();
  return null;
}

function availableImagesHint(entries: ConversationImageEntry[]): string {
  if (entries.length === 0) {
    return 'No images have been uploaded or generated in this conversation yet.';
  }
  const ids = entries.map(entry => (entry.fileName ? `${entry.id} (${entry.fileName})` : entry.id)).join(', ');
  return `Available image IDs: ${ids}.`;
}

export const generateImageTool: ToolDefinition = {
  name: 'generate_image',
  description:
    'Generate or edit an image using the configured image generation provider (local stable-diffusion.cpp or cloud API). Supports both text-to-image (omit input_image) and image-to-image / editing (provide input_image with an image ID like "img_1" from the conversation). When editing or transforming an existing image, describe the full desired resulting image in prompt (preserving key details you want kept) and set strength between 0.3 and 0.85 as needed for local img2img.',
  parameters: {
    type: 'object',
    properties: {
      prompt: {
        type: 'string',
        description:
          'Detailed visual prompt describing subject, style, lighting, composition, and colors. For image-to-image edits, describe the complete desired output image while keeping unchanged elements.',
      },
      input_image: {
        type: 'string',
        description:
          'Optional image ID (e.g., "img_1", "latest", "latest_upload") or filename from the conversation to use as the base image for image-to-image generation or editing.',
      },
      reference_images: {
        type: 'array',
        items: { type: 'string' },
        description:
          'Optional additional image IDs or filenames from the conversation for multi-reference editing on supported models (such as FLUX.2 Klein).',
      },
      strength: {
        type: 'number',
        description:
          'Optional image-to-image transformation strength from 0.1 to 1.0 (default 0.65). Lower values (0.3-0.5) stay closer to the input image; higher values (0.65-0.85) allow stronger edits or style shifts.',
      },
      negative_prompt: {
        type: 'string',
        description: 'Things to exclude from the image.',
      },
      aspect_ratio: {
        type: 'string',
        enum: ['1:1', '16:9', '9:16', '4:3', '3:4'],
        description: 'Desired aspect ratio. Omit when using input_image to preserve the source image aspect ratio.',
      },
    },
    required: ['prompt'],
  },
  execute: async (args: GenerateImageArgs, context) => {
    try {
      if (context?.signal?.aborted) {
        const abortError = new Error('The operation was aborted.');
        abortError.name = 'AbortError';
        throw abortError;
      }

      const conversationImages = context?.conversationImages ?? [];

      let resolvedInputImage: string | undefined;
      if (typeof args.input_image === 'string' && args.input_image.trim()) {
        const resolved = resolveImageInput(args.input_image, conversationImages);
        if (!resolved) {
          return {
            status: 'error',
            message: `Could not find image "${args.input_image}" in this conversation. ${availableImagesHint(conversationImages)}`,
          };
        }
        resolvedInputImage = resolved;
      }

      const resolvedReferenceImages: string[] = [];
      if (Array.isArray(args.reference_images)) {
        for (const ref of args.reference_images) {
          if (typeof ref !== 'string' || !ref.trim()) continue;
          const resolved = resolveImageInput(ref, conversationImages);
          if (!resolved) {
            return {
              status: 'error',
              message: `Could not find reference image "${ref}" in this conversation. ${availableImagesHint(conversationImages)}`,
            };
          }
          if (!resolvedInputImage) {
            resolvedInputImage = resolved;
          } else {
            resolvedReferenceImages.push(resolved);
          }
        }
      }

      let normalizedStrength: number | undefined;
      if (args.strength !== undefined && args.strength !== null) {
        const parsedStrength = Number(args.strength);
        if (!Number.isFinite(parsedStrength) || parsedStrength <= 0 || parsedStrength > 1) {
          return {
            status: 'error',
            message: 'strength must be a number greater than 0 and at most 1.0.',
          };
        }
        normalizedStrength = parsedStrength;
      }

      const dimensions: Record<string, { width: number; height: number }> = {
        '1:1': { width: 1024, height: 1024 },
        '16:9': { width: 1024, height: 576 },
        '9:16': { width: 576, height: 1024 },
        '4:3': { width: 896, height: 672 },
        '3:4': { width: 672, height: 896 },
      };
      const size = args.aspect_ratio ? dimensions[args.aspect_ratio] : undefined;
      const activeProvider = settingsState.imageGenProvider || 'local_sdcpp';
      const resolvedModelId =
        activeProvider === 'local_sdcpp'
          ? settingsState.defaultImageModel || undefined
          : settingsState.imageGenCloudModels?.[activeProvider] || undefined;
      const requestPayload = {
        prompt: args.prompt,
        negative_prompt: args.negative_prompt,
        ...(activeProvider !== 'local_sdcpp' ? { provider: activeProvider } : {}),
        model_id: resolvedModelId,
        ...(args.aspect_ratio ? { aspect_ratio: args.aspect_ratio } : {}),
        ...(size ? size : {}),
        ...(resolvedInputImage ? { input_image: resolvedInputImage } : {}),
        ...(resolvedReferenceImages.length > 0 ? { reference_images: resolvedReferenceImages } : {}),
        ...(normalizedStrength !== undefined ? { strength: normalizedStrength } : {}),
        ollama_model: context?.ollamaModelName,
      };
      const result = context?.signal
        ? await imageGenService.generateImage(requestPayload, context.signal)
        : await imageGenService.generateImage(requestPayload);

      const modeLabel =
        result.mode === 'ref_edit'
          ? 'edited using reference conditioning'
          : result.mode === 'img2img'
            ? 'generated from the input image'
            : 'generated';

      return {
        status: 'success',
        message: `Image ${modeLabel} successfully using ${result.modelName} (${result.width}x${result.height}, file: ${result.fileName}). The image will be displayed above your reply in the chat UI — briefly describe the result without outputting markdown image links.`,
        attachment: {
          type: 'generated-image',
          url: result.imageUrl,
          name: result.fileName,
          prompt: result.prompt,
          modelName: result.modelName,
          ...(result.provider ? { provider: result.provider } : {}),
          width: result.width,
          height: result.height,
          ...(result.seed !== undefined ? { seed: result.seed } : {}),
          ...(result.steps !== undefined ? { steps: result.steps } : {}),
          ...(result.mode ? { mode: result.mode } : {}),
          ...(result.strength !== undefined ? { strength: result.strength } : {}),
          ...(result.costUsd !== undefined ? { costUsd: result.costUsd } : {}),
        },
      };
    } catch (error: any) {
      if (context?.signal?.aborted) {
        if (error?.name === 'AbortError') {
          throw error;
        }
        const abortError = new Error('The operation was aborted.');
        abortError.name = 'AbortError';
        throw abortError;
      }
      if (error?.name === 'AbortError') {
        throw error;
      }
      return {
        status: 'error',
        message: error?.message || 'Image generation failed.',
      };
    }
  },
};
