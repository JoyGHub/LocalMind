import type { Message } from '../types/interfaces';
import { getToolCallResolutionMessage } from './tool-approval';

export const ASK_USER_MIN_OPTIONS = 2;
export const ASK_USER_MAX_OPTIONS = 4;
export const ASK_USER_OPTION_MIN_LENGTH = 1;
export const ASK_USER_OPTION_MAX_LENGTH = 240;

export interface AskUserValidationResult {
  valid: boolean;
  question?: string;
  options?: string[];
  allow_custom?: boolean;
  error?: string;
}

function parseOptionsArray(rawOptions: unknown): unknown[] | null {
  if (Array.isArray(rawOptions)) {
    return rawOptions;
  }
  if (typeof rawOptions === 'string') {
    const trimmed = rawOptions.trim();
    if (trimmed.startsWith('[')) {
      try {
        const parsed: unknown = JSON.parse(trimmed);
        if (Array.isArray(parsed)) {
          return parsed;
        }
      } catch {
        // Fall through to type error below
      }
    }
  }
  return null;
}

export const validateAskUserArgs = (args: unknown): AskUserValidationResult => {
  if (!args || typeof args !== 'object' || Array.isArray(args)) {
    return {
      valid: false,
      error: 'Invalid ask_user arguments: expected an object with question and options.',
    };
  }

  const record = args as Record<string, unknown>;
  const rawQuestion = record.question;
  if (typeof rawQuestion !== 'string' || !rawQuestion.trim()) {
    return {
      valid: false,
      error: 'question must be a non-empty string.',
    };
  }

  const parsedOptions = parseOptionsArray(record.options);
  if (!parsedOptions) {
    return {
      valid: false,
      error: `options must be a JSON array of ${ASK_USER_MIN_OPTIONS} to ${ASK_USER_MAX_OPTIONS} strings (e.g. ["Option A", "Option B"]), not a string or other type.`,
    };
  }

  if (
    parsedOptions.length < ASK_USER_MIN_OPTIONS ||
    parsedOptions.length > ASK_USER_MAX_OPTIONS
  ) {
    return {
      valid: false,
      error: `options must contain between ${ASK_USER_MIN_OPTIONS} and ${ASK_USER_MAX_OPTIONS} items.`,
    };
  }

  const normalizedOptions: string[] = [];
  const seen = new Set<string>();

  for (const item of parsedOptions) {
    if (typeof item !== 'string') {
      return {
        valid: false,
        error: `Each option must be a non-empty string between ${ASK_USER_OPTION_MIN_LENGTH} and ${ASK_USER_OPTION_MAX_LENGTH} characters.`,
      };
    }

    const trimmed = item.trim();
    if (trimmed.length < ASK_USER_OPTION_MIN_LENGTH) {
      return {
        valid: false,
        error: `Each option must be a non-empty string between ${ASK_USER_OPTION_MIN_LENGTH} and ${ASK_USER_OPTION_MAX_LENGTH} characters.`,
      };
    }

    if (trimmed.length > ASK_USER_OPTION_MAX_LENGTH) {
      return {
        valid: false,
        error: `Each option must be at most ${ASK_USER_OPTION_MAX_LENGTH} characters long.`,
      };
    }

    if (seen.has(trimmed)) {
      return {
        valid: false,
        error: 'options must contain unique items without duplicates.',
      };
    }

    seen.add(trimmed);
    normalizedOptions.push(trimmed);
  }

  const rawAllowCustom = record.allow_custom;
  const allowCustom =
    rawAllowCustom === false || (typeof rawAllowCustom === 'string' && rawAllowCustom.trim().toLowerCase() === 'false')
      ? false
      : true;

  return {
    valid: true,
    question: rawQuestion.trim(),
    options: normalizedOptions,
    allow_custom: allowCustom,
  };
};

export const isAskUserCall = (message: Message): boolean =>
  Boolean(message.tool_calls?.some(call => call.function.name === 'ask_user'));

export const getAskUserAnswerMessage = (
  messages: Message[],
  assistantMessage?: Message,
  callIndex?: number,
): Message | undefined => {
  if (!assistantMessage) return undefined;

  if (typeof callIndex === 'number') {
    return getToolCallResolutionMessage(messages, assistantMessage, callIndex);
  }

  const firstAskIndex = assistantMessage.tool_calls?.findIndex(call => call.function.name === 'ask_user') ?? -1;
  if (firstAskIndex >= 0) {
    return getToolCallResolutionMessage(messages, assistantMessage, firstAskIndex);
  }

  const assistantIndex = messages.findIndex(message => message.id === assistantMessage.id);
  if (assistantIndex < 0) return undefined;

  return messages.slice(assistantIndex + 1).find(
    message =>
      message.role === 'tool' &&
      message.name === 'ask_user' &&
      (!assistantMessage.workflowId || !message.workflowId || message.workflowId === assistantMessage.workflowId),
  );
};

export const getPendingAskUserCallIndices = (messages: Message[], assistantMessage: Message): number[] => {
  const toolCalls = assistantMessage.tool_calls ?? [];
  const pendingIndices: number[] = [];

  for (let callIndex = 0; callIndex < toolCalls.length; callIndex++) {
    if (toolCalls[callIndex]?.function?.name !== 'ask_user') continue;
    if (!getToolCallResolutionMessage(messages, assistantMessage, callIndex)) {
      pendingIndices.push(callIndex);
    }
  }

  return pendingIndices;
};

export const getPendingAskUserCallIndex = (messages: Message[], assistantMessage: Message): number =>
  getPendingAskUserCallIndices(messages, assistantMessage)[0] ?? -1;

export const getPendingAskUserMessage = (messages: Message[]): Message | undefined => {
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index];
    if (message.role === 'user') return undefined;
    if (message.role === 'assistant' && isAskUserCall(message) && getPendingAskUserCallIndex(messages, message) >= 0) {
      return message;
    }
  }
  return undefined;
};
