import { resolveConversationFile } from '../../utils/conversation-files';
import { UNTRUSTED_DATA_NOTE } from '../../utils/untrusted-data';
import { settingsState } from '../settings.service';
import type { ToolDefinition, ToolExecutionContext } from './tool.interface';

const INSPECT_3MF_API_URL = 'http://localhost:5000/api/printing/3mf/inspect';

interface Inspect3MFArgs {
  file_id?: string;
}

export const inspect3mfTool: ToolDefinition = {
  name: 'inspect_3mf',
  description:
    'Inspect embedded slicer metadata inside an attached .3mf project archive across OrcaSlicer/Bambu Studio and PrusaSlicer dialects. Diagnoses concrete issues such as printer model or nozzle mismatches, build volume overflow, overly tall layers, thin walls, missing brims on tall parts, and steep overhangs without supports. Returns allowlisted keys that can be safely fixed with patch_3mf_settings.',
  parameters: {
    type: 'object',
    properties: {
      file_id: {
        type: 'string',
        description:
          'ID or filename of the attached .3mf file (e.g., "file_1", "latest", or original filename). Defaults to the most recent attached .3mf file.',
      },
    },
    required: [],
  },
  execute: async (args: Inspect3MFArgs = {}, context?: ToolExecutionContext) => {
    try {
      const files = context?.conversationFiles ?? [];
      const threeMfFiles = files.filter(
        entry => entry.category === 'model_3d' && entry.extension.toLowerCase() === '3mf',
      );
      const rawRef = typeof args?.file_id === 'string' && args.file_id.trim() ? args.file_id.trim() : undefined;

      const matched = rawRef
        ? resolveConversationFile(rawRef, files)
        : threeMfFiles[threeMfFiles.length - 1];

      if (!matched) {
        return {
          status: 'error',
          error: rawRef
            ? `.3mf file "${rawRef}" was not found among attached conversation files.`
            : 'No .3mf file is attached in this conversation.',
        };
      }

      if (matched.extension.toLowerCase() !== '3mf') {
        return {
          status: 'error',
          error: `"${matched.originalName}" is not a .3mf archive. Use inspect_3d_model for geometry inspection.`,
        };
      }

      const response = await fetch(INSPECT_3MF_API_URL, {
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
          nozzle_diameter_mm: settingsState.printingNozzleDiameterMm,
          printer_model: settingsState.printingPrinterModel || undefined,
        }),
        signal: context?.signal,
      });

      const data = await response.json().catch(() => ({}));
      if (!response.ok || data?.error) {
        return {
          status: 'error',
          error: data?.error || `Failed to inspect .3mf metadata (HTTP ${response.status}).`,
        };
      }

      return {
        ...data,
        note: data.note || UNTRUSTED_DATA_NOTE,
      };
    } catch (error: any) {
      if (error?.name === 'AbortError' || context?.signal?.aborted) {
        throw error;
      }
      return {
        status: 'error',
        error: `Failed to inspect .3mf metadata: ${error?.message || String(error)}`,
      };
    }
  },
};
