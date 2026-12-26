import { settingsState } from '../settings.service';
import { dbService } from '../database.service';
import { ToolDefinition } from './tool.interface';

export const updateMemoryTool: ToolDefinition = {
  name: 'update_memory',
  description:
    "Update the text of an existing saved memory by its ID when a previously saved fact or preference has changed or needs correction. Call search_memories or get_all_memories first to look up the exact memory ID instead of guessing. Only available when memory saving is enabled.",
  parameters: {
    type: 'object',
    properties: {
      id: {
        type: 'string',
        description: 'The exact ID of the saved memory to update (from search_memories or get_all_memories).',
      },
      content: {
        type: 'string',
        description: 'The complete updated, self-contained fact or preference to replace the previous memory content.',
      },
    },
    required: ['id', 'content'],
  },
  async execute(args: { id?: string; content?: string }) {
    if (!settingsState.saveMemories) {
      throw new Error('Saving memories is disabled in settings.');
    }

    const id = typeof args?.id === 'string' ? args.id.trim() : '';
    if (!id) {
      throw new Error('A memory ID is required to update a memory.');
    }

    const content = typeof args?.content === 'string' ? args.content.trim() : '';
    if (!content) {
      throw new Error('Updated memory content cannot be empty.');
    }

    const existing = await dbService.getMemory(id);
    if (!existing) {
      throw new Error(`Memory "${id}" was not found. Call search_memories or get_all_memories to verify the memory ID.`);
    }

    const updated = await dbService.updateMemory(id, content);
    if (!updated) {
      throw new Error(`Memory "${id}" could not be updated.`);
    }

    return {
      success: true,
      previousContent: existing.content,
      memory: updated,
    };
  },
};
