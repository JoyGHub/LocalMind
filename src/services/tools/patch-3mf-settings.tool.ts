import type { Model3DAttachment } from '../../types/interfaces';
import { resolveConversationFile } from '../../utils/conversation-files';
import { UNTRUSTED_DATA_NOTE } from '../../utils/untrusted-data';
import { formatBytes } from '../../utils/utils';
import type { ToolDefinition, ToolExecutionContext } from './tool.interface';

const PATCH_3MF_API_URL = 'http://localhost:5000/api/printing/3mf/patch';
const BACKEND_ORIGIN = 'http://localhost:5000';

interface Patch3MFSettingsArgs {
  file_id?: string;
  updates: Record<string, string | number | boolean | Array<string | number>>;
  dialect?: 'orca_bambu' | 'prusa';
}

export const patch3mfSettingsTool: ToolDefinition = {
  name: 'patch_3mf_settings',
  description:
    'Safely patch allowlisted slicer settings inside an attached .3mf project archive and save a NEW staged copy (<name>_fixed.3mf) without modifying the original. Raw G-code and command keys are blocked. Call inspect_3mf first to see the detected dialect and allowlistedPatchKeys. Displays a preview/download/Open-in-Slicer card for the fixed .3mf.',
  parameters: {
    type: 'object',
    properties: {
      file_id: {
        type: 'string',
        description:
          'ID or filename of the attached .3mf file (e.g., "file_1", "latest", or original filename). Defaults to the most recent attached .3mf file.',
      },
      updates: {
        type: 'object',
        description:
          'Map of allowlisted slicer setting keys to new scalar values (e.g., {"brim_type": "outer_only", "brim_width": 5, "enable_support": "1", "wall_loops": 3}).',
        additionalProperties: true,
      },
      dialect: {
        type: 'string',
        enum: ['orca_bambu', 'prusa'],
        description: 'Optional target dialect when patching a generic .3mf that lacks slicer metadata.',
      },
    },
    required: ['updates'],
  },
  execute: async (args: Patch3MFSettingsArgs, context?: ToolExecutionContext) => {
    try {
      if (!args?.updates || typeof args.updates !== 'object' || Array.isArray(args.updates) || Object.keys(args.updates).length === 0) {
        return {
          status: 'error',
          error: 'updates must be a non-empty object of allowlisted setting keys.',
        };
      }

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
          error: `"${matched.originalName}" is not a .3mf archive and cannot be patched.`,
        };
      }

      const response = await fetch(PATCH_3MF_API_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          file_ref: matched.fileName,
          original_name: matched.originalName,
          updates: args.updates,
          ...(args.dialect ? { dialect: args.dialect } : {}),
        }),
        signal: context?.signal,
      });

      const data = await response.json().catch(() => ({}));
      if (!response.ok || data?.error) {
        return {
          status: 'error',
          error: data?.error || `Failed to patch .3mf settings (HTTP ${response.status}).`,
        };
      }

      const rawUrl = typeof data.fileUrl === 'string' ? data.fileUrl : '';
      const fullUrl = rawUrl.startsWith('/api/') ? `${BACKEND_ORIGIN}${rawUrl}` : rawUrl;
      const sizeBytes = typeof data.sizeBytes === 'number' ? data.sizeBytes : 0;

      const attachment: Model3DAttachment = {
        type: 'model-3d',
        name: data.originalName || data.fileName || 'model_fixed.3mf',
        storedFileName: data.fileName,
        url: fullUrl,
        extension: '3mf',
        sizeBytes,
        size: sizeBytes > 0 ? formatBytes(sizeBytes) : undefined,
      };

      return {
        ...data,
        fileUrl: fullUrl,
        note: data.note || UNTRUSTED_DATA_NOTE,
        message: `${data.summary} The patched .3mf card is displayed above your reply with Download and Open in Slicer buttons.`,
        attachment,
      };
    } catch (error: any) {
      if (error?.name === 'AbortError' || context?.signal?.aborted) {
        throw error;
      }
      return {
        status: 'error',
        error: `Failed to patch .3mf settings: ${error?.message || String(error)}`,
      };
    }
  },
};
