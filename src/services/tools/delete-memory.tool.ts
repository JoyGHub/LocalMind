import { settingsState } from '../settings.service';
import { dbService } from '../database.service';
import { ToolDefinition, ToolExecutionContext } from './tool.interface';

export const deleteMemoryTool: ToolDefinition = {
  name: 'delete_memory',
  description:
    'Permanently delete a saved memory by its ID. Always requires explicit user approval before deleting. Call search_memories or get_all_memories first to look up the exact memory ID instead of guessing. Only available when memory saving is enabled.',
  parameters: {
    type: 'object',
    properties: {
      id: {
        type: 'string',
        description: 'The exact ID of the saved memory to delete (from search_memories or get_all_memories).',
      },
      reason: {
        type: 'string',
        description: 'Optional brief explanation shown to the user for why this memory is being deleted.',
      },
    },
    required: ['id'],
  },
  async execute(args: { id?: string; reason?: string }, context?: ToolExecutionContext) {
    if (context?.approved !== true) {
      throw new Error('Deleting a saved memory requires explicit user approval.');
    }

    if (!settingsState.saveMemories) {
      throw new Error('Saving memories is disabled in settings.');
    }

    const id = typeof args?.id === 'string' ? args.id.trim() : '';
    if (!id) {
      throw new Error('A memory ID is required to delete a memory.');
    }

    const existing = await dbService.getMemory(id);
    if (!existing) {
      throw new Error(`Memory "${id}" was not found. Call search_memories or get_all_memories to verify the memory ID.`);
    }

    await dbService.deleteMemory(id);
    return {
      success: true,
      deletedId: id,
      deletedContent: existing.content,
      message: `Deleted memory "${id}".`,
    };
  },
};
