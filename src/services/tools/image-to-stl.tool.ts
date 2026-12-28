import type { Model3DAttachment } from '../../types/interfaces';
import { ConversationImageEntry, resolveConversationImage } from '../../utils/conversation-images';
import { formatBytes } from '../../utils/utils';
import type { ToolDefinition, ToolExecutionContext } from './tool.interface';

const IMAGE_TO_STL_API_URL = 'http://localhost:5000/api/printing/image-to-stl';
const BACKEND_ORIGIN = 'http://localhost:5000';

type ImageToStlMode = 'relief' | 'lithophane' | 'coaster' | 'keychain';
type ImageToStlShape = 'rect' | 'rounded_rect' | 'circle';

interface ImageToStlArgs {
  image_id?: string;
  mode?: ImageToStlMode;
  shape?: ImageToStlShape;
  width_mm?: number;
  height_mm?: number;
  base_thickness_mm?: number;
  relief_height_mm?: number;
  border_mm?: number;
  hole_diameter_mm?: number;
  invert?: boolean;
  blur_radius?: number;
  resolution?: number;
  filename?: string;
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
    return resolveConversationImage(trimmed, entries);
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
    throw new Error(`Could not fetch source image (HTTP ${response.status}).`);
  }
  const blob = await response.blob();
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(reader.error ?? new Error('Failed to encode image.'));
    reader.readAsDataURL(blob);
  });
}

