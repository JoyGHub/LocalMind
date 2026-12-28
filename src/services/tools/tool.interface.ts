import type { ProjectSource } from '../../types/interfaces';
import type { ConversationFileEntry } from '../../utils/conversation-files';
import type { ConversationImageEntry } from '../../utils/conversation-images';

export interface ToolParameterSchema {
  type: string;
  description?: string;
  enum?: string[];
  items?: ToolParameterSchema;
  properties?: Record<string, ToolParameterSchema>;
  required?: string[];
  additionalProperties?: boolean | ToolParameterSchema;
  default?: boolean | number | string;
  minItems?: number;
  maxItems?: number;
  uniqueItems?: boolean;
  minimum?: number;
  maximum?: number;
  minLength?: number;
  maxLength?: number;
}

export type ToolCategory =
  | 'meta'
  | 'web'
  | 'files'
  | 'code'
  | 'visuals'
  | 'images'
  | 'printing'
  | 'memory'
  | 'places'
  | 'utilities'
  | 'interaction'
  | 'system';

export interface ToolDefinition {
  name: string;
  description: string;
  /** Crisp one-line summary shown in the compact deferred tool catalog. */
  shortDescription?: string;
  /** Logical category for grouping and category-based loading via `expand_tools`. */
  category?: ToolCategory;
  /** When true, the full tool JSON schema is loaded on every request by default. */
  alwaysLoaded?: boolean;
  parameters: {
    type: 'object';
    properties: Record<string, ToolParameterSchema & { description: string }>;
    required: string[];
  };
  execute: (args: any, context?: ToolExecutionContext) => Promise<any>;
}

export interface ToolExecutionContext {
  messageId?: string;
  signal?: AbortSignal;
  onProgress?: (progress: unknown) => void;
  ollamaModelName?: string;
  isCloudModel?: boolean;
  activeToolNames?: Set<string>;
  enabledTools?: ToolDefinition[];
  conversationImages?: ConversationImageEntry[];
  activeImageId?: string;
  conversationFiles?: ConversationFileEntry[];
  activeFileId?: string;
  projectSources?: ProjectSource[];
  approved?: boolean;
  widgetLoadFailureCount?: number;
}
