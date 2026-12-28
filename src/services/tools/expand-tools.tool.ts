import { isToolAlwaysLoaded, resolveToolMetadata, TOOL_CATEGORY_ORDER } from './tool-metadata';
import type { ToolCategory, ToolDefinition, ToolExecutionContext } from './tool.interface';

export interface ExpandToolsResult {
  expanded: string[];
  already_active: string[];
  active_tools: string[];
  unknown_tools?: string[];
  unknown_categories?: string[];
  valid_tools?: string[];
  valid_categories?: string[];
  error?: string;
  message?: string;
}

type EnabledToolsProvider = (options?: { isCloudModel?: boolean }) => ToolDefinition[];

let enabledToolsProvider: EnabledToolsProvider = () => [];

export function registerExpandToolsProvider(provider: EnabledToolsProvider): void {
  enabledToolsProvider = provider;
}

function normalizeStringList(raw: unknown): string[] {
  if (Array.isArray(raw)) {
    return raw
      .filter((item): item is string => typeof item === 'string')
      .map(item => item.trim())
      .filter(Boolean);
  }
  if (typeof raw === 'string' && raw.trim()) {
    return raw
      .split(',')
      .map(item => item.trim())
      .filter(Boolean);
  }
  return [];
}

function getOrderedValidCategories(enabledTools: ToolDefinition[]): ToolCategory[] {
  const present = new Set<ToolCategory>();
  for (const tool of enabledTools) {
    const meta = resolveToolMetadata(tool);
    if (meta.category !== 'meta') {
      present.add(meta.category);
    }
  }
  return TOOL_CATEGORY_ORDER.filter(cat => present.has(cat));
}