export const imageToStlTool: ToolDefinition = {
  name: 'image_to_stl',
  description:
    'Convert an uploaded or previously generated image (from local stable-diffusion.cpp or cloud image providers) into a watertight, 3D-printable binary STL file. Supports 4 modes: "relief" (raised 3D bas-relief), "lithophane" (backlit photo where dark areas are thicker), "coaster" (circular/rounded drink coaster with rim), and "keychain" (compact tag with optional punched keyring hole). Outputs a downloadable STL and displays an interactive 3D preview card in chat.',
  parameters: {
    type: 'object',
    properties: {
      image_id: {
        type: 'string',
        description:
          'ID of the conversation image to convert (e.g., "img_1", "latest", "latest_upload", "latest_generated", or filename). Defaults to the most recent image.',
      },
      mode: {
        type: 'string',
        enum: ['relief', 'lithophane', 'coaster', 'keychain'],
        description: 'Output print style. Default "relief".',
      },
      shape: {
        type: 'string',
        enum: ['rect', 'rounded_rect', 'circle'],
        description: 'Outer outline shape. Defaults to "rect" (relief/lithophane), "circle" (coaster), or "rounded_rect" (keychain).',
      },
      width_mm: {
        type: 'number',
        description: 'Physical width in mm (10–300). Defaults: 80 (relief), 100 (lithophane), 90 (coaster), 50 (keychain).',
      },
      height_mm: {
        type: 'number',
        description: 'Optional physical height in mm (10–300). Preserves image aspect ratio if omitted.',
      },
      base_thickness_mm: {
        type: 'number',
        description: 'Solid flat base thickness in mm (0.4–20).',
      },
      relief_height_mm: {
        type: 'number',
        description: 'Maximum raised relief height above the base in mm (0.4–30).',
      },
      border_mm: {
        type: 'number',
        description: 'Optional frame/rim border width in mm (0–15).',
      },
      hole_diameter_mm: {
        type: 'number',
        description: 'Optional keyring hole diameter in mm (0 to disable, or 2–12; defaults to 4.0 for keychain).',
      },
      invert: {
        type: 'boolean',
        description: 'Invert height mapping (bright vs. dark). Default false.',
      },
      blur_radius: {
        type: 'number',
        description: 'Gaussian smoothing radius (0–4) to soften noisy spikes before meshing.',
      },
      resolution: {
        type: 'integer',
        description: 'Mesh grid resolution along the longest side (32–360, default 160).',
      },
      filename: {
        type: 'string',
        description: 'Optional friendly output filename (e.g., "moon_lithophane.stl").',
      },
    },
    required: [],
  },
  execute: async (args: ImageToStlArgs = {}, context?: ToolExecutionContext) => {
    try {
      if (context?.signal?.aborted) {
        const err = new Error('The operation was aborted.');
        err.name = 'AbortError';
        throw err;
      }

      const conversationImages = context?.conversationImages ?? [];
      const targetImage = resolveTargetImage(conversationImages, context?.activeImageId, args?.image_id);
      if (!targetImage) {
        return {
          status: 'error',
          error: 'No uploaded or generated image was found in this conversation to convert to STL.',
        };
      }

      const payload: Record<string, unknown> = {
        ...(args.mode ? { mode: args.mode } : {}),
        ...(args.shape ? { shape: args.shape } : {}),
        ...(args.width_mm !== undefined ? { width_mm: args.width_mm } : {}),
        ...(args.height_mm !== undefined ? { height_mm: args.height_mm } : {}),
        ...(args.base_thickness_mm !== undefined ? { base_thickness_mm: args.base_thickness_mm } : {}),
        ...(args.relief_height_mm !== undefined ? { relief_height_mm: args.relief_height_mm } : {}),
        ...(args.border_mm !== undefined ? { border_mm: args.border_mm } : {}),
        ...(args.hole_diameter_mm !== undefined ? { hole_diameter_mm: args.hole_diameter_mm } : {}),
        ...(args.invert !== undefined ? { invert: args.invert } : {}),
        ...(args.blur_radius !== undefined ? { blur_radius: args.blur_radius } : {}),
        ...(args.resolution !== undefined ? { resolution: args.resolution } : {}),
        ...(args.filename ? { filename: args.filename } : {}),
      };

      const runRequest = async (body: Record<string, unknown>) => {
        const response = await fetch(IMAGE_TO_STL_API_URL, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
          signal: context?.signal,
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok || data?.error) {
          throw new Error(data?.error || `Image-to-STL conversion failed (HTTP ${response.status}).`);
        }
        return data;
      };

      context?.onProgress?.({ stage: 'generating', mode: args.mode || 'relief' });

      let data: any;
      if (targetImage.stagedImageId) {
        try {
          data = await runRequest({ ...payload, source_image_id: targetImage.stagedImageId });
        } catch (err: any) {
          if (err?.name === 'AbortError' || context?.signal?.aborted) throw err;
          if (String(err?.message || '').toLowerCase().includes('not found') && targetImage.imageData) {
            const imageBase64 = targetImage.imageData.startsWith('data:')
              ? targetImage.imageData
              : await fetchUrlAsBase64(targetImage.imageData, context?.signal);
            data = await runRequest({ ...payload, image_base64: imageBase64 });
          } else {
            throw err;
          }
        }
      } else {
        const imageBase64 = targetImage.imageData.startsWith('data:')
          ? targetImage.imageData
          : await fetchUrlAsBase64(targetImage.imageData, context?.signal);
        data = await runRequest({ ...payload, image_base64: imageBase64 });
      }

      const rawUrl = typeof data.fileUrl === 'string' ? data.fileUrl : '';
      const fullUrl = rawUrl.startsWith('/api/') ? `${BACKEND_ORIGIN}${rawUrl}` : rawUrl;
      const sizeBytes = typeof data.sizeBytes === 'number' ? data.sizeBytes : 0;

      const attachment: Model3DAttachment = {
        type: 'model-3d',
        name: data.originalName || data.fileName || 'model.stl',
        storedFileName: data.fileName,
        url: fullUrl,
        extension: 'stl',
        sizeBytes,
        size: sizeBytes > 0 ? formatBytes(sizeBytes) : undefined,
        dimensionsMm: data.dimensionsMm,
        triangleCount: typeof data.triangleCount === 'number' ? data.triangleCount : undefined,
        isWatertight: Boolean(data.isWatertight),
        mode: data.mode,
      };

      return {
        status: 'success',
        message: `${data.summary} The interactive 3D preview and download card is displayed above your reply in chat.`,
        fileName: data.fileName,
        originalName: data.originalName,
        fileUrl: fullUrl,
        mode: data.mode,
        shape: data.shape,
        dimensionsMm: data.dimensionsMm,
        triangleCount: data.triangleCount,
        sizeBytes,
        isWatertight: data.isWatertight,
        holeDiameterMm: data.holeDiameterMm,
        attachment,
      };
    } catch (error: any) {
      if (error?.name === 'AbortError' || context?.signal?.aborted) {
        throw error;
      }
      return {
        status: 'error',
        error: error?.message || 'Failed to convert image to STL.',
      };
    }
  },
};
