import type { Model3DAttachment } from '../../types/interfaces';
import { resolveConversationFile } from '../../utils/conversation-files';
import { UNTRUSTED_DATA_NOTE } from '../../utils/untrusted-data';
import { formatBytes } from '../../utils/utils';
import { settingsState } from '../settings.service';
import type { ToolDefinition, ToolExecutionContext } from './tool.interface';

const INSPECT_3D_API_URL = 'http://localhost:5000/api/printing/inspect';
const BACKEND_ORIGIN = 'http://localhost:5000';

interface Inspect3DModelArgs {
  file_id?: string;
}

export const inspect3dModelTool: ToolDefinition = {
  name: 'inspect_3d_model',
  description:
    'Inspect an attached 3D model file (.stl, .3mf, .obj, or .glb) locally for 3D printability. Checks watertightness/manifold edges, bounding box dimensions vs. the user\'s configured build volume, triangle/vertex count, volume in cm³, and estimated filament weight, and displays an interactive 3D preview card with download support in chat.',
  parameters: {
    type: 'object',
    properties: {
      file_id: {
        type: 'string',
        description:
          'ID or filename of the attached 3D model (e.g., "file_1", "latest", or original filename). Defaults to the most recent attached 3D model file.',
      },
    },
    required: [],
  },
  execute: async (args: Inspect3DModelArgs = {}, context?: ToolExecutionContext) => {
    try {
      const files = context?.conversationFiles ?? [];
      const model3dFiles = files.filter(entry => entry.category === 'model_3d');
      const rawRef = typeof args?.file_id === 'string' && args.file_id.trim() ? args.file_id.trim() : undefined;

      const matched = rawRef
        ? resolveConversationFile(rawRef, files)
        : model3dFiles[model3dFiles.length - 1];

      if (!matched) {
        return {
          status: 'error',
          error: rawRef
            ? `3D model file "${rawRef}" was not found among attached conversation files.`
            : 'No .stl, .3mf, .obj, or .glb file is attached in this conversation.',
        };
      }

      if (matched.category !== 'model_3d') {
        return {
          status: 'error',
          error: `"${matched.originalName}" is not a supported 3D model (.stl, .3mf, .obj, or .glb). Use inspect_file instead.`,
        };
      }

      const response = await fetch(INSPECT_3D_API_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          file_ref: matched.fileName,
          original_name: matched.originalName,
          build_volume_mm: {
            x: settingsState.printingBuildVolumeX,
            y: settingsState.printingBuildVolumeY,
            z: settingsState.printingBuildVolumeZ,
          },
          filament_density: settingsState.printingFilamentDensity,
          filament_name: settingsState.printingDefaultFilament,
        }),
        signal: context?.signal,
      });

      const data = await response.json().catch(() => ({}));
      if (!response.ok || data?.error) {
        return {
          status: 'error',
          error: data?.error || `Failed to inspect 3D model (HTTP ${response.status}).`,
        };
      }

      const rawUrl = typeof data.fileUrl === 'string' ? data.fileUrl : matched.fileUrl;
      const fullUrl = rawUrl.startsWith('/api/') ? `${BACKEND_ORIGIN}${rawUrl}` : rawUrl;
      const sizeBytes = typeof data.sizeBytes === 'number' ? data.sizeBytes : matched.sizeBytes;

      const attachment: Model3DAttachment = {
        type: 'model-3d',
        name: data.originalName || matched.originalName,
        storedFileName: data.fileName || matched.fileName,
        url: fullUrl,
        extension: data.extension || matched.extension,
        sizeBytes,
        size: sizeBytes > 0 ? formatBytes(sizeBytes) : undefined,
        dimensionsMm: data.dimensionsMm,
        buildVolumeMm: data.buildVolumeMm,
        fitsBuildVolume: typeof data.fitsBuildVolume === 'boolean' ? data.fitsBuildVolume : undefined,
        fitsRotatedZ90: typeof data.fitsRotatedZ90 === 'boolean' ? data.fitsRotatedZ90 : undefined,
        triangleCount: typeof data.triangleCount === 'number' ? data.triangleCount : undefined,
        isWatertight: typeof data.isWatertight === 'boolean' ? data.isWatertight : undefined,
        volumeCm3: typeof data.volumeCm3 === 'number' ? data.volumeCm3 : undefined,
        estimatedWeightGrams: data.estimatedWeightGrams
          ? {
              solid: data.estimatedWeightGrams.solid,
              typicalPrint: data.estimatedWeightGrams.typicalPrint,
            }
          : undefined,
        filamentName: data.filament?.name || settingsState.printingDefaultFilament,
      };

      return {
        ...data,
        note: data.note || UNTRUSTED_DATA_NOTE,
        attachment,
      };
    } catch (error: any) {
      if (error?.name === 'AbortError' || context?.signal?.aborted) {
        throw error;
      }
      return {
        status: 'error',
        error: `Failed to inspect 3D model: ${error?.message || String(error)}`,
      };
    }
  },
};
