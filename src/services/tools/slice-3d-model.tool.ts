import { resolveConversationFile } from '../../utils/conversation-files';
import { UNTRUSTED_DATA_NOTE } from '../../utils/untrusted-data';
import { settingsState } from '../settings.service';
import type { ToolDefinition, ToolExecutionContext } from './tool.interface';

const SLICE_3D_API_URL = 'http://localhost:5000/api/printing/slice';

interface Slice3DModelArgs {
  file_id?: string;
  layer_height_mm?: number;
  wall_loops?: number;
  infill_percent?: number;
  orient?: boolean;
  arrange?: boolean;
}

export const slice3dModelTool: ToolDefinition = {
  name: 'slice_3d_model',
  description:
    'Slice an attached .stl, .3mf, or .obj file locally using the detected/configured desktop slicer (OrcaSlicer, Bambu Studio, or PrusaSlicer) in a temporary directory and return print time, layer count, and filament usage in grams and meters. Automatically falls back to a clearly labeled approximate geometric estimator when no CLI slicer is installed.',
  parameters: {
    type: 'object',
    properties: {
      file_id: {
        type: 'string',
        description:
          'ID or filename of the attached 3D model (e.g., "file_1", "latest", or original filename). Defaults to the most recent attached .stl, .3mf, or .obj file.',
      },
      layer_height_mm: {
        type: 'number',
        description: 'Optional layer height in mm (0.04–1.2) used for the approximate fallback estimator.',
      },
      wall_loops: {
        type: 'integer',
        description: 'Optional wall/perimeter loop count (1–20) used for the approximate fallback estimator.',
      },
      infill_percent: {
        type: 'number',
        description: 'Optional infill percentage (0–100) used for the approximate fallback estimator.',
      },
      orient: {
        type: 'boolean',
        description: 'Whether to ask OrcaSlicer/Bambu Studio to auto-orient the model before slicing (default false).',
      },
      arrange: {
        type: 'boolean',
        description: 'Whether to auto-arrange objects on the build plate before slicing (default true).',
      },
    },
    required: [],
  },
  execute: async (args: Slice3DModelArgs = {}, context?: ToolExecutionContext) => {
    try {
      const files = context?.conversationFiles ?? [];
      const sliceableFiles = files.filter(
        entry => entry.category === 'model_3d' && ['stl', '3mf', 'obj'].includes(entry.extension.toLowerCase()),
      );
      const rawRef = typeof args?.file_id === 'string' && args.file_id.trim() ? args.file_id.trim() : undefined;

      const matched = rawRef
        ? resolveConversationFile(rawRef, files)
        : sliceableFiles[sliceableFiles.length - 1];

      if (!matched) {
        return {
          status: 'error',
          error: rawRef
            ? `3D model file "${rawRef}" was not found among attached conversation files.`
            : 'No .stl, .3mf, or .obj file is attached in this conversation.',
        };
      }

      if (matched.category !== 'model_3d' || !['stl', '3mf', 'obj'].includes(matched.extension.toLowerCase())) {
        return {
          status: 'error',
          error: `"${matched.originalName}" is not a sliceable 3D model (.stl, .3mf, or .obj).`,
        };
      }

      context?.onProgress?.({ stage: 'slicing', fileName: matched.originalName });

      const response = await fetch(SLICE_3D_API_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          file_ref: matched.fileName,
          slicer_id: settingsState.printingSlicerId || undefined,
          custom_path: settingsState.printingSlicerPath || undefined,
          flatpak_app_id: settingsState.printingSlicerFlatpakId || undefined,
          machine_profile: settingsState.printingMachineProfile || undefined,
          filament_profile: settingsState.printingFilamentProfile || undefined,
          process_profile: settingsState.printingProcessProfile || undefined,
          filament_density: settingsState.printingFilamentDensity,
          filament_name: settingsState.printingDefaultFilament,
          nozzle_diameter_mm: settingsState.printingNozzleDiameterMm,
          ...(args.layer_height_mm !== undefined ? { layer_height_mm: args.layer_height_mm } : {}),
          ...(args.wall_loops !== undefined ? { wall_loops: args.wall_loops } : {}),
          ...(args.infill_percent !== undefined ? { infill_percent: args.infill_percent } : {}),
          ...(args.orient !== undefined ? { orient: args.orient } : {}),
          ...(args.arrange !== undefined ? { arrange: args.arrange } : {}),
        }),
        signal: context?.signal,
      });

      const data = await response.json().catch(() => ({}));
      if (!response.ok || data?.error) {
        return {
          status: 'error',
          error: data?.error || `Failed to slice 3D model (HTTP ${response.status}).`,
        };
      }

      return {
        ...data,
        fileName: matched.fileName,
        originalName: matched.originalName,
        note: data.note || UNTRUSTED_DATA_NOTE,
      };
    } catch (error: any) {
      if (error?.name === 'AbortError' || context?.signal?.aborted) {
        throw error;
      }
      return {
        status: 'error',
        error: `Failed to slice 3D model: ${error?.message || String(error)}`,
      };
    }
  },
};