export function resolveToolExpansionRequest(
  args: Record<string, unknown> | undefined,
  enabledTools: ToolDefinition[],
  activeToolNames: Set<string>,
): ExpandToolsResult {
  const enabledByName = new Map<string, ToolDefinition>(enabledTools.map(tool => [tool.name, tool]));
  const enabledByCategory = new Map<string, ToolDefinition[]>();
  for (const tool of enabledTools) {
    const { category } = resolveToolMetadata(tool);
    if (category === 'meta') continue;
    const list = enabledByCategory.get(category) ?? [];
    list.push(tool);
    enabledByCategory.set(category, list);
  }

  const validToolNames = enabledTools.map(tool => tool.name);
  const validCategories = getOrderedValidCategories(enabledTools);

  // Defensively accept slight parameter variations from smaller local models.
  const rawTools = args?.tools ?? args?.tool ?? args?.names ?? args?.name;
  const rawCategories = args?.categories ?? args?.category ?? args?.groups ?? args?.group;

  const requestedTools = normalizeStringList(rawTools);
  const requestedCategories = normalizeStringList(rawCategories);

  const baselineActive = new Set<string>(['expand_tools']);
  for (const tool of enabledTools) {
    if (isToolAlwaysLoaded(tool)) {
      baselineActive.add(tool.name);
    }
  }
  for (const name of activeToolNames) {
    if (name === 'expand_tools' || enabledByName.has(name)) {
      baselineActive.add(name);
    }
  }

  if (requestedTools.length === 0 && requestedCategories.length === 0) {
    return {
      expanded: [],
      already_active: [],
      active_tools: Array.from(baselineActive),
      error:
        'Provide at least one exact tool name in `tools` or category name in `categories`. If no listed tool fits, answer the user directly without calling expand_tools again.',
      valid_tools: validToolNames,
      valid_categories: validCategories,
    };
  }

  const expanded: string[] = [];
  const alreadyActive: string[] = [];
  const unknownTools: string[] = [];
  const unknownCategories: string[] = [];

  const seenExpanded = new Set<string>();
  const seenAlreadyActive = new Set<string>();
  const seenUnknownTools = new Set<string>();
  const seenUnknownCategories = new Set<string>();

  const recordTool = (name: string) => {
    if (baselineActive.has(name) || seenExpanded.has(name)) {
      if (!seenExpanded.has(name) && !seenAlreadyActive.has(name)) {
        seenAlreadyActive.add(name);
        alreadyActive.push(name);
      }
      return;
    }
    seenExpanded.add(name);
    expanded.push(name);
  };

  for (const rawCategory of requestedCategories) {
    const normalizedCat = rawCategory.toLowerCase();
    const categoryTools = enabledByCategory.get(normalizedCat);
    if (categoryTools && categoryTools.length > 0) {
      for (const tool of categoryTools) {
        recordTool(tool.name);
      }
      continue;
    }
    // Small-model tolerance: if a tool name was mistakenly passed inside `categories`, accept it.
    if (enabledByName.has(rawCategory)) {
      recordTool(rawCategory);
      continue;
    }
    if (!seenUnknownCategories.has(rawCategory)) {
      seenUnknownCategories.add(rawCategory);
      unknownCategories.push(rawCategory);
    }
  }

  for (const rawTool of requestedTools) {
    if (rawTool === 'expand_tools') {
      if (!seenAlreadyActive.has('expand_tools')) {
        seenAlreadyActive.add('expand_tools');
        alreadyActive.push('expand_tools');
      }
      continue;
    }
    if (enabledByName.has(rawTool)) {
      recordTool(rawTool);
      continue;
    }
    // Small-model tolerance: if a category name was passed inside `tools`, expand that category.
    const categoryTools = enabledByCategory.get(rawTool.toLowerCase());
    if (categoryTools && categoryTools.length > 0) {
      for (const tool of categoryTools) {
        recordTool(tool.name);
      }
      continue;
    }
    if (!seenUnknownTools.has(rawTool)) {
      seenUnknownTools.add(rawTool);
      unknownTools.push(rawTool);
    }
  }

  const nextActiveTools = Array.from(new Set([...baselineActive, ...expanded]));
  const hasUnknowns = unknownTools.length > 0 || unknownCategories.length > 0;

  if (hasUnknowns) {
    const errorParts: string[] = [];
    if (unknownTools.length > 0) {
      errorParts.push(`Unknown or disabled tool(s): ${unknownTools.join(', ')}.`);
    }
    if (unknownCategories.length > 0) {
      errorParts.push(`Unknown or disabled category(s): ${unknownCategories.join(', ')}.`);
    }
    if (expanded.length > 0) {
      errorParts.push(`Successfully loaded: ${expanded.join(', ')}.`);
    }
    errorParts.push(
      'Only request exact names from `valid_tools` or `valid_categories`. If no listed tool fits, answer the user directly without calling expand_tools again.',
    );
    return {
      expanded,
      already_active: alreadyActive,
      active_tools: nextActiveTools,
      ...(unknownTools.length > 0 ? { unknown_tools: unknownTools } : {}),
      ...(unknownCategories.length > 0 ? { unknown_categories: unknownCategories } : {}),
      error: errorParts.join(' '),
      valid_tools: validToolNames,
      valid_categories: validCategories,
    };
  }

  let message: string;
  if (expanded.length > 0 && alreadyActive.length > 0) {
    message = `Loaded tool schema(s): ${expanded.join(', ')} (already active: ${alreadyActive.join(', ')}). Call the loaded tool(s) directly on your next step.`;
  } else if (expanded.length > 0) {
    message = `Loaded tool schema(s): ${expanded.join(', ')}. Call the loaded tool(s) directly on your next step.`;
  } else {
    message = `Already active: ${alreadyActive.join(', ')}. Call them directly without calling expand_tools again.`;
  }

  return {
    expanded,
    already_active: alreadyActive,
    active_tools: nextActiveTools,
    message,
  };
}

export const expandToolsTool: ToolDefinition = {
  name: 'expand_tools',
  category: 'meta',
  alwaysLoaded: true,
  shortDescription: 'Load full schemas for deferred tools or categories on demand',
  description:
    'Load the full parameter schemas for one or more deferred tools listed in the Available Tools catalog so you can call them on the next step. Pass exact tool names in `tools` (preferred to keep context small) or category names in `categories` to load a related group at once.',
  parameters: {
    type: 'object',
    properties: {
      tools: {
        type: 'array',
        items: { type: 'string' },
        description: 'Exact deferred tool names to load (e.g., ["get_weather", "calculator"]). Preferred over loading entire categories.',
      },
      categories: {
        type: 'array',
        items: { type: 'string' },
        description: 'Optional category names (e.g., ["files"], ["memory"]) to load all enabled tools in those categories.',
      },
    },
    required: [],
  },
  execute: async (args: Record<string, unknown>, context?: ToolExecutionContext): Promise<ExpandToolsResult> => {
    const enabledTools =
      context?.enabledTools ?? enabledToolsProvider({ isCloudModel: Boolean(context?.isCloudModel) });
    const activeToolNames = context?.activeToolNames ?? new Set<string>();
    return resolveToolExpansionRequest(args, enabledTools, activeToolNames);
  },
};
