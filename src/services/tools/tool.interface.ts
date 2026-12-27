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

export interface ToolDefinition {
  name: string;
  description: string;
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
  conversationImages?: ConversationImageEntry[];
  activeImageId?: string;
  conversationFiles?: ConversationFileEntry[];
  activeFileId?: string;
  projectSources?: ProjectSource[];
  approved?: boolean;
  widgetLoadFailureCount?: number;
}
